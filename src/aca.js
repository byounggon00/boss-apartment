import { bust } from "./blob.js";
// 학원·교습소: 나이스(NEIS) 교육정보 개방포털 '학원교습소정보'(서울)를 한 달에 한 번 받아서
// 도로명 주소를 카카오로 좌표로 바꿔 둬요. 앱은 구 단위로 좌표만 받아 단지에서 걸어서 10분(700m) 안 학원 수를 세요.
//  · 한 번에 조금씩: 크론마다 목록 1쪽(1,000곳) + 주소 좌표 25개 (워커 한 번 호출의 외부 요청 수 제한 때문에)
//  · 같은 건물 주소는 한 번만 좌표로 바꿔요 (acageo 캐시는 달이 바뀌어도 남겨요)
//  · 과목은 나이스에 없어서 학원 이름·교습과정으로 나눠요: m 수학 · e 영어 · k 국어·논술 · s 과학 · a 예체능 · x 그 밖
const PAGE = 1000, GEO_N = 25;

async function ensure(env) {
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS aca (id TEXT PRIMARY KEY, gu TEXT, nm TEXT, sb TEXT, addr TEXT, ym TEXT)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS aca_gu ON aca (gu)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS acageo (addr TEXT PRIMARY KEY, lat REAL, lng REAL, at INTEGER)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS acakv (k TEXT PRIMARY KEY, v TEXT)"),
  ]);
}
const kv = async (env, k) => { const r = await env.DB.prepare("SELECT v FROM acakv WHERE k = ?").bind(k).first(); return r ? r.v : null; };
const kvSet = (env, k, v) => env.DB.prepare("INSERT INTO acakv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(k, String(v)).run();
const ymNow = () => new Date(Date.now() + 9 * 36e5).toISOString().slice(0, 7);

// 아이들 학원만: 입시·보습, 국제화(외국어), 예능, 종합 (독서실·직업기술·성인 인문사회는 빼요)
const KEEP = /입시|보습|국제|외국어|예능|종합/;
function subj(nm, crse, realm) {
  const t = `${nm} ${crse}`;
  if (/수학|매쓰|math|수리/i.test(t)) return "m";
  if (/영어|잉글|english|어학|토플|토익|국제화|외국어/i.test(t) || /국제/.test(realm)) return "e";
  if (/국어|논술|독서|글쓰기|문해/.test(t)) return "k";
  if (/과학|사이언스|science|물리|화학|생물/i.test(t)) return "s";
  if (/예능/.test(realm) || /피아노|음악|미술|발레|무용|바이올린|플룻|드럼|보컬|댄스|아트/.test(t)) return "a";
  return "x";
}
const guOf = (addr, zone) => { const m = String(addr || "").match(/서울특별시\s+([가-힣]{1,4}구)/) || String(zone || "").match(/([가-힣]{1,4}구)/); return m ? m[1] : ""; };
// 도로명 주소에서 건물까지만 (층·호수·괄호는 빼요) → 같은 건물은 같은 주소
const bldg = (a) => String(a || "").replace(/\(.*?\)/g, "").replace(/,.*$/, "").replace(/\s+\d+층.*$/, "").replace(/\s+/g, " ").trim().slice(0, 80);

async function listPage(env, pi) {
  const u = `https://open.neis.go.kr/hub/acaInsTiInfo?KEY=${encodeURIComponent(env.NEIS_KEY)}&Type=json&pIndex=${pi}&pSize=${PAGE}&ATPT_OFCDC_SC_CODE=B10`;
  const r = await fetch(u); if (!r.ok) throw new Error("neis " + r.status);
  const j = await r.json(), blk = j.acaInsTiInfo;
  if (!blk) { const code = j.RESULT && j.RESULT.CODE; if (code === "INFO-200") return { rows: [], total: 0 }; throw new Error("neis " + (code || "?")); }
  const head = (blk[0] && blk[0].head) || [], total = +((head[0] || {}).list_total_count || 0), rows = (blk[1] && blk[1].row) || [];
  return { rows, total };
}

// 크론에서 매번 불러요. 끝났으면 아무 일도 안 해요.
export async function runAca(env, opt = {}) {
  if (!env.NEIS_KEY) return { skip: "no key" };
  await ensure(env);
  const ym = ymNow(), out = { ym };
  let cur = await kv(env, "ym"), pi = +(await kv(env, "pi")) || 0;
  if (cur !== ym) { cur = ym; pi = 1; await kvSet(env, "ym", ym); await kvSet(env, "pi", 1); await kvSet(env, "done", 0); }
  const pages = opt.pages || 1;
  for (let i = 0; i < pages && pi > 0; i++) {
    const { rows, total } = await listPage(env, pi);
    const st = [];
    for (const r of rows) {
      if (!/개원/.test(r.REG_STTUS_NM || "")) continue;
      if (!KEEP.test(`${r.REALM_SC_NM || ""} ${r.LE_ORD_NM || ""}`)) continue;
      const addr = bldg(r.FA_RDNMA), gu = guOf(r.FA_RDNMA, r.ADMST_ZONE_NM); if (!addr || !gu) continue;
      const id = String(r.ACA_ASNUM || r.ACA_NM + "|" + addr).slice(0, 40);
      st.push(env.DB.prepare("INSERT INTO aca (id, gu, nm, sb, addr, ym) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET gu = excluded.gu, nm = excluded.nm, sb = excluded.sb, addr = excluded.addr, ym = excluded.ym")
        .bind(id, gu, String(r.ACA_NM || "").slice(0, 40), subj(r.ACA_NM || "", `${r.LE_CRSE_NM || ""} ${r.LE_CRSE_LIST_NM || ""}`, r.REALM_SC_NM || ""), addr, ym));
    }
    for (let k = 0; k < st.length; k += 80) await env.DB.batch(st.slice(k, k + 80));
    out.page = pi; out.total = total; out.kept = (out.kept || 0) + st.length;
    if (!rows.length || pi * PAGE >= total) {
      // 한 바퀴 끝: 이번 달에 안 보인 학원(폐원 등)은 지워요
      await env.DB.prepare("DELETE FROM aca WHERE ym <> ?").bind(ym).run();
      pi = 0; await kvSet(env, "done", Date.now());
    } else pi++;
    await kvSet(env, "pi", pi);
  }
  // 좌표가 없는 건물 주소를 조금씩
  if (env.KAKAO_REST_KEY) {
    const { results } = await env.DB.prepare("SELECT a.addr, MIN(a.gu) AS gu FROM aca a LEFT JOIN acageo g ON g.addr = a.addr WHERE g.addr IS NULL GROUP BY a.addr ORDER BY gu LIMIT ?").bind(opt.geo || GEO_N).all();
    let ok = 0;
    for (const { addr } of results || []) {
      let lat = null, lng = null;
      try {
        const r = await fetch("https://dapi.kakao.com/v2/local/search/address.json?query=" + encodeURIComponent(addr), { headers: { authorization: `KakaoAK ${env.KAKAO_REST_KEY}` } });
        if (r.ok) { const d = ((await r.json()).documents || [])[0]; if (d) { lat = +d.y; lng = +d.x; ok++; } }
        else if (r.status === 429) break;
      } catch {}
      // 못 찾은 주소도 기록해서 다시 묻지 않아요 (lat 비움)
      await env.DB.prepare("INSERT INTO acageo (addr, lat, lng, at) VALUES (?, ?, ?, ?) ON CONFLICT(addr) DO UPDATE SET lat = excluded.lat, lng = excluded.lng, at = excluded.at").bind(addr, lat, lng, Date.now()).run();
    }
    out.geo = ok; out.geoTried = (results || []).length;
    // 좌표가 새로 생긴 구는 다음 요청에서 학원 목록을 새로 만들어요
    if ((results || []).length) {
      const ph = results.map(() => "?").join(",");
      const { results: gs } = await env.DB.prepare(`SELECT DISTINCT gu FROM aca WHERE addr IN (${ph})`).bind(...results.map((r) => r.addr)).all();
      for (const { gu } of gs || []) if (gu) await bust(env, "aca|" + gu);
    }
  }
  return out;
}

export async function acaStatus(env) {
  await ensure(env);
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM aca").first(), g = await env.DB.prepare("SELECT COUNT(*) AS n FROM aca a JOIN acageo g ON g.addr = a.addr WHERE g.lat IS NOT NULL").first();
  const left = await env.DB.prepare("SELECT COUNT(DISTINCT a.addr) AS n FROM aca a LEFT JOIN acageo g ON g.addr = a.addr WHERE g.addr IS NULL").first();
  return { key: !!env.NEIS_KEY, ym: await kv(env, "ym"), page: +(await kv(env, "pi")) || 0, done: +(await kv(env, "done")) || 0, n: n ? n.n : 0, withXY: g ? g.n : 0, addrLeft: left ? left.n : 0 };
}

// 구 하나의 학원 좌표: [[lat, lng, 과목], ...] (소수 넷째 자리 ≈ 10m)
export async function acaJson(env, gu) {
  await ensure(env);
  const { results } = await env.DB.prepare("SELECT g.lat, g.lng, a.sb FROM aca a JOIN acageo g ON g.addr = a.addr WHERE a.gu = ? AND g.lat IS NOT NULL").bind(gu).all();
  const st = await acaStatus(env);
  // 이 구 주소가 모두 좌표로 바뀌었을 때만 도보권 숫자를 보여 줘요 (중간 숫자는 실제보다 적어서)
  const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM aca a LEFT JOIN acageo g ON g.addr = a.addr WHERE a.gu = ? AND g.addr IS NULL").bind(gu).first();
  return JSON.stringify({ gready: !!(left && left.n === 0) && (results || []).length > 0, L: (results || []).map((r) => [Math.round(r.lat * 1e4) / 1e4, Math.round(r.lng * 1e4) / 1e4, r.sb]), ready: !!st.done && st.addrLeft === 0, ym: st.ym });
}
