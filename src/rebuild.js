// 주변 개발 계획 — 서울 열린데이터광장 「서울시 도시계획사업(서울플랜+) 정비사업 현황」(OA-23112, 서비스 vnBsnsNmtn)
// 이용허락범위 제한 없음. 재건축·재개발 구역의 위치·추진단계·공급세대를 받아 단지 상세에 "주변 개발 계획"으로 보여 줘요.
// 목록은 일주일에 한 번 새로 받고, 좌표(카카오 주소 검색)는 크론마다 조금씩 채워요. 다 채우면 아무 일도 안 해요.
// 키는 이미 쓰고 있는 SEOUL_KEY(서울 열린데이터광장 인증키) 하나로 돼요.

const DAY = 864e5, SVC = "vnBsnsNmtn", PAGE = 1000;
let ready = false;

async function ensure(env) {
  if (ready) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS rebuild (id TEXT PRIMARY KEY, d TEXT, geo TEXT, gAt INTEGER, err TEXT, at INTEGER)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS rebuild_meta (k TEXT PRIMARY KEY, v TEXT)").run();
  ready = true;
}
class Budget { constructor(n) { this.n = n; } take() { if (this.n <= 0) { const e = new Error("BUDGET"); e.budget = true; throw e; } this.n--; } }
const s = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
const num = (v) => { const x = parseFloat(String(v ?? "").replace(/,/g, "")); return Number.isFinite(x) ? x : null; };
const meta = async (env, k) => { const r = await env.DB.prepare("SELECT v FROM rebuild_meta WHERE k = ?").bind(k).first(); return r ? r.v : null; };
const setMeta = (env, k, v) => env.DB.prepare("INSERT INTO rebuild_meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(k, String(v)).run();

async function page(env, a, bud) {
  bud.take();
  const key = encodeURIComponent(String(env.SEOUL_KEY).trim());
  const r = await fetch(`http://openapi.seoul.go.kr:8088/${key}/json/${SVC}/${a}/${a + PAGE - 1}/`, { signal: AbortSignal.timeout(20000) });
  const j = await r.json().catch(() => null), b = j && j[SVC];
  if (!b) throw new Error(String((j && j.RESULT && `${j.RESULT.CODE} ${j.RESULT.MESSAGE}`) || `http ${r.status}`).slice(0, 120));
  return { rows: b.row || [], total: +b.list_total_count || 0 };
}

// 앱에 필요한 칸만 남겨요
function pick(x) {
  return {
    n: s(x.BSNS_NAME), k: s(x.CLASSIFY_L_NM || x.CLASSIFY_G_NM), g: s(x.CLASSIFY_G_NM), gu: s(x.SITE_CODE_NM), a: s(x.BSNS_ADDR),
    st: s(x.PROPEL_CD_NM), dt: s(x.PROPEL_DT), u: num(x.SUPLY_HSHLD) || 0, fl: num(x.FLOOR) || 0, ar: num(x.BSNS_AREA) || 0,
  };
}
const idOf = (d) => `${d.gu}|${d.n}|${d.a}`.slice(0, 200);

async function kakao(env, kind, q, bud) {
  bud.take();
  const r = await fetch(`https://dapi.kakao.com/v2/local/search/${kind}.json?query=${encodeURIComponent(q)}`, { headers: { authorization: `KakaoAK ${env.KAKAO_REST_KEY}` } });
  if (!r.ok) throw new Error(`카카오 ${kind} ${r.status}`);
  return (await r.json()).documents || [];
}
// "공릉동 254 일대", "신림동 808번지 일원 (외 3필지)" → "서울 노원구 공릉동 254"
async function geocode(env, d, bud) {
  if (!env.KAKAO_REST_KEY) return { none: 1, why: "KAKAO_REST_KEY 없음" };
  const base = d.a.replace(/\(.*?\)/g, " ").replace(/^서울(특별시)?\s*/, "").replace(new RegExp("^" + d.gu + "\\s*"), "").replace(/\s+/g, " ").trim();
  const cut = base.replace(/\s*(번지|일원|일대|외\s*\d+\s*필지|외\s|,|및\s).*$/, "").replace(/번지$/, "").trim();
  const tries = [...new Set([cut, cut.replace(/(\d+)-\d+$/, "$1")].filter((q) => q.length >= 3).map((q) => `서울 ${d.gu} ${q}`))];
  for (const q of tries) {
    const doc = (await kakao(env, "address", q, bud))[0];
    if (doc && String(doc.address_name || "").includes(d.gu)) {
      const ad = doc.address || doc.road_address || {};
      return { x: +doc.x, y: +doc.y, dong: ad.region_3depth_h_name || ad.region_3depth_name || "", by: "addr" };
    }
  }
  if (d.n) {
    const L = await kakao(env, "keyword", `${d.gu} ${d.n}`, bud);
    const doc = L.find((v) => String(v.address_name || "").startsWith("서울") && String(v.address_name).includes(d.gu));
    if (doc) return { x: +doc.x, y: +doc.y, dong: String(doc.address_name).split(/\s+/)[2] || "", by: "name" };
  }
  return { none: 1, why: "못 찾음: " + (d.gu + " " + base).slice(0, 60) };
}

export async function runRebuild(env, budget = 12, force = false) {
  if (!env.SEOUL_KEY) return { error: "SEOUL_KEY 없음" };
  await ensure(env);
  const bud = new Budget(budget), now = Date.now(), out = { list: 0, geo: 0 };
  try {
    const last = await meta(env, "listAt");
    if (force || !last || now - +last > 7 * DAY) {
      const all = [];
      for (let a = 1; a <= 20001; a += PAGE) {
        const { rows, total } = await page(env, a, bud);
        all.push(...rows); out.total = total;
        if (rows.length < PAGE || all.length >= total) break;
      }
      const keep = new Map();
      for (const x of all) { const d = pick(x); if (d.n && d.gu) keep.set(idOf(d), d); }
      for (const [id, d] of keep) {
        // id에 주소가 들어 있어 주소가 바뀌면 새 행으로 들어가 좌표를 다시 찾아요
        await env.DB.prepare("INSERT INTO rebuild (id, d, at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET d = excluded.d, at = excluded.at").bind(id, JSON.stringify(d), now).run();
      }
      const { results } = await env.DB.prepare("SELECT id FROM rebuild").all();
      for (const r of results) if (!keep.has(r.id)) await env.DB.prepare("DELETE FROM rebuild WHERE id = ?").bind(r.id).run();
      await setMeta(env, "listAt", now);
      out.list = keep.size;
      if (all[0]) await setMeta(env, "sample", JSON.stringify(all[0]).slice(0, 1500));
    }
    const { results } = await env.DB.prepare("SELECT id, d, gAt FROM rebuild WHERE geo IS NULL").all();
    out.noGeo = results.length; out.fail = 0;
    for (const r of results) {
      if (!force && r.gAt && now - r.gAt < 7 * DAY) continue; // 못 찾은 곳은 일주일 뒤 다시
      const d = JSON.parse(r.d);
      let g, err = null;
      try { g = await geocode(env, d, bud); } catch (e) { if (e.budget) throw e; err = String(e.message || e).slice(0, 120); }
      if (g && g.none) err = g.why;
      await env.DB.prepare("UPDATE rebuild SET geo = ?, gAt = ?, err = ? WHERE id = ?").bind(g && !g.none ? JSON.stringify(g) : null, now, err, r.id).run();
      if (err) { out.fail++; out.lastErr = err; } else out.geo++;
    }
  } catch (e) {
    if (!e.budget) return { ...out, error: String(e.message || e).slice(0, 200) };
    out.more = 1;
  }
  return out;
}

// 앱용: [[이름, 구분, 구, 동, 단계, 공급세대, 층수, 위도, 경도]]
export async function rebuildJson(env) {
  await ensure(env);
  const { results } = await env.DB.prepare("SELECT d, geo FROM rebuild WHERE geo IS NOT NULL").all();
  const out = [];
  for (const r of results) {
    try {
      const d = JSON.parse(r.d), g = JSON.parse(r.geo);
      if (!g.x || !g.y) continue;
      out.push([d.n, d.k, d.gu, g.dong || "", d.st, d.u || 0, d.fl || 0, Math.round(g.y * 1e5) / 1e5, Math.round(g.x * 1e5) / 1e5]);
    } catch { /* 깨진 행 */ }
  }
  return JSON.stringify(out);
}

export async function rebuildStatus(env) {
  await ensure(env);
  const t = await env.DB.prepare("SELECT COUNT(*) n, SUM(CASE WHEN geo IS NOT NULL THEN 1 ELSE 0 END) g FROM rebuild").first();
  const { results: errs } = await env.DB.prepare("SELECT id, err FROM rebuild WHERE geo IS NULL AND err IS NOT NULL LIMIT 8").all();
  const { results: st } = await env.DB.prepare("SELECT json_extract(d,'$.st') st, COUNT(*) n FROM rebuild GROUP BY st ORDER BY n DESC").all();
  return { key: !!env.SEOUL_KEY, kakao: !!env.KAKAO_REST_KEY, total: t.n || 0, geo: t.g || 0, listAt: +(await meta(env, "listAt")) || null, stages: st, errs, sample: await meta(env, "sample") };
}
