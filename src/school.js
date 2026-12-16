// 학교알리미 공시정보 OpenAPI — 항목별 apiType 번호를 확인하는 운영자 점검용
// 개발자 가이드가 PDF라서, 번호를 하나씩 불러 보고 어떤 항목이 나오는지 보여줘요
const URL0 = "https://www.schoolinfo.go.kr/openApi.do";

export async function schoolProbe(env, from, to, kind, yr, types, brief = false) {
  if (!env.SCHOOLINFO_KEY) return { error: "SCHOOLINFO_KEY 없음" };
  // 번호마다 동시에 불러요 (하나씩 기다리면 서버 제한 시간을 넘어서 화면이 안 열려요) · https가 막히면 http로 한 번 더
  const one = async (t) => {
    const q = `?apiKey=${encodeURIComponent(env.SCHOOLINFO_KEY)}&apiType=${t}&pbanYr=${yr}&schulKndCode=${kind}&sidoCode=11&sggCode=11680`;
    let last = "";
    for (const base of [URL0, URL0.replace("https", "http")]) {
      try {
        const r = await fetch(base + q, { signal: AbortSignal.timeout(8000) });
        const x = await r.text();
        let j = null; try { j = JSON.parse(x); } catch { /* JSON 아님 */ }
        const arr = j && (Array.isArray(j.list) ? j.list : Object.values(j).find((v) => Array.isArray(v)));
        if (brief) {
          // 학업성취(교과명)·진로(특목고 등) 항목을 찾기 쉽게 첫 몇 줄의 글자를 훑어요
          const txt = arr ? JSON.stringify(arr.slice(0, 40)) : "";
          const hit = ["국어", "수학", "영어", "성취", "과학고", "외국어고", "국제고", "자율형", "특목", "특성화", "진학"].filter((w) => txt.includes(w));
          return { t, n: arr ? arr.length : 0, hit, keys: arr && arr[0] ? Object.keys(arr[0]).slice(0, 30).join(",") : "", first: hit.length && arr[0] ? JSON.stringify(arr[0]).slice(0, 600) : "" };
        }
        return { t, via: base.slice(0, 5), status: r.status, top: j ? Object.keys(j).slice(0, 6) : null, n: arr ? arr.length : null,
          keys: arr && arr[0] ? Object.keys(arr[0]).slice(0, 40) : null, first: arr && arr[0] ? JSON.stringify(arr[0]).slice(0, 300) : null,
          head: arr ? null : x.slice(0, 200) };
      } catch (e) { last = base.slice(0, 5) + " " + (e.name === "TimeoutError" ? "시간 초과" : String(e.message || e).slice(0, 80)); }
    }
    return { t, error: last };
  };
  const ts = types && types.length ? types.slice(0, 10) : []; if (!ts.length) for (let t = from; t <= to; t++) ts.push(String(t).padStart(2, "0"));
  const out = await Promise.all(ts.map(one));
  return brief ? out.filter((x) => x.n || x.error) : out;
}

// ---- 수집: 구 하나씩(초·중 × 학년별·학급별 학생수(09) · 전출입(10)) ----
const KIND = { "02": "e", "03": "m" };
async function call(env, type, kind, sgg, yr) {
  const q = `?apiKey=${encodeURIComponent(env.SCHOOLINFO_KEY)}&apiType=${type}&pbanYr=${yr}&schulKndCode=${kind}&sidoCode=11&sggCode=${sgg}`;
  let last = "";
  for (const base of [URL0, URL0.replace("https", "http")]) {
    try {
      const r = await fetch(base + q, { signal: AbortSignal.timeout(10000) });
      const j = JSON.parse(await r.text());
      const arr = Array.isArray(j.list) ? j.list : Object.values(j).find((v) => Array.isArray(v));
      if (arr) return { arr };
      return { msg: j.resultMsg || "응답에 목록 없음" };
    } catch (e) { last = e.name === "TimeoutError" ? "시간 초과" : String(e.message || e).slice(0, 80); }
  }
  return { msg: last };
}
const n = (v) => { const x = parseFloat(String(v ?? "").replace(/,/g, "")); return Number.isFinite(x) ? x : null; };

export async function schoolRun(env, sgg) {
  if (!env.SCHOOLINFO_KEY) return { error: "SCHOOLINFO_KEY 없음" };
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS school (nm TEXT PRIMARY KEY, kind TEXT, sgg TEXT, cls REAL, stu INTEGER, mvin INTEGER, mvt INTEGER, yr TEXT, at INTEGER)").run();
  const y0 = new Date(Date.now() + 9 * 3600e3).getUTCFullYear(), msgs = [], rows = {};
  for (const kind of ["02", "03"]) {
    let got = null;
    // 올해 공시가 아직 없으면 작년으로
    for (const yr of [y0, y0 - 1]) {
      const [a, b] = await Promise.all([call(env, "09", kind, sgg, yr), call(env, "10", kind, sgg, yr)]);
      if (a.arr && a.arr.length) { got = { a: a.arr, b: b.arr || [], yr }; if (!b.arr) msgs.push(`${kind}/10/${yr}: ${b.msg}`); break; }
      msgs.push(`${kind}/09/${yr}: ${a.msg || "0건"}`);
    }
    if (!got) continue;
    for (const it of got.a) {
      const nm = String(it.SCHUL_NM || "").trim(); if (!nm) continue;
      rows[nm] = { kind: KIND[kind], cls: n(it.COL_SUM), stu: n(it.COL_S_SUM), yr: String(got.yr) };
      // 학년별 학생 수: 항목 이름이 COL_S1 / COL_S_1 꼴이라 숫자로 학년을 읽어요 (없으면 비워 둬요)
      const g = [];
      for (const [k, v] of Object.entries(it)) { const m = /^COL_S_?([1-6])$/.exec(k); if (m && n(v) != null) g[+m[1] - 1] = n(v); }
      if (g.filter((x) => x > 0).length >= 3) rows[nm].gr = JSON.stringify(Array.from(g, (x) => x || 0));
    }
    for (const it of got.b) {
      const nm = String(it.SCHUL_NM || "").trim(); if (!rows[nm]) continue;
      rows[nm].mvin = n(it.MVIN_SUM); rows[nm].mvt = n(it.MVT_SUM);
      // 초등 5·6학년 전입·전출: 1학년 입학·새 아파트 입주보다 '중학교 배정을 보고 이사 오는' 움직임에 가까워요
      if (!rows[nm].gr) { const g = []; for (let i = 1; i <= 6; i++) { const v = n(it["STDNT_SUM_2" + i]); if (v != null) g[i - 1] = v; } if (g.filter((x) => x > 0).length >= 3) rows[nm].gr = JSON.stringify(Array.from(g, (x) => x || 0)); }
      if (kind === "02") { rows[nm].gi = (n(it.COL_251) || 0) + (n(it.COL_261) || 0); rows[nm].go = (n(it.COL_252) || 0) + (n(it.COL_262) || 0); rows[nm].gs = (n(it.STDNT_SUM_25) || 0) + (n(it.STDNT_SUM_26) || 0); }
    }
  }
  for (const c of ["gi", "go", "gs", "gr"]) { try { await env.DB.prepare(`ALTER TABLE school ADD COLUMN ${c} ${c === "gr" ? "TEXT" : "INTEGER"}`).run(); } catch { /* 이미 있어요 */ } }
  // 사립 초등학교 위치 (학교기본정보 0번): '내 조건'에서 사립초를 생각하는 집의 등하교 거리용
  try {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS privsch (nm TEXT PRIMARY KEY, sgg TEXT, lat REAL, lng REAL, at INTEGER)").run();
    const b0 = await call(env, "0", "02", sgg, y0);
    const P = (b0.arr || []).filter((it) => /사립/.test(String(it.FOND_SC_CODE || "")) && String(it.ABSCH_YN || "N") !== "Y" && n(it.LTTUD) && n(it.LGTUD));
    if (P.length) await env.DB.batch(P.map((it) => env.DB.prepare("INSERT OR REPLACE INTO privsch (nm, sgg, lat, lng, at) VALUES (?, ?, ?, ?, ?)").bind(String(it.SCHUL_NM).trim(), sgg, n(it.LTTUD), n(it.LGTUD), Date.now())));
    else if (!b0.arr) msgs.push(`사립초: ${b0.msg}`);
    rows.__priv = P.length;
  } catch (e) { msgs.push("사립초: " + String(e.message || e).slice(0, 60)); }
  const pv = rows.__priv || 0; delete rows.__priv;
  const now = Date.now(), st = Object.entries(rows).map(([nm, r]) => env.DB.prepare("INSERT OR REPLACE INTO school (nm, kind, sgg, cls, stu, mvin, mvt, yr, at, gi, go, gs, gr) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(nm, r.kind, sgg, r.cls, r.stu, r.mvin ?? null, r.mvt ?? null, r.yr, now, r.gi ?? null, r.go ?? null, r.gs ?? null, r.gr ?? null));
  for (let i = 0; i < st.length; i += 80) await env.DB.batch(st.slice(i, i + 80));
  return { sgg, n: st.length, priv: pv, msgs, sample: Object.entries(rows)[0] || null };
}

export async function schoolJson(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS school (nm TEXT PRIMARY KEY, kind TEXT, sgg TEXT, cls REAL, stu INTEGER, mvin INTEGER, mvt INTEGER, yr TEXT, at INTEGER)").run();
  for (const c of ["gi", "go", "gs", "gr"]) { try { await env.DB.prepare(`ALTER TABLE school ADD COLUMN ${c} ${c === "gr" ? "TEXT" : "INTEGER"}`).run(); } catch { /* 이미 있어요 */ } }
  const { results } = await env.DB.prepare("SELECT nm, kind, cls, stu, mvin, mvt, yr, gi, go, gs, gr FROM school").all();
  const o = {};
  for (const r of results) o[r.nm] = [r.kind, r.cls, r.stu, r.mvin, r.mvt, r.yr, r.gi, r.go, r.gs, r.gr ? JSON.parse(r.gr) : null];
  return JSON.stringify(o);
}

export async function privJson(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS privsch (nm TEXT PRIMARY KEY, sgg TEXT, lat REAL, lng REAL, at INTEGER)").run();
  const { results } = await env.DB.prepare("SELECT nm, lat, lng FROM privsch").all();
  return JSON.stringify(results.map((r) => [r.nm, r.lat, r.lng]));
}
