// 단지 기본정보 — 국토교통부_공동주택 기본 정보제공 서비스 (K-apt, 공공데이터포털 15058453)
// 앱 단지 id 가 곧 K-apt 단지코드(kaptCode)라서 그대로 물어봐요.
// 기본정보(세대수·사용승인일·동수·최고층 등) + 상세정보(주차·승강기·지하철 거리 등)를 받아
// D1 kapt 테이블에 원본째 저장하고, 앱에는 /api/kapt 로 필요한 숫자만 내려줘요.

const BASE = "https://apis.data.go.kr/1613000/AptBasisInfoServiceV5";
const DAY = 864e5;
let ready = false, IDS = null, APP = null;

async function ensure(env) {
  if (ready) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS kapt (id TEXT PRIMARY KEY, b TEXT, d TEXT, at INTEGER, tried INTEGER, err TEXT)").run();
  ready = true;
}

// 앱 단지 목록은 core.js 의 RAW 첫 칸(단지코드)
async function ids(env) {
  if (IDS) return IDS;
  const t = await (await env.ASSETS.fetch(new Request("https://assets.local/data/core.js"))).text();
  const i = t.indexOf("RAW=") + 4, R = JSON.parse(t.slice(i, t.indexOf(";", i)));
  IDS = R.map((r) => r[0]);
  APP = Object.fromEntries(R.map((r) => [r[0], [r[4], r[3], r[1]]])); // 세대수, 연식, 이름
  return IDS;
}

const item = (j) => {
  const b = (j && (j.response ? j.response.body : j.body)) || {};
  let it = b.item ?? (b.items && (b.items.item ?? b.items));
  if (Array.isArray(it)) it = it[0];
  return it && typeof it === "object" ? it : null;
};

async function call(env, op, id) {
  const q = `${BASE}/${op}?serviceKey=${encodeURIComponent(env.MOLIT_KEY || "")}&kaptCode=${id}&_type=json`;
  let last = "", r, x;
  for (const sc of ["https", "http"]) {
    try {
      r = await fetch(q.replace(/^https/, sc), { signal: AbortSignal.timeout(12000), headers: { accept: "application/json" } });
      if (r.status >= 520 && r.status <= 530) { last = `${sc} ${r.status}`; r = null; continue; }
      x = await r.text();
      break;
    } catch (e) { last = `${sc} ${e.name === "TimeoutError" ? "시간 초과" : e.message}`; r = null; }
  }
  if (!r) throw new Error("연결 실패 (" + last + ")");
  let j = null;
  try { j = JSON.parse(x); } catch { /* 키 오류 등은 XML 로 와요 */ }
  if (!j) {
    const m = x.match(/<returnAuthMsg>([^<]*)<|<resultMsg>([^<]*)</);
    throw new Error(`${r.status} ${m ? m[1] || m[2] : x.slice(0, 120)}`);
  }
  if (j.OpenAPI_ServiceResponse) { // 공공데이터포털 게이트웨이 오류 (HTTP_ERROR 04 등) — 잠깐 뒤 다시 하면 대개 돼요
    const m = j.OpenAPI_ServiceResponse.cmmMsgHeader || {};
    const e = new Error(`일시 오류 ${m.errMsg || ""} ${m.returnReasonCode || ""}`.trim()); e.retry = /^0?4$|^0?1$|^99$/.test(String(m.returnReasonCode || "")) || /HTTP/.test(m.errMsg || ""); throw e;
  }
  const h = (j.response ? j.response.header : j.header) || {};
  if (h.resultCode != null && !/^0+$/.test(String(h.resultCode))) throw new Error(`${h.resultCode} ${h.resultMsg || ""}`);
  return { it: item(j), raw: x };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call3(env, op, id) {
  for (let i = 0; ; i++) {
    try { return await call(env, op, id); }
    catch (e) { if (!e.retry || i >= 2) throw e; await sleep(400 + i * 800); }
  }
}

async function one(env, id) {
  const now = Date.now();
  try {
    const b = await call3(env, "getAphusBassInfoV5", id);
    if (!b.it) throw new Error("단지 정보 없음 (K-apt 미등록) | " + b.raw.replace(/\s+/g, " ").slice(0, 160));
    let d = null;
    try { d = (await call3(env, "getAphusDtlInfoV5", id)).it; } catch { /* 상세가 없는 단지도 있어요 */ }
    await env.DB.prepare("INSERT INTO kapt (id, b, d, at, tried, err) VALUES (?, ?, ?, ?, ?, NULL) ON CONFLICT(id) DO UPDATE SET b = excluded.b, d = excluded.d, at = excluded.at, tried = excluded.tried, err = NULL")
      .bind(id, JSON.stringify(b.it), d ? JSON.stringify(d) : null, now, now).run();
    return { id, ok: true };
  } catch (e) {
    const err = String(e.message || e).slice(0, 200);
    await env.DB.prepare("INSERT INTO kapt (id, tried, err) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET tried = excluded.tried, err = excluded.err").bind(id, now, err).run();
    return { id, err };
  }
}

// 아직 안 받은 단지 → 실패한 지 하루 지난 단지 → 30일 지난 단지 순
export async function runKapt(env, n = 10) {
  if (!env.MOLIT_KEY) return { error: "MOLIT_KEY 없음" };
  await ensure(env);
  const all = await ids(env), now = Date.now();
  const { results } = await env.DB.prepare("SELECT id, at, tried, err FROM kapt").all();
  const st = Object.fromEntries(results.map((r) => [r.id, r]));
  const due = all.filter((id) => {
    const s = st[id];
    if (!s) return true;
    if (s.err) return (/미등록/.test(s.err) && !s.err.includes(" | ")) || now - (s.tried || 0) > (/미등록/.test(s.err) ? 7 * DAY : 600e3); // 진짜 미등록은 일주일 뒤, 일시 오류는 10분 뒤
    return now - (s.at || 0) > 30 * DAY;
  }).sort((a, b) => ((st[a] ? 1 : 0) - (st[b] ? 1 : 0)));
  const out = [];
  for (const id of due.slice(0, n)) {
    const r = await one(env, id);
    out.push(r);
    await sleep(120);
    if (r.err && /SERVICE_KEY|등록되지 않은|인증|권한|LIMITED|^30 |^22 |^403 |^401 /i.test(r.err)) break; // 키·신청 문제면 더 돌 필요 없어요
  }
  return { done: out, left: Math.max(0, due.length - out.length) };
}

const num = (v) => { const x = parseFloat(String(v ?? "").replace(/,/g, "")); return Number.isFinite(x) ? x : null; };
const pick = (o, ...k) => { for (const x of k) if (o && o[x] != null && o[x] !== "") return o[x]; return null; };

// 앱에 필요한 숫자만: [세대수, 사용승인 연도, 동수, 최고층, 주차 총대수, 시공사, 난방, 복도, 지하철 도보시간 문자열, 승강기]
export function slim(bs, ds) {
  const b = bs ? JSON.parse(bs) : {}, d = ds ? JSON.parse(ds) : {};
  const ud = String(pick(b, "kaptUsedate", "useDate") || "");
  const pk = (num(pick(d, "kaptdPcnt")) || 0) + (num(pick(d, "kaptdPcntu")) || 0);
  return [
    num(pick(b, "kaptdaCnt", "hoCnt")), /^\d{4}/.test(ud) ? +ud.slice(0, 4) : null, num(pick(b, "kaptDongCnt")), num(pick(b, "kaptTopFloor", "ktownFlrNo")),
    pk || null, pick(b, "kaptBcompany") || null, pick(b, "codeHeatNm") || null, pick(b, "codeHallNm") || null, pick(d, "kaptdWtimesub") || null, num(pick(d, "kaptdEcnt")),
  ];
}

export async function kaptJson(env) {
  await ensure(env);
  const { results } = await env.DB.prepare("SELECT id, b, d FROM kapt WHERE b IS NOT NULL").all();
  const o = {};
  for (const r of results) { try { o[r.id] = slim(r.b, r.d); } catch { /* 깨진 행은 건너뛰어요 */ } }
  return o;
}

// 운영 화면: 진행 상황, 오류, 앱 값과 크게 다른 단지
export async function kaptStatus(env) {
  await ensure(env);
  const all = await ids(env), app = APP;
  const { results } = await env.DB.prepare("SELECT id, b, d, at, err FROM kapt").all();
  const ok = results.filter((r) => r.b), errs = results.filter((r) => r.err);
  const diff = [];
  for (const r of ok) {
    const a = app && app[r.id];
    if (!a) continue;
    let s; try { s = slim(r.b, r.d); } catch { continue; }
    const du = s[0] && a[0] ? Math.abs(s[0] - a[0]) / a[0] : 0, dy = s[1] && a[1] ? Math.abs(s[1] - a[1]) : 0;
    if (du >= 0.1 || dy >= 2) diff.push({ id: r.id, name: a[2], units: [a[0], s[0]], year: [a[1], s[1]] });
  }
  diff.sort((x, y) => Math.abs(y.units[1] - y.units[0]) - Math.abs(x.units[1] - x.units[0]));
  const errCnt = {};
  const sample = {};
  for (const e of errs) { const k = e.err.split(" | ")[0].replace(/A\d+/g, "").slice(0, 60); errCnt[k] = (errCnt[k] || 0) + 1; if (!sample[k]) sample[k] = { id: e.id, name: (app && app[e.id] || [])[2] || "", raw: e.err.split(" | ")[1] || "" }; }
  return {
    key: !!env.MOLIT_KEY, total: all.length, ok: ok.length, err: errs.length, last: ok.reduce((m, r) => Math.max(m, r.at || 0), 0),
    errors: Object.entries(errCnt).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([e, n]) => ({ e, n, ...sample[e] })), diff: diff.slice(0, 80), diffN: diff.length,
  };
}

// 진단: 단지 하나를 그대로 물어보고 원문 일부를 보여줘요
export async function kaptPing(env, id) {
  const out = [];
  for (const op of ["getAphusBassInfoV5", "getAphusDtlInfoV5"]) {
    const t = Date.now();
    try { const r = await call(env, op, id); out.push({ op, ms: Date.now() - t, fields: r.it ? Object.keys(r.it).length : 0, head: r.raw.slice(0, 600) }); }
    catch (e) { out.push({ op, ms: Date.now() - t, error: String(e.message || e) }); }
  }
  return out;
}
