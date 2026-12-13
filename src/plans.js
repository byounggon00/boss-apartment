// 입주 예정 단지 — 한국부동산원 청약홈 분양정보(공공데이터포털 15098547)
// 서울 공고 중 2021년 이후 공고된 것에서 "입주 예정 연월"이 아직 오지 않은 단지만 모아요.
// K-apt 에는 입주 뒤에야 올라오니, 그 전까지 앱에서 검색·상세·맞대결용으로만 보여줘요 (순위에서는 빠져요).
// 목록은 일주일에 한 번 새로 받고, 좌표(카카오 주소 검색)는 한 번에 조금씩 채워요.

const DETAIL = "https://api.odcloud.kr/api/ApplyhomeInfoDetailSvc/v1/getAPTLttotPblancDetail";
const DAY = 864e5;
let ready = false;

async function ensure(env) {
  if (ready) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS plans (id TEXT PRIMARY KEY, d TEXT, geo TEXT, gAt INTEGER, at INTEGER)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS plans_meta (k TEXT PRIMARY KEY, v TEXT)").run();
  try { await env.DB.prepare("ALTER TABLE plans ADD COLUMN err TEXT").run(); } catch { /* 이미 있어요 */ }
  ready = true;
}

class Budget { constructor(n) { this.n = n; } take() { if (this.n <= 0) { const e = new Error("BUDGET"); e.budget = true; throw e; } this.n--; } }
const up = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k.toUpperCase(), v]));
const pk = (o, ...ks) => { for (const k of ks) if (o[k] != null && o[k] !== "") return o[k]; return null; };
const num = (v) => { const x = parseFloat(String(v ?? "").replace(/,/g, "")); return Number.isFinite(x) ? x : null; };
const ym = (t) => new Date(t + 9 * 36e5).toISOString().slice(0, 7).replace("-", "");

async function page(env, p, bud) {
  bud.take();
  const q = new URLSearchParams({ page: String(p), perPage: "500", serviceKey: env.MOLIT_KEY || "" });
  q.set("cond[SUBSCRPT_AREA_CODE_NM::EQ]", "서울");
  q.set("cond[RCRIT_PBLANC_DE::GTE]", "2021-01-01");
  const r = await fetch(`${DETAIL}?${q}`, { signal: AbortSignal.timeout(20000), headers: { accept: "application/json" } });
  const x = await r.text();
  let j = null;
  try { j = JSON.parse(x); } catch { /* XML 오류 */ }
  if (!r.ok || !j || !Array.isArray(j.data)) throw new Error(`${r.status} ${(j && (j.msg || j.message)) || x.replace(/<[^>]+>/g, " ").slice(0, 120)}`);
  return { rows: j.data.map(up), total: +j.totalCount || +j.matchCount || 0 };
}

async function kakao(env, kind, q, bud) {
  bud.take();
  const r = await fetch(`https://dapi.kakao.com/v2/local/search/${kind}.json?query=${encodeURIComponent(q)}`, { headers: { authorization: `KakaoAK ${env.KAKAO_REST_KEY}` } });
  if (!r.ok) throw new Error(`카카오 ${kind} ${r.status}`);
  return (await r.json()).documents || [];
}
// 주소 → 좌표. 공고 주소는 "서울특별시 성북구 장위동 25-55번지 일원"처럼 꼬리가 붙어 있어 지번까지만 남겨요.
// 그래도 못 찾으면 단지 이름으로 장소 검색(서울 안 결과만)
async function geocode(env, addr, name, bud) {
  if (!env.KAKAO_REST_KEY) return { none: 1, why: "KAKAO_REST_KEY 없음" };
  const base = String(addr || "").replace(/\(.*?\)/g, " ").replace(/\s+/g, " ").trim();
  const tries = [...new Set([
    base.replace(/\s*(번지|일원|일대|외\s*\d+\s*필지|외\s).*$/, "").trim(),
    base.replace(/^(서울특별시\s+\S+구\s+\S+?(동|가|로|길)\d*\s*[가-힣]*\s*\d+(-\d+)?).*$/, "$1").trim(),
  ].filter((q) => q.length > 6))];
  for (const q of tries) {
    const doc = (await kakao(env, "address", q, bud))[0];
    if (doc) {
      const a = doc.address || {}, ra = doc.road_address || {};
      return { x: +doc.x, y: +doc.y, gu: a.region_2depth_name || ra.region_2depth_name || "", dong: a.region_3depth_name || ra.region_3depth_name || "", by: "addr" };
    }
  }
  if (name) {
    const gu = (base.match(/서울특별시\s+(\S+구)/) || [])[1] || "";
    const L = await kakao(env, "keyword", `${gu} ${String(name).replace(/\s+/g, " ")}`.trim(), bud);
    const doc = L.find((d) => String(d.address_name || "").startsWith("서울") && (!gu || String(d.address_name).includes(gu)));
    if (doc) { const p = String(doc.address_name).split(/\s+/); return { x: +doc.x, y: +doc.y, gu: p[1] || "", dong: p[2] || "", by: "name" }; }
  }
  return { none: 1, why: "주소·이름 모두 못 찾음: " + base.slice(0, 60) };
}

export async function runPlans(env, budget = 30, force = false) {
  if (!env.MOLIT_KEY) return { error: "MOLIT_KEY 없음" };
  await ensure(env);
  const bud = new Budget(budget), now = Date.now(), out = { list: 0, kept: 0, geo: 0 };
  try {
    const last = await env.DB.prepare("SELECT v FROM plans_meta WHERE k = 'listAt'").first();
    out.listAt = last ? new Date(+last.v + 9 * 36e5).toISOString().slice(0, 16) : null;
    if (force || !last || now - +last.v > 7 * DAY) {
      const all = [];
      for (let p = 1; p <= 8; p++) {
        const { rows, total } = await page(env, p, bud);
        all.push(...rows);
        out.total = total;
        if (rows.length < 500 || all.length >= total) break;
      }
      out.list = all.length;
      // 점검용: 입주 예정 연월이 가장 늦은 것, 기준 연월
      out.cut = ym(now);
      out.mvMax = all.map((d) => String(pk(d, "MVN_PREARNGE_YM") || "").replace(/[^0-9]/g, "")).sort().pop() || "";
      // 입주 예정 연월이 이번 달 이후인 공고만, 같은 단지(주택관리번호)는 세대수가 가장 큰 공고 하나로
      const cut = ym(now), best = {};
      for (const d of all) {
        const mv = String(pk(d, "MVN_PREARNGE_YM") || "").replace(/[^0-9]/g, "").slice(0, 6);
        const hm = String(pk(d, "HOUSE_MANAGE_NO") || "");
        if (!hm || mv.length < 6 || mv < cut) continue;
        const u = num(pk(d, "TOT_SUPLY_HSHLDCO")) || 0;
        if (!best[hm] || u > (num(pk(best[hm], "TOT_SUPLY_HSHLDCO")) || 0)) best[hm] = d;
      }
      const keep = Object.keys(best);
      for (const hm of keep) await env.DB.prepare("INSERT INTO plans (id, d, at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET d = excluded.d, at = excluded.at").bind(hm, JSON.stringify(best[hm]), now).run();
      // 이번 목록에서 빠진 단지(입주 연월이 지났거나 공고가 없어짐)는 지워요
      const { results } = await env.DB.prepare("SELECT id FROM plans").all();
      const ks = new Set(keep);
      for (const r of results) if (!ks.has(r.id)) await env.DB.prepare("DELETE FROM plans WHERE id = ?").bind(r.id).run();
      await env.DB.prepare("INSERT INTO plans_meta (k, v) VALUES ('listAt', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(String(now)).run();
      out.kept = keep.length;
    }
    const { results } = await env.DB.prepare("SELECT id, d, gAt FROM plans WHERE geo IS NULL").all();
    out.noGeo = results.length; out.fail = 0;
    for (const r of results) {
      if (!force && r.gAt && now - r.gAt < DAY) continue;
      const d = JSON.parse(r.d);
      let g, err = null;
      try { g = await geocode(env, pk(d, "HSSPLY_ADRES"), pk(d, "HOUSE_NM"), bud); } catch (e) { if (e.budget) throw e; err = String(e.message || e).slice(0, 120); }
      if (g && g.none) err = g.why;
      await env.DB.prepare("UPDATE plans SET geo = ?, gAt = ?, err = ? WHERE id = ?").bind(g && !g.none ? JSON.stringify(g) : null, now, err, r.id).run();
      if (err) { out.fail++; out.lastErr = err; } else out.geo++;
    }
  } catch (e) {
    if (!e.budget) return { ...out, error: String(e.message || e).slice(0, 200) };
    out.more = 1;
  }
  return out;
}

// 앱용: [{ id, n 이름, a 주소, gu, dong, x, y, u 공급 세대수(일반+특공), mv 입주 연월 "YYYYMM", bld 시공사 }]
export async function plansJson(env) {
  await ensure(env);
  const { results } = await env.DB.prepare("SELECT id, d, geo FROM plans WHERE geo IS NOT NULL").all();
  const out = [];
  for (const r of results) {
    try {
      const d = JSON.parse(r.d), g = JSON.parse(r.geo);
      if (!g.x || !g.y) continue;
      out.push({
        id: r.id, n: pk(d, "HOUSE_NM") || "", a: pk(d, "HSSPLY_ADRES") || "", gu: g.gu || "", dong: g.dong || "", x: g.x, y: g.y,
        u: num(pk(d, "TOT_SUPLY_HSHLDCO")) || 0, mv: String(pk(d, "MVN_PREARNGE_YM") || "").replace(/[^0-9]/g, "").slice(0, 6),
        bld: pk(d, "CNSTRCT_ENTRPS_NM") || "",
      });
    } catch { /* 깨진 행은 건너뛰어요 */ }
  }
  return JSON.stringify(out);
}

export async function plansStatus(env) {
  await ensure(env);
  const t = await env.DB.prepare("SELECT COUNT(*) n, SUM(CASE WHEN geo IS NOT NULL THEN 1 ELSE 0 END) g FROM plans").first();
  const last = await env.DB.prepare("SELECT v FROM plans_meta WHERE k = 'listAt'").first();
  const { results } = await env.DB.prepare("SELECT id, err FROM plans WHERE geo IS NULL AND err IS NOT NULL LIMIT 5").all();
  return { total: t.n || 0, geo: t.g || 0, listAt: last ? +last.v : null, key: !!env.MOLIT_KEY, kakao: !!env.KAKAO_REST_KEY, errs: results };
}
