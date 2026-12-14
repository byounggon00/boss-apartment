// 분양·청약 — 한국부동산원 청약홈 (공공데이터포털)
//  · 분양정보 조회 서비스 (15098547): 공고 목록·일정·주택형별 분양가
//  · 청약접수 경쟁률 및 특별공급 신청현황 조회 서비스 (15098905): 경쟁률·당첨 가점
// 키는 실거래·K-apt 와 같은 공공데이터포털 키(MOLIT_KEY). 두 서비스 모두 활용신청만 하면 같은 키로 불러요.
// 서울 공고만 하루 두 번 받아 D1 presale 테이블에 원본째 저장하고, 앱에는 /api/presale 로 필요한 것만 내려줘요.

import { areasOn } from "./region.js";
const OD = "https://api.odcloud.kr/api";
const DETAIL = `${OD}/ApplyhomeInfoDetailSvc/v1/getAPTLttotPblancDetail`;
const MODEL = `${OD}/ApplyhomeInfoDetailSvc/v1/getAPTLttotPblancMdl`;
// 무순위·잔여세대·계약취소 재공급 (같은 분양정보 서비스 · 공급지역 필드가 없어 주소로 걸러요)
const REM = `${OD}/ApplyhomeInfoDetailSvc/v1/getRemndrLttotPblancDetail`;
const REMM = `${OD}/ApplyhomeInfoDetailSvc/v1/getRemndrLttotPblancMdl`;
const CMPET = `${OD}/ApplyhomeInfoCmpetRtSvc/v1/getAPTLttotPblancCmpet`;
const SCORE = `${OD}/ApplyhomeInfoCmpetRtSvc/v1/getAptLttotPblancScore`;
const DAY = 864e5;
let ready = false;

async function ensure(env) {
  if (ready) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS presale (id TEXT PRIMARY KEY, d TEXT, m TEXT, c TEXT, s TEXT, geo TEXT, at INTEGER, mAt INTEGER, cAt INTEGER, gAt INTEGER, err TEXT)").run();
  ready = true;
}

class Budget { constructor(n) { this.n = n; } take() { if (this.n <= 0) { const e = new Error("BUDGET"); e.budget = true; throw e; } this.n--; } }

// 필드 이름을 대문자로 맞춰요 (서비스마다 대소문자가 섞여 있어요)
const up = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k.toUpperCase(), v]));
const pk = (o, ...ks) => { for (const k of ks) if (o[k] != null && o[k] !== "") return o[k]; return null; };
// 이름에 조각이 모두 들어간 첫 필드 (예: 1순위 해당지역 접수일)
const pkLike = (o, ...parts) => { const k = Object.keys(o).find((x) => parts.every((p) => x.includes(p))); return k ? o[k] : null; };
const ymd = (v) => { const t = String(v || "").replace(/[^0-9]/g, ""); return t.length >= 8 ? `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}` : null; };
const num = (v) => { const x = parseFloat(String(v ?? "").replace(/,/g, "")); return Number.isFinite(x) ? x : null; };

async function od(env, base, cond, bud, perPage = 100) {
  if (bud) bud.take();
  const q = new URLSearchParams({ page: "1", perPage: String(perPage), serviceKey: env.MOLIT_KEY || "" });
  for (const [k, v] of Object.entries(cond)) q.set(`cond[${k}]`, v);
  let r, x;
  try {
    r = await fetch(`${base}?${q}`, { signal: AbortSignal.timeout(15000), headers: { accept: "application/json" } });
    x = await r.text();
  } catch (e) {
    if (/subrequests/i.test(e.message)) { const z = new Error("BUDGET"); z.budget = true; throw z; }
    throw new Error("연결 실패 " + (e.name === "TimeoutError" ? "시간 초과" : e.message));
  }
  let j = null;
  try { j = JSON.parse(x); } catch { /* 오류는 XML·HTML 로 오기도 해요 */ }
  if (!r.ok || !j || !Array.isArray(j.data)) {
    const msg = (j && (j.msg || j.message)) || x.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 140);
    throw new Error(`${r.status} ${msg}`);
  }
  return j.data.map(up);
}

// 공고 주소는 "○○동 181, 202번지 일원"처럼 와서 그대로는 못 찾을 때가 많아요 → 첫 지번만 남겨 다시, 그래도 없으면 단지 이름으로
const addrClean = (s) => String(s || "").replace(/\(.*?\)/g, " ").replace(/\s*(일원|일대|외\s*\d+\s*필지|번지)\s*/g, " ").replace(/(\d+(?:-\d+)?)\s*[,·].*$/, "$1").replace(/\s+/g, " ").trim();
async function kk(env, path, q, bud) {
  if (bud) bud.take();
  const r = await fetch(`https://dapi.kakao.com/v2/local/search/${path}.json?query=${encodeURIComponent(q)}`, { headers: { authorization: `KakaoAK ${env.KAKAO_REST_KEY}` } });
  if (!r.ok) throw new Error("카카오 주소 " + r.status);
  const d = await r.json(); return (d.documents || [])[0] || null;
}
async function geocode(env, addr, bud, name) {
  if (!env.KAKAO_REST_KEY || !addr) return null;
  const tries = [...new Set([addr, addrClean(addr)])];
  for (const q of tries) {
    const doc = await kk(env, "address", q, bud);
    if (doc) { const a = doc.address || {}, ra = doc.road_address || {}; return { x: +doc.x, y: +doc.y, gu: a.region_2depth_name || ra.region_2depth_name || "", dong: a.region_3depth_name || ra.region_3depth_name || "" }; }
  }
  const m = String(addr).match(/(\S+구)\s/);
  if (name && m) {
    const doc = await kk(env, "keyword", `${m[1]} ${String(name).replace(/\(.*?\)/g, "").trim()}`, bud);
    if (doc && String(doc.address_name || "").includes(m[1])) { const p = String(doc.address_name).split(" "); return { x: +doc.x, y: +doc.y, gu: p[1] || "", dong: p[2] || "", kw: 1 }; }
  }
  return { none: 1 };
}
// 주소 찾기 규칙을 고친 날: 이 전에 못 찾은 공고는 다시 시도해요
const GEOV = Date.parse("2026-12-14T00:00:00Z");

// 공고 목록: 서울, 최근 240일 안에 공고된 것 (지난 공고는 경쟁률·가점 참고용)
export async function runPresale(env, budget = 38) {
  if (!env.MOLIT_KEY) return { error: "MOLIT_KEY 없음" };
  try {
    await ensure(env);
    const bud = new Budget(budget), now = Date.now(), since = new Date(now - 240 * DAY).toISOString().slice(0, 10);
    // 켜진 지역(서울·인천·경기)의 공고를 모두 받아요
    const list = [];
    for (const area of areasOn(env)) list.push(...await od(env, DETAIL, { "SUBSCRPT_AREA_CODE_NM::EQ": area, "RCRIT_PBLANC_DE::GTE": since }, bud, 300));
    // 무순위·잔여세대: 실패해도 일반 분양은 계속 받아요
    let remErr = null;
    try {
      const AR = areasOn(env);
      let rl;
      try { rl = await od(env, REM, { "RCRIT_PBLANC_DE::GTE": since }, bud, 1000); }
      catch (e) { if (e.budget) throw e; rl = (await od(env, REM, {}, bud, 1000)).filter((d) => String(pk(d, "RCRIT_PBLANC_DE") || "") >= since); }
      for (const d of rl) if (AR.some((a) => String(pk(d, "HSSPLY_ADRES") || "").trim().startsWith(a))) list.push({ ...d, __K: "R" });
    } catch (e) { if (e.budget) throw e; remErr = String(e.message || e).slice(0, 120); }
    const { results } = await env.DB.prepare("SELECT id, m, c, s, geo, mAt, cAt, gAt FROM presale").all();
    const st = Object.fromEntries(results.map((r) => [r.id, r]));
    let added = 0;
    for (const d of list) {
      const id = String(pk(d, "HOUSE_MANAGE_NO") || "") + "-" + String(pk(d, "PBLANC_NO") || "");
      if (id === "-") continue;
      if (!st[id]) added++;
      await env.DB.prepare("INSERT INTO presale (id, d, at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET d = excluded.d, at = excluded.at").bind(id, JSON.stringify(d), now).run();
      st[id] = st[id] || { id };
      st[id].d = d;
    }
    // 하나씩 채우기: 주택형 → 좌표 → 경쟁률·가점 (발표 뒤)
    const out = [];
    const today = new Date(now + 9 * 36e5).toISOString().slice(0, 10);
    for (const s of Object.values(st)) {
      if (!s.d || bud.n < 2) continue;
      const d = s.d, hm = String(pk(d, "HOUSE_MANAGE_NO")), pb = String(pk(d, "PBLANC_NO"));
      try {
        if (!s.m || now - (s.mAt || 0) > 7 * DAY) {
          const m = await od(env, d.__K === "R" ? REMM : MODEL, { "HOUSE_MANAGE_NO::EQ": hm, "PBLANC_NO::EQ": pb }, bud);
          await env.DB.prepare("UPDATE presale SET m = ?, mAt = ?, err = NULL WHERE id = ?").bind(JSON.stringify(m), now, s.id).run();
          out.push(s.id + " 주택형");
        }
        if (!s.geo && !(s.gAt && s.gAt > GEOV && now - s.gAt < 7 * DAY)) {
          const g = await geocode(env, pk(d, "HSSPLY_ADRES"), bud, pk(d, "HOUSE_NM"));
          await env.DB.prepare("UPDATE presale SET geo = ?, gAt = ? WHERE id = ?").bind(g && !g.none ? JSON.stringify(g) : null, now, s.id).run();
          out.push(s.id + " 좌표");
        }
        const an = ymd(pk(d, "PRZWNER_PRESNATN_DE")), r1 = ymd(pkLike(d, "RNK1", "CRSPAREA", "RCPT") || pk(d, "RCEPT_BGNDE"));
        // 접수가 시작되면 경쟁률, 발표가 나면 가점 — 접수 후 30일까지는 하루 한 번 새로 받아요
        const fresh = d.__K !== "R" && r1 && today >= r1 && (!s.cAt || (now - s.cAt > 0.5 * DAY && (Date.parse(today) - Date.parse(r1)) < 30 * DAY));
        if (fresh || (d.__K !== "R" && r1 && today >= r1 && !s.c)) {
          const c = await od(env, CMPET, { "HOUSE_MANAGE_NO::EQ": hm, "PBLANC_NO::EQ": pb }, bud, 300);
          let sc = null;
          if (an && today >= an) { try { sc = await od(env, SCORE, { "HOUSE_MANAGE_NO::EQ": hm, "PBLANC_NO::EQ": pb }, bud, 300); } catch (e) { if (e.budget) throw e; } }
          await env.DB.prepare("UPDATE presale SET c = ?, s = COALESCE(?, s), cAt = ? WHERE id = ?").bind(JSON.stringify(c), sc ? JSON.stringify(sc) : null, now, s.id).run();
          out.push(s.id + " 경쟁률");
        }
      } catch (e) {
        if (e.budget) break;
        await env.DB.prepare("UPDATE presale SET err = ? WHERE id = ?").bind(String(e.message || e).slice(0, 200), s.id).run();
        if (/SERVICE_KEY|등록되지 않은|인증|권한|LIMITED|^401|^403/i.test(e.message)) return { error: e.message, list: list.length, added, done: out };
      }
    }
    return { list: list.length, rem: list.filter((d) => d.__K === "R").length, remErr, added, done: out, left: bud.n };
  } catch (e) {
    return { error: String(e.message || e).slice(0, 200) };
  }
}

// 앱용: 공고 하나 = { id, n 이름, a 주소, gu, dong, x, y, u 세대수, mv 입주 연월, sec 구분, url, t:{일정}, ty:[[주택형, 전용㎡, 최고 분양가(만원), 세대수]], cr:[[주택형, 1순위 해당지역 경쟁률]], gs:[[주택형, 최저, 평균, 최고 가점]] }
export async function presaleJson(env) {
  await ensure(env);
  const { results } = await env.DB.prepare("SELECT id, d, m, c, s, geo FROM presale WHERE d IS NOT NULL").all();
  const out = [];
  for (const r of results) {
    try {
      const d = JSON.parse(r.d), m = r.m ? JSON.parse(r.m) : [], c = r.c ? JSON.parse(r.c) : [], s = r.s ? JSON.parse(r.s) : [], g = r.geo ? JSON.parse(r.geo) : {};
      const mv = String(pk(d, "MVN_PREARNGE_YM") || "").replace(/[^0-9]/g, "");
      const ty = m.map((x) => [String(pk(x, "HOUSE_TY") || ""), num(pk(x, "SUPLY_AR")), num(pk(x, "LTTOT_TOP_AMOUNT")), num(pk(x, "SUPLY_HSHLDCO")) || 0]).filter((x) => x[0]);
      // 특별공급 세대수(주택형별): [주택형, 특공 합계, 신혼부부, 신생아, 생애최초, 다자녀, 노부모] · 필드 이름이 바뀔 수 있어 이름 조각으로 찾아요
      const spn = (x, ...parts) => num(pkLike(x, ...parts)) || 0;
      const sp = m.map((x) => [String(pk(x, "HOUSE_TY") || ""), num(pk(x, "SPSPLY_HSHLDCO")) || 0, spn(x, "NWWDS"), spn(x, "NWBB"), spn(x, "LFE_FRST"), spn(x, "MNYCH"), spn(x, "OLD_PARNTS")]).filter((x) => x[0] && x[1] > 0);
      // 경쟁률: 1순위 해당지역(거주 구분이 '해당지역') 줄만
      const cr = {};
      for (const x of c) {
        const rk = String(pk(x, "SUBSCRPT_RANK_CODE") || ""), re = String(pk(x, "RESIDE_SECD", "RESIDE_SENM") || "");
        if (rk && rk !== "1") continue;
        if (re && !/01|해당/.test(re)) continue;
        const t = String(pk(x, "HOUSE_TY") || ""), v = num(String(pk(x, "CMPET_RATE") || "").replace(/[^0-9.]/g, ""));
        if (t && v != null && (cr[t] == null || v > cr[t])) cr[t] = v;
      }
      const gs = s.map((x) => [String(pk(x, "HOUSE_TY") || ""), num(pk(x, "LWET_SCORE")), num(pk(x, "AVRG_SCORE")), num(pk(x, "TOP_SCORE"))]).filter((x) => x[0] && x[1] != null);
      out.push({
        id: r.id, n: pk(d, "HOUSE_NM") || "", a: pk(d, "HSSPLY_ADRES") || "", gu: g.gu || (String(pk(d, "HSSPLY_ADRES") || "").match(/(\S+구)\s/) || [])[1] || "", dong: g.dong || (String(pk(d, "HSSPLY_ADRES") || "").match(/구\s+(\S+동)\d*가?\s/) || [])[1] || "", x: g.x || null, y: g.y || null,
        u: num(pk(d, "TOT_SUPLY_HSHLDCO")), mv: mv.length >= 6 ? mv.slice(0, 6) : "", sec: pk(d, "HOUSE_DTL_SECD_NM", "HOUSE_SECD_NM") || "", url: pk(d, "PBLANC_URL", "HMPG_ADRES") || "",
        t: { pb: ymd(pk(d, "RCRIT_PBLANC_DE")), sp: ymd(pk(d, "SPSPLY_RCEPT_BGNDE")), r1: ymd(pkLike(d, "RNK1", "CRSPAREA", "RCPT") || pk(d, "RCEPT_BGNDE", "GNRL_RCEPT_BGNDE", "SUBSCRPT_RCEPT_BGNDE")), an: ymd(pk(d, "PRZWNER_PRESNATN_DE")), cs: ymd(pk(d, "CNTRCT_CNCLS_BGNDE")), ce: ymd(pk(d, "CNTRCT_CNCLS_ENDDE")) },
        ty, sp, cr: Object.entries(cr), gs, k: d.__K === "R" ? "r" : "",
      });
    } catch { /* 깨진 행은 건너뛰어요 */ }
  }
  out.sort((a, b) => String(b.t.pb).localeCompare(String(a.t.pb)));
  return out;
}

export async function presaleStatus(env) {
  await ensure(env);
  const { results } = await env.DB.prepare("SELECT id, d, m, c, s, geo, at, err FROM presale").all();
  return {
    key: !!env.MOLIT_KEY, kakao: !!env.KAKAO_REST_KEY, total: results.length,
    types: results.filter((r) => r.m).length, geo: results.filter((r) => r.geo).length, cmp: results.filter((r) => r.c).length, score: results.filter((r) => r.s).length,
    last: results.reduce((m, r) => Math.max(m, r.at || 0), 0),
    errors: results.filter((r) => r.err).slice(0, 8).map((r) => ({ id: r.id, name: (() => { try { return JSON.parse(r.d).HOUSE_NM; } catch { return ""; } })(), err: r.err })),
  };
}

// 진단: 네 서비스를 하나씩 물어보고 원문 앞부분을 보여줘요
export async function presalePing(env) {
  const out = [];
  let first = null;
  for (const [nm, base, cond] of [["분양 목록", DETAIL, { "SUBSCRPT_AREA_CODE_NM::EQ": "서울" }], ["무순위 목록", REM, {}]]) {
    const t = Date.now();
    try { const r = await od(env, base, cond, null, 3); if (!first && base === DETAIL) first = r[0]; out.push({ op: nm, ms: Date.now() - t, n: r.length, head: JSON.stringify(r[0] || {}).slice(0, 600) }); }
    catch (e) { out.push({ op: nm, ms: Date.now() - t, error: String(e.message || e) }); }
  }
  if (first) {
    const cond = { "HOUSE_MANAGE_NO::EQ": String(first.HOUSE_MANAGE_NO), "PBLANC_NO::EQ": String(first.PBLANC_NO) };
    for (const [nm, base] of [["주택형", MODEL], ["경쟁률", CMPET], ["당첨 가점", SCORE]]) {
      const t = Date.now();
      try { const r = await od(env, base, cond, null, 5); out.push({ op: nm, ms: Date.now() - t, n: r.length, head: JSON.stringify(r[0] || {}).slice(0, 500) }); }
      catch (e) { out.push({ op: nm, ms: Date.now() - t, error: String(e.message || e) }); }
    }
  }
  return out;
}
