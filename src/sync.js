// 실거래가 자동 수집 — 국토교통부_아파트 매매 실거래가 상세 자료 (공공데이터포털)
// 밤마다 정해진 시간에 조금씩 돌아요(Cron). 한 번에 '구 하나 × 한 달' 작업 1~2개만 해서
// 무료 요금제의 실행 시간·호출 수 제한 안에 들어가게 했어요.
//  - 이번 달·지난달: 매일 다시 받기 (늦게 신고된 거래·해제 거래 반영)
//  - 2~12개월 전: 일주일에 한 번
// 결과는 단지별 최근 거래 목록(trk)으로 묶어 두고, /api/tr 로 내려줘요.

import { lawdOn, LAWD_ALL } from "./region.js";
const LAWD = LAWD_ALL;
const API = "https://apis.data.go.kr/1613000/RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev";
// 전월세(R|구|월)·분양권전매(S|구|월)도 같은 키로 받아요 (공공데이터포털 활용신청만 하면 돼요)
const RENT = "https://apis.data.go.kr/1613000/RTMSDataSvcAptRent/getRTMSDataSvcAptRent";
const SILV = "https://apis.data.go.kr/1613000/RTMSDataSvcSilvTrade/getRTMSDataSvcSilvTrade";
const DAY = 864e5;

let ready = false;
async function ensure(env) {
  if (ready) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS trades (k TEXT, gu TEXT, ym TEXT, d TEXT, ar REAL, fl INTEGER, amt INTEGER, dl INTEGER)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS trades_gym ON trades (gu, ym)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS trades_k ON trades (k)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS trades_d ON trades (d)"), // 오래된 거래 지우기·최신일 찾기가 표 전체를 읽지 않게
    env.DB.prepare("CREATE TABLE IF NOT EXISTS trk (k TEXT PRIMARY KEY, j TEXT, upd INTEGER)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS sync_jobs (key TEXT PRIMARY KEY, ok_at INTEGER, tried_at INTEGER, n INTEGER, miss INTEGER, err TEXT)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS tr_unmatched (key TEXT PRIMARY KEY, gu TEXT, dong TEXT, name TEXT, jibun TEXT, n INTEGER, last TEXT)"),
    // 운영자가 손으로 이은 거래 이름 → 단지 (k = "-" 이면 '목록에 없는 단지'로 숨김)
    env.DB.prepare("CREATE TABLE IF NOT EXISTS tmap_x (key TEXT PRIMARY KEY, k TEXT, at INTEGER)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS rents (k TEXT, gu TEXT, ym TEXT, d TEXT, ar REAL, dep INTEGER, mon INTEGER, rn INTEGER)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS rents_gym ON rents (gu, ym)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS rents_k ON rents (k)"),
    // 오래된 행 지우기(d < ?)가 표 전체(17만 행)를 매번 읽어 D1 하루 읽기 한도를 다 썼어요 → 날짜 색인
    env.DB.prepare("CREATE INDEX IF NOT EXISTS rents_d ON rents (d)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS rtk (k TEXT PRIMARY KEY, j TEXT, upd INTEGER)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS silv (gu TEXT, ym TEXT, dong TEXT, name TEXT, d TEXT, ar REAL, amt INTEGER, kind TEXT)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS silv_gym ON silv (gu, ym)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS silv_d ON silv (d)"),
  ]);
  ready = true;
}

// 한국 시간 기준 최근 12개월 (이번 달 포함)
function months(now = Date.now()) {
  const k = new Date(now + 9 * 3600e3), out = [];
  let y = k.getUTCFullYear(), m = k.getUTCMonth() + 1;
  for (let i = 0; i < 12; i++) {
    out.push(`${y}${String(m).padStart(2, "0")}`);
    if (--m === 0) { m = 12; y--; }
  }
  return out;
}

async function dueJobs(env, max) {
  const M = months(), now = Date.now();
  const { results } = await env.DB.prepare("SELECT key, ok_at, tried_at FROM sync_jobs").all();
  const st = Object.fromEntries(results.map((r) => [r.key, r]));
  const L = [];
  M.forEach((ym, i) => {
    for (const gu of Object.keys(lawdOn(env))) for (const [t, pre] of [[0, ""], [1, "R|"], [2, "S|"]]) {
      const key = `${pre}${gu}|${ym}`, s = st[key] || {}, age = now - (s.ok_at || 0);
      // 매매는 지난 두 달 매일, 나머지는 일주일에 한 번 · 전월세·분양권은 지난달까지 사흘, 그 전은 2주에 한 번
      const due = t === 0 ? (i <= 1 ? age > 20 * 3600e3 : age > 7 * DAY) : (i <= 1 ? age > 3 * DAY : age > 14 * DAY);
      if (due && now - (s.tried_at || 0) > 30 * 60e3) L.push({ gu, ym, i, t, key, ok: s.ok_at || 0 });
    }
  });
  // 매매 최신 두 달 → 나머지는 받은 지 오래된 순 (처음엔 매매부터 채워요)
  L.sort((a, b) => (a.t === 0 && a.i <= 1 ? 0 : 1) - (b.t === 0 && b.i <= 1 ? 0 : 1) || (a.ok ? 1 : 0) - (b.ok ? 1 : 0) || a.t - b.t || a.i - b.i || a.ok - b.ok);
  return L.slice(0, max);
}

// 공공데이터포털이 https 연결을 못 받을 때(522 등)가 있어 http 주소로 한 번 더 시도해요
let scheme = "https";
async function get(api, q) {
  const tries = scheme === "https" ? ["https", "http"] : ["http", "https"];
  let last = "";
  for (const sc of tries) {
    try {
      const r = await fetch(api.replace(/^https?/, sc) + q, { signal: AbortSignal.timeout(15000) });
      if (r.status >= 520 && r.status <= 530) { last = `${sc} ${r.status}`; continue; }
      scheme = sc;
      return { r, x: await r.text() };
    } catch (e) { last = `${sc} ${e.name === "TimeoutError" ? "시간 초과" : e.message}`; }
  }
  throw new Error("국토부 서버 연결 실패 (" + last + ")");
}

// 진단: 어느 주소로 연결되는지, 응답이 어떻게 오는지
export async function molitPing(env) {
  const ym = months()[1], q = `?serviceKey=${encodeURIComponent(env.MOLIT_KEY || "")}&LAWD_CD=11110&DEAL_YMD=${ym}&pageNo=1&numOfRows=1`, out = [];
  for (const sc of ["https", "http"]) {
    const t = Date.now();
    try {
      const r = await fetch(API.replace(/^https?/, sc) + q, { signal: AbortSignal.timeout(15000) });
      const x = await r.text();
      out.push({ scheme: sc, status: r.status, ms: Date.now() - t, code: tag(x, "resultCode"), msg: tag(x, "resultMsg"), total: tag(x, "totalCount"), head: x.slice(0, 200) });
    } catch (e) { out.push({ scheme: sc, error: String(e.message || e), ms: Date.now() - t }); }
  }
  return out;
}

const tag = (x, t) => { const m = x.match(new RegExp(`<${t}>([^<]*)</${t}>`)); return m ? m[1].trim() : ""; };

async function fetchMonth(env, gu, ym, api = API) {
  const items = [];
  for (let p = 1; p <= 5; p++) {
    const q = `?serviceKey=${encodeURIComponent(env.MOLIT_KEY)}&LAWD_CD=${LAWD[gu]}&DEAL_YMD=${ym}&pageNo=${p}&numOfRows=1000`;
    const { r, x } = await get(api, q);
    const code = tag(x, "resultCode");
    if (!r.ok || (code && !/^0+$/.test(code))) throw new Error(`API ${r.status} ${code} ${tag(x, "resultMsg") || x.slice(0, 120)}`);
    const parts = x.split("<item>").slice(1);
    for (const it of parts) items.push(it);
    const total = +tag(x, "totalCount") || 0;
    if (items.length >= total || !parts.length) break;
  }
  return items;
}

async function runJob(env, map, job) {
  const { gu, ym } = job, key = `${gu}|${ym}`, now = Date.now();
  await env.DB.prepare("INSERT INTO sync_jobs (key, tried_at) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET tried_at = excluded.tried_at").bind(key, now).run();
  try {
    const items = await fetchMonth(env, gu, ym);
    const rows = [], miss = {};
    for (const it of items) {
      if (tag(it, "cdealType")) continue; // 해제된 거래
      const dong = tag(it, "umdNm"), name = tag(it, "aptNm"), jibun = tag(it, "jibun");
      const k = map.n[`${gu}|${dong}|${name}`] || map.j[`${gu}|${dong}|${jibun}`];
      const y = tag(it, "dealYear"), m = tag(it, "dealMonth"), dd = tag(it, "dealDay");
      const amt = parseInt(tag(it, "dealAmount").replace(/,/g, ""), 10), ar = Math.round(parseFloat(tag(it, "excluUseAr")) * 10) / 10;
      if (!y || !amt || !ar) continue;
      if (!k) { const mk = `${gu}|${dong}|${name}`; if (map.skip && map.skip.has(mk)) continue; (miss[mk] = miss[mk] || { gu, dong, name, jibun, n: 0 }).n++; continue; }
      const d = String(y).slice(2) + String(m).padStart(2, "0") + String(dd).padStart(2, "0");
      rows.push([k, d, ar, parseInt(tag(it, "floor"), 10) || 0, amt, tag(it, "dealingGbn") === "직거래" ? 1 : 0]);
    }
    const ks = [...new Set(rows.map((r) => r[0]))];
    // 그 달 그 구의 거래를 통째로 갈아끼워요 (해제·정정 반영). 쿼리 수를 줄이려고 JSON 한 덩어리로 넣어요
    const { results: old } = await env.DB.prepare("SELECT DISTINCT k FROM trades WHERE gu = ? AND ym = ?").bind(gu, ym).all();
    const touched = [...new Set([...ks, ...old.map((r) => r.k)])];
    const M = Object.values(miss);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM trades WHERE gu = ? AND ym = ?").bind(gu, ym),
      env.DB.prepare(
        "INSERT INTO trades (k, gu, ym, d, ar, fl, amt, dl) SELECT json_extract(value,'$[0]'), ?2, ?3, json_extract(value,'$[1]'), json_extract(value,'$[2]'), json_extract(value,'$[3]'), json_extract(value,'$[4]'), json_extract(value,'$[5]') FROM json_each(?1)"
      ).bind(JSON.stringify(rows), gu, ym),
      env.DB.prepare("DELETE FROM trades WHERE d < ?").bind(months().pop().slice(2) + "01"),
      env.DB.prepare(
        "INSERT OR REPLACE INTO trk (k, j, upd) SELECT k, json_group_array(json_array(d, ar, fl, amt, dl)), ?2 FROM (SELECT * FROM trades WHERE k IN (SELECT value FROM json_each(?1)) ORDER BY d DESC) GROUP BY k"
      ).bind(JSON.stringify(touched), now),
      env.DB.prepare(
        "INSERT INTO tr_unmatched (key, gu, dong, name, jibun, n, last) SELECT json_extract(value,'$.gu')||'|'||json_extract(value,'$.dong')||'|'||json_extract(value,'$.name')||'|'||?2, json_extract(value,'$.gu'), json_extract(value,'$.dong'), json_extract(value,'$.name'), json_extract(value,'$.jibun'), json_extract(value,'$.n'), ?2 FROM json_each(?1) WHERE true ON CONFLICT(key) DO UPDATE SET n = excluded.n, last = excluded.last"
      ).bind(JSON.stringify(M), ym),
      env.DB.prepare("UPDATE sync_jobs SET ok_at = ?, n = ?, miss = ?, err = NULL WHERE key = ?").bind(now, rows.length, M.reduce((a, x) => a + x.n, 0), key),
    ]);
    return { key, n: rows.length, miss: M.length };
  } catch (e) {
    await env.DB.prepare("UPDATE sync_jobs SET err = ? WHERE key = ?").bind(String(e.message || e).slice(0, 300), key).run();
    return { key, err: String(e.message || e) };
  }
}

export async function runSync(env, max = 1) {
  if (!env.MOLIT_KEY) return { error: "MOLIT_KEY 없음" };
  await ensure(env);
  const jobs = await dueJobs(env, max);
  if (!jobs.length) return { done: [] };
  const map = await (await env.ASSETS.fetch(new Request("https://assets.local/data/tmap.json"))).json();
  const { results: X } = await env.DB.prepare("SELECT key, k FROM tmap_x").all();
  map.skip = new Set();
  for (const x of X) { if (x.k === "-") map.skip.add(x.key); else map.n[x.key] = x.k; }
  const done = [];
  for (const j of jobs) done.push(await (j.t === 1 ? runRent(env, map, j) : j.t === 2 ? runSilv(env, j) : runJob(env, map, j)));
  return { done };
}

export async function syncStatus(env, lite = false) {
  await ensure(env);
  const { results } = await env.DB.prepare("SELECT key, ok_at, tried_at, n, miss, err FROM sync_jobs").all();
  const M = months(), all = M.length * Object.keys(lawdOn(env)).length;
  const ok = results.filter((r) => r.ok_at), errs = results.filter((r) => r.err).slice(0, 10);
  const last = ok.reduce((a, r) => Math.max(a, r.ok_at), 0);
  // COUNT(*) 는 표 전체를 읽어서(행마다 읽기 1회) 작업별 저장 건수 합으로 대신해요
  const mx = await env.DB.prepare("SELECT MAX(d) AS maxd FROM trades").first();
  // 진행 막대만 볼 때는 이름 못 이은 거래 목록(표 전체를 묶어 읽음)을 건너뛰어요
  if (lite) {
    const okSet0 = new Set(ok.map((r) => r.key)), byKey = Object.fromEntries(results.map((r) => [r.key, r])), types0 = {};
    for (const [t, pre] of [["trade", ""], ["rent", "R|"], ["silv", "S|"]]) { let d = 0, rows = 0; for (const ym of M) for (const gu of Object.keys(lawdOn(env))) { const k = `${pre}${gu}|${ym}`; if (okSet0.has(k)) { d++; rows += (byKey[k] && byKey[k].n) || 0; } } types0[t] = { done: d, all, rows }; }
    return { types: types0, key: !!env.MOLIT_KEY, last, latest: mx && mx.maxd, errors: errs.map((r) => ({ key: r.key, err: r.err, at: r.tried_at })) };
  }
  const cnt = { n: ok.filter((r) => M.includes(r.key.split("|")[1])).reduce((a, r) => a + (r.n || 0), 0), maxd: mx && mx.maxd };
  // 같은 이름의 달별 기록을 합쳐서, 운영자가 이미 처리한 건 빼고 보여줘요
  const { results: un } = await env.DB.prepare(
    "SELECT u.gu, u.dong, u.name, MAX(u.jibun) AS jibun, SUM(u.n) AS n, COUNT(*) AS m, MAX(u.last) AS last FROM tr_unmatched u LEFT JOIN tmap_x x ON x.key = u.gu||'|'||u.dong||'|'||u.name WHERE x.key IS NULL GROUP BY u.gu, u.dong, u.name ORDER BY n DESC LIMIT 120"
  ).all();
  const um = await env.DB.prepare("SELECT COUNT(*) AS c, SUM(n) AS n FROM (SELECT SUM(u.n) AS n FROM tr_unmatched u LEFT JOIN tmap_x x ON x.key = u.gu||'|'||u.dong||'|'||u.name WHERE x.key IS NULL GROUP BY u.gu, u.dong, u.name)").first();
  const { results: links } = await env.DB.prepare("SELECT key, k, at FROM tmap_x ORDER BY at DESC LIMIT 60").all();
  // 종류별 진행: 매매 'gu|ym' · 전월세 'R|gu|ym' · 분양권 'S|gu|ym'
  const okSet = new Set(ok.map((r) => r.key)), types = {};
  for (const [t, pre] of [["trade", ""], ["rent", "R|"], ["silv", "S|"]]) {
    let d = 0, rows = 0;
    for (const ym of M) for (const gu of Object.keys(lawdOn(env))) { const k = `${pre}${gu}|${ym}`; if (okSet.has(k)) { d++; const r = results.find((x) => x.key === k); rows += (r && r.n) || 0; } }
    types[t] = { done: d, all, rows };
  }
  return {
    types,
    key: !!env.MOLIT_KEY, jobs: all, done: ok.filter((r) => M.includes(r.key.split("|")[1])).length, last, trades: cnt ? cnt.n : 0, latest: cnt ? cnt.maxd : null,
    errors: errs.map((r) => ({ key: r.key, err: r.err, at: r.tried_at })), unmatched: un,
    unTotal: { names: (um && um.c) || 0, trades: (um && um.n) || 0 }, links,
  };
}

// 앱이 받아 가는 단지별 최근 거래. 행마다 이미 JSON이라 붙이기만 해요
// 국토부 거래 이름이 앱 단지와 다른 번호로 이어져 있던 곳: 앱 단지 번호로 바꿔서 내려줘요 (텐즈힐 2단지)
const KAL = { A13373302: "A13373301" };
const kal = (rs) => { const has = new Set(rs.map((x) => x.k)); return rs.filter((x) => !(KAL[x.k] && has.has(KAL[x.k]))).map((x) => (KAL[x.k] ? { ...x, k: KAL[x.k] } : x)); };
export async function trJson(env) {
  await ensure(env);
  const { results } = await env.DB.prepare("SELECT k, j FROM trk").all();
  const r = await env.DB.prepare("SELECT MAX(ok_at) AS t FROM sync_jobs").first();
  return `{"t":${(r && r.t) || 0},"tr":{${kal(results).map((x) => `"${x.k}":${x.j}`).join(",")}}}`;
}

// 운영자가 거래 이름을 단지에 잇거나(k=단지 id), 목록에 없음으로 숨기거나(k="-"), 되돌려요(k="").
// 이으면 그 구의 12개월을 다시 받도록 줄을 세워서, 빠졌던 거래가 채워지게 해요.
export async function tmapSet(env, key, k) {
  await ensure(env);
  const p = String(key || "").split("|");
  if (p.length !== 3 || !LAWD[p[0]] || !p[2]) return { error: "bad key" };
  if (k && k !== "-" && !/^[A-Za-z0-9]{4,20}$/.test(k)) return { error: "bad id" };
  const st = [];
  if (!k) st.push(env.DB.prepare("DELETE FROM tmap_x WHERE key = ?").bind(key));
  else st.push(env.DB.prepare("INSERT INTO tmap_x (key, k, at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET k = excluded.k, at = excluded.at").bind(key, k, Date.now()));
  if (k !== "-") st.push(env.DB.prepare("UPDATE sync_jobs SET ok_at = NULL, tried_at = NULL WHERE key LIKE ?").bind(p[0] + "|%"));
  await env.DB.batch(st);
  return { ok: true, requeued: k === "-" ? 0 : 12 };
}

// ---- 전월세: 단지별 평형 요약(전세 중간값·건수, 월세 건수)만 앱에 내려줘요 ----
const md = (a) => { a = [...a].sort((x, y) => x - y); const h = a.length >> 1; return a.length % 2 ? a[h] : Math.round((a[h - 1] + a[h]) / 2); };
// 84㎡형은 전용 79~85㎡만 (앱과 같은 기준)
const BWIN = [[53, 60.0001], [79, 85.0001]];
function rentSum(rows, mx) {
  // rows: [d, ar, dep, mon, rn(갱신=1)] · 전세는 신규 계약만, 최근 6개월 3건 이상이면 그 중간값
  let y = +mx.slice(0, 2), m = +mx.slice(2, 4) - 6; if (m <= 0) { m += 12; y--; }
  const c6 = String(y).padStart(2, "0") + String(m).padStart(2, "0") + mx.slice(4);
  return [0, 1, 2].map((b) => {
    const g = rows.filter((r) => (b === 0 ? r[1] >= 40 && r[1] <= 60 : b === 1 ? r[1] >= 79 && r[1] <= 85.0001 : r[1] > 85.0001));
    if (!g.length) return 0;
    const js = g.filter((r) => !r[3] && !r[4]), wm = g.filter((r) => r[3] > 0).length;
    let S = BWIN[b] ? js.filter((r) => r[1] >= BWIN[b][0] && r[1] <= BWIN[b][1]) : [];
    if (S.length < 2) S = js;
    if (!S.length) return [0, 0, wm];
    const R6 = S.filter((r) => r[0] >= c6), U = R6.length >= 3 ? R6 : S;
    return [md(U.map((r) => r[2])), S.length, wm];
  });
}
async function runRent(env, map, job) {
  const { gu, ym, key } = job, now = Date.now();
  await env.DB.prepare("INSERT INTO sync_jobs (key, tried_at) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET tried_at = excluded.tried_at").bind(key, now).run();
  try {
    const items = await fetchMonth(env, gu, ym, RENT), rows = [];
    for (const it of items) {
      const dong = tag(it, "umdNm"), name = tag(it, "aptNm"), jibun = tag(it, "jibun");
      const k = map.n[`${gu}|${dong}|${name}`] || map.j[`${gu}|${dong}|${jibun}`];
      if (!k) continue;
      const y = tag(it, "dealYear"), m = tag(it, "dealMonth"), dd = tag(it, "dealDay");
      const dep = parseInt(tag(it, "deposit").replace(/,/g, ""), 10), mon = parseInt(tag(it, "monthlyRent").replace(/,/g, ""), 10) || 0, ar = Math.round(parseFloat(tag(it, "excluUseAr")) * 10) / 10;
      if (!y || !dep || !ar) continue;
      rows.push([k, String(y).slice(2) + String(m).padStart(2, "0") + String(dd).padStart(2, "0"), ar, dep, mon, /갱신/.test(tag(it, "contractType")) ? 1 : 0]);
    }
    const { results: old } = await env.DB.prepare("SELECT DISTINCT k FROM rents WHERE gu = ? AND ym = ?").bind(gu, ym).all();
    const touched = [...new Set([...rows.map((r) => r[0]), ...old.map((r) => r.k)])];
    await env.DB.batch([
      env.DB.prepare("DELETE FROM rents WHERE gu = ? AND ym = ?").bind(gu, ym),
      env.DB.prepare("INSERT INTO rents (k, gu, ym, d, ar, dep, mon, rn) SELECT json_extract(value,'$[0]'), ?2, ?3, json_extract(value,'$[1]'), json_extract(value,'$[2]'), json_extract(value,'$[3]'), json_extract(value,'$[4]'), json_extract(value,'$[5]') FROM json_each(?1)").bind(JSON.stringify(rows), gu, ym),
      env.DB.prepare("DELETE FROM rents WHERE d < ?").bind(months().pop().slice(2) + "01"),
    ]);
    if (touched.length) {
      const { results: all } = await env.DB.prepare("SELECT k, d, ar, dep, mon, rn FROM rents WHERE k IN (SELECT value FROM json_each(?))").bind(JSON.stringify(touched)).all();
      const by = {}; let mx = "";
      for (const r of all) { (by[r.k] = by[r.k] || []).push([r.d, r.ar, r.dep, r.mon, r.rn]); if (r.d > mx) mx = r.d; }
      const st = touched.map((k) => by[k] ? env.DB.prepare("INSERT OR REPLACE INTO rtk (k, j, upd) VALUES (?, ?, ?)").bind(k, JSON.stringify(rentSum(by[k], mx)), now) : env.DB.prepare("DELETE FROM rtk WHERE k = ?").bind(k));
      for (let i = 0; i < st.length; i += 80) await env.DB.batch(st.slice(i, i + 80));
    }
    await env.DB.prepare("UPDATE sync_jobs SET ok_at = ?, n = ?, miss = 0, err = NULL WHERE key = ?").bind(now, rows.length, key).run();
    return { key, n: rows.length };
  } catch (e) {
    await env.DB.prepare("UPDATE sync_jobs SET err = ? WHERE key = ?").bind(String(e.message || e).slice(0, 300), key).run();
    return { key, err: String(e.message || e) };
  }
}
// 단지 한 곳의 전세·월세 계약 목록 (최근 1년) · [계약일, 전용, 보증금, 월세, 갱신=1]
export async function rentOne(env, k) {
  await ensure(env);
  const { results } = await env.DB.prepare("SELECT d, ar, dep, mon, rn FROM rents WHERE k = ? ORDER BY d DESC LIMIT 300").bind(k).all();
  return JSON.stringify(results.map((r) => [r.d, r.ar, r.dep, r.mon, r.rn]));
}
export async function rentJson(env) {
  await ensure(env);
  const { results } = await env.DB.prepare("SELECT k, j FROM rtk").all();
  return `{${kal(results).map((x) => `"${x.k}":${x.j}`).join(",")}}`;
}

// ---- 분양권·입주권 전매: 아직 단지 목록에 없는 신축이 많아 '구|동|이름'으로 모아요 ----
async function runSilv(env, job) {
  const { gu, ym, key } = job, now = Date.now();
  await env.DB.prepare("INSERT INTO sync_jobs (key, tried_at) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET tried_at = excluded.tried_at").bind(key, now).run();
  try {
    const items = await fetchMonth(env, gu, ym, SILV), rows = [];
    for (const it of items) {
      if (tag(it, "cdealType")) continue;
      const y = tag(it, "dealYear"), m = tag(it, "dealMonth"), dd = tag(it, "dealDay");
      const amt = parseInt(tag(it, "dealAmount").replace(/,/g, ""), 10), ar = Math.round(parseFloat(tag(it, "excluUseAr")) * 10) / 10;
      if (!y || !amt || !ar) continue;
      rows.push([tag(it, "umdNm"), tag(it, "aptNm"), String(y).slice(2) + String(m).padStart(2, "0") + String(dd).padStart(2, "0"), ar, amt, tag(it, "ownershipGbn") || ""]);
    }
    await env.DB.batch([
      env.DB.prepare("DELETE FROM silv WHERE gu = ? AND ym = ?").bind(gu, ym),
      env.DB.prepare("INSERT INTO silv (gu, ym, dong, name, d, ar, amt, kind) SELECT ?2, ?3, json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]'), json_extract(value,'$[3]'), json_extract(value,'$[4]'), json_extract(value,'$[5]') FROM json_each(?1)").bind(JSON.stringify(rows), gu, ym),
      env.DB.prepare("DELETE FROM silv WHERE d < ?").bind(months().pop().slice(2) + "01"),
      env.DB.prepare("UPDATE sync_jobs SET ok_at = ?, n = ?, miss = 0, err = NULL WHERE key = ?").bind(now, rows.length, key),
    ]);
    return { key, n: rows.length };
  } catch (e) {
    await env.DB.prepare("UPDATE sync_jobs SET err = ? WHERE key = ?").bind(String(e.message || e).slice(0, 300), key).run();
    return { key, err: String(e.message || e) };
  }
}
// 앱용: '구|동' → [[이름, 날짜, 면적, 금액, 분양권/입주권], ...]
export async function silvJson(env) {
  await ensure(env);
  const { results } = await env.DB.prepare("SELECT gu, dong, name, d, ar, amt, kind FROM silv ORDER BY d DESC").all();
  const o = {};
  for (const r of results) (o[`${r.gu}|${r.dong}`] = o[`${r.gu}|${r.dong}`] || []).push([r.name, r.d, r.ar, r.amt, r.kind]);
  // 이름 → 단지 id: 매매와 같은 이름표(tmap.json + 운영자가 맞춘 이름)로 이어요 · 앱은 이걸로 신축 단지 시세를 채워요
  try {
    const map = await (await env.ASSETS.fetch(new Request("https://assets.local/data/tmap.json"))).json(), id = {};
    const { results: X } = await env.DB.prepare("SELECT key, k FROM tmap_x").all();
    for (const x of X) map.n[x.key] = x.k;
    for (const r of results) { const k = `${r.gu}|${r.dong}|${r.name}`, v = map.n[k]; if (v && v !== "-") id[k] = v; }
    o._id = id;
  } catch { /* 이름표가 없으면 앱이 이름으로 맞춰요 */ }
  return JSON.stringify(o);
}

// 진단: 새로 신청한 서비스가 이 키로 열리는지 (전월세·분양권)
export async function molitPing2(env, which) {
  const api = which === "silv" ? SILV : RENT, ym = months()[1];
  const q = `?serviceKey=${encodeURIComponent(env.MOLIT_KEY || "")}&LAWD_CD=11110&DEAL_YMD=${ym}&pageNo=1&numOfRows=2`;
  try { const { r, x } = await get(api, q); return { which, status: r.status, code: tag(x, "resultCode"), msg: tag(x, "resultMsg"), total: tag(x, "totalCount"), head: x.slice(0, 600) }; }
  catch (e) { return { which, error: String(e.message || e) }; }
}
