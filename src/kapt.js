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
  // 앱 값과 크게 다를 때 운영자가 고른 쪽: 'k' = 공식 값, 'a' = 앱 값 유지 (없으면 앱 값 유지)
  try { await env.DB.prepare("ALTER TABLE kapt ADD COLUMN pick TEXT").run(); } catch { /* 이미 있음 */ }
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

// Worker 한 번 실행에 외부 요청은 50개까지라, 요청 수를 세면서 넘치기 전에 멈춰요
const V4 = "https://apis.data.go.kr/1613000/AptBasisInfoServiceV4";
class Budget { constructor(n) { this.n = n; } take() { if (this.n <= 0) { const e = new Error("BUDGET"); e.budget = true; throw e; } this.n--; } }

async function call(env, op, id, bud, base = BASE) {
  const q = `${base}/${op}?serviceKey=${encodeURIComponent(env.MOLIT_KEY || "")}&kaptCode=${id}&_type=json`;
  let last = "", r, x;
  for (const sc of ["https", "http"]) {
    if (bud) bud.take();
    try {
      r = await fetch(q.replace(/^https/, sc), { signal: AbortSignal.timeout(12000), headers: { accept: "application/json" } });
      if (r.status >= 520 && r.status <= 530) { last = `${sc} ${r.status}`; r = null; continue; }
      x = await r.text();
      break;
    } catch (e) { if (/subrequests/i.test(e.message)) { const z = new Error("BUDGET"); z.budget = true; throw z; } last = `${sc} ${e.name === "TimeoutError" ? "시간 초과" : e.message}`; r = null; }
  }
  if (!r) throw new Error("연결 실패 (" + last + ")");
  let j = null;
  try { j = JSON.parse(x); } catch { /* 키 오류 등은 XML 로 와요 */ }
  if (!j) {
    const m = x.match(/<returnAuthMsg>([^<]*)<|<resultMsg>([^<]*)</);
    throw new Error(`${r.status} ${m ? m[1] || m[2] : x.slice(0, 120)}`);
  }
  if (j.OpenAPI_ServiceResponse) { // 공공데이터포털 게이트웨이 오류 (HTTP_ERROR 04 등)
    const m = j.OpenAPI_ServiceResponse.cmmMsgHeader || {};
    const e = new Error(`일시 오류 ${m.errMsg || ""} ${m.returnReasonCode || ""}`.trim()); e.retry = true; throw e;
  }
  const h = (j.response ? j.response.header : j.header) || {};
  if (h.resultCode != null && !/^0+$/.test(String(h.resultCode))) throw new Error(`${h.resultCode} ${h.resultMsg || ""}`);
  return { it: item(j), raw: x };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 기본정보: V5 두 번 → 안 되면 V4 주소로 한 번 (같은 서비스의 이전 판)
async function basic(env, id, bud) {
  let err;
  for (const [base, op, wait] of [[BASE, "getAphusBassInfoV5", 0], [BASE, "getAphusBassInfoV5", 900]]) {
    if (wait) await sleep(wait);
    try { return await call(env, op, id, bud, base); }
    catch (e) { if (e.budget) throw e; err = e; if (!e.retry && base === BASE && !/^(404|500|502|503)/.test(e.message)) throw e; }
  }
  throw err;
}

async function one(env, id, bud) {
  const now = Date.now();
  try {
    const b = await basic(env, id, bud);
    if (!b.it) throw new Error("단지 정보 없음 (K-apt 미등록) | " + b.raw.replace(/\s+/g, " ").slice(0, 160));
    let d = null;
    try { d = (await call(env, "getAphusDtlInfoV5", id, bud)).it; } catch (e) { if (e.budget) d = null; /* 상세는 없어도 저장 */ }
    await env.DB.prepare("INSERT INTO kapt (id, b, d, at, tried, err) VALUES (?, ?, ?, ?, ?, NULL) ON CONFLICT(id) DO UPDATE SET b = excluded.b, d = excluded.d, at = excluded.at, tried = excluded.tried, err = NULL")
      .bind(id, JSON.stringify(b.it), d ? JSON.stringify(d) : null, now, now).run();
    return { id, ok: true };
  } catch (e) {
    if (e.budget) return { id, budget: true }; // 이번 실행 몫을 다 써서 다음으로 미뤄요 (실패 아님)
    if (e.retry) return { id, down: String(e.message || e) }; // 포털·K-apt 서버 문제: 단지 탓이 아니라 기록하지 않아요
    const err = String(e.message || e).slice(0, 200);
    await env.DB.prepare("INSERT INTO kapt (id, tried, err) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET tried = excluded.tried, err = excluded.err").bind(id, now, err).run();
    return { id, err };
  }
}

// 아직 안 받은 단지 → 잘못 '미등록'으로 적힌 단지 → 일시 오류 10분 뒤 → 30일 지난 단지 순
export async function runKapt(env, n = 10) {
  if (!env.MOLIT_KEY) return { error: "MOLIT_KEY 없음" };
  try {
    await ensure(env);
    const all = await ids(env), now = Date.now();
    const { results } = await env.DB.prepare("SELECT id, at, tried, err FROM kapt").all();
    const st = Object.fromEntries(results.map((r) => [r.id, r]));
    const due = all.filter((id) => {
      const s = st[id];
      if (!s) return true;
      if (s.err) return (/미등록/.test(s.err) && !s.err.includes(" | ")) || /일시 오류|subrequests|연결 실패/.test(s.err) || now - (s.tried || 0) > (/미등록/.test(s.err) ? 7 * DAY : 600e3);
      return now - (s.at || 0) > 30 * DAY;
    }).sort((a, b) => ((st[a] ? 1 : 0) - (st[b] ? 1 : 0)));
    const bud = new Budget(38), out = [];
    let downN = 0;
    for (const id of due.slice(0, n)) {
      if (bud.n < 4) break;
      const r = await one(env, id, bud);
      if (r.budget) break;
      if (r.down) { downN++; if (downN >= 2) return { done: out, left: due.length - out.length, paused: "K-apt 서버가 지금 응답하지 않아요 (" + r.down + "). 나중에 자동으로 다시 해요" }; continue; }
      out.push(r);
      if (r.err && /SERVICE_KEY|등록되지 않은|인증|권한|LIMITED|^30 |^22 |^403 |^401 /i.test(r.err)) break; // 키·신청 문제면 더 돌 필요 없어요
      await sleep(150);
    }
    return { done: out, left: Math.max(0, due.length - out.length) };
  } catch (e) {
    return { error: "실행 오류: " + String(e.message || e).slice(0, 150), done: [] };
  }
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

// 단지 정리용: [단지 분류(아파트·주상복합·도시형 등), 전용 60㎡ 이하 세대, 60~85, 85~135, 135 초과, 전용면적 합계, 분양/임대 구분]
export function aptKind(bs) {
  const b = bs ? JSON.parse(bs) : {};
  return [pick(b, "codeAptNm", "codeAptNm1") || "", num(pick(b, "kaptMparea60", "kaptMparea_60")), num(pick(b, "kaptMparea85", "kaptMparea_85")),
    num(pick(b, "kaptMparea135", "kaptMparea_135")), num(pick(b, "kaptMparea136", "kaptMparea_136")), num(pick(b, "privArea", "kaptPrivArea")), pick(b, "codeSaleNm") || ""];
}

// 운영자 점검: 저장된 K-apt 원본의 항목 이름과 값
export async function kaptKeys(env, id) {
  await ensure(env);
  const r = await env.DB.prepare("SELECT b FROM kapt WHERE id = ? AND b IS NOT NULL").bind(id).first();
  if (!r) { const any = await env.DB.prepare("SELECT id, b FROM kapt WHERE b IS NOT NULL LIMIT 1").first(); if (!any) return { error: "저장된 K-apt 원본이 없어요" }; return { id: any.id, note: "요청한 단지가 없어 다른 단지를 보여줘요", b: JSON.parse(any.b), kind: aptKind(any.b) }; }
  return { id, b: JSON.parse(r.b), kind: aptKind(r.b) };
}

export async function kaptJson(env) {
  await ensure(env);
  const { results } = await env.DB.prepare("SELECT id, b, d, pick FROM kapt WHERE b IS NOT NULL").all();
  const o = {};
  for (const r of results) { try { const x = slim(r.b, r.d); x.push(r.pick || "", ...aptKind(r.b)); o[r.id] = x; } catch { /* 깨진 행은 건너뛰어요 */ } }
  return o;
}

// 운영 화면: 진행 상황, 오류, 앱 값과 크게 다른 단지
export async function kaptStatus(env) {
  await ensure(env);
  const all = await ids(env), app = APP;
  const { results } = await env.DB.prepare("SELECT id, b, d, at, err, pick FROM kapt").all();
  const ok = results.filter((r) => r.b), errs = results.filter((r) => r.err && !/일시 오류|subrequests|연결 실패/.test(r.err) && !(/미등록/.test(r.err) && !r.err.includes(" | ")));
  const diff = [];
  for (const r of ok) {
    const a = app && app[r.id];
    if (!a) continue;
    let s; try { s = slim(r.b, r.d); } catch { continue; }
    const du = s[0] && a[0] ? Math.abs(s[0] - a[0]) / a[0] : 0, dy = s[1] && a[1] ? Math.abs(s[1] - a[1]) : 0;
    if (du >= 0.1 || dy >= 2) diff.push({ id: r.id, name: a[2], units: [a[0], s[0]], year: [a[1], s[1]], pick: r.pick || "" });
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
  for (const [op, base] of [["getAphusBassInfoV5", BASE], ["getAphusDtlInfoV5", BASE]]) {
    const t = Date.now();
    try { const r = await call(env, op, id, null, base); out.push({ op, ms: Date.now() - t, fields: r.it ? Object.keys(r.it).length : 0, head: r.raw.slice(0, 600) }); }
    catch (e) { out.push({ op, ms: Date.now() - t, error: String(e.message || e) }); }
  }
  return out;
}

export async function kaptPick(env, id, pick) {
  await ensure(env);
  if (!/^A\d{6,12}$/.test(id || "") || !["k", "a", ""].includes(pick)) return { error: "bad" };
  await env.DB.prepare("UPDATE kapt SET pick = ? WHERE id = ?").bind(pick || null, id).run();
  return { ok: true };
}
