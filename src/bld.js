// 건축물대장(국토교통부 건축HUB) — K-apt에 없는 소규모 단지가 아파트인지, 오피스텔·도시형생활주택인지 확인해요
// 주소 → 카카오 주소 검색(법정동 코드·번지) → 건축물대장 표제부(동별 주용도·기타용도·세대수·호수)
const HUB = "https://apis.data.go.kr/1613000/BldRgstHubService/getBrTitleInfo";

let ADDR = null;
async function addrOf(env, id) {
  if (!ADDR) {
    ADDR = {};
    try {
      const tm = await (await env.ASSETS.fetch(new Request("https://assets.local/data/tmap.json"))).json();
      for (const [key, k] of Object.entries(tm.j || {})) if (!ADDR[k]) { const [gu, dong, jb] = key.split("|"); ADDR[k] = { j: `서울특별시 ${gu} ${dong} ${jb}` }; }
      const road = await (await env.ASSETS.fetch(new Request("https://assets.local/data/addr.json"))).json();
      for (const [k, a] of Object.entries(road || {})) (ADDR[k] = ADDR[k] || {}).r = a;
    } catch { /* 주소 파일이 없으면 건너뛰어요 */ }
  }
  return ADDR[id] || null;
}

const arr = (x) => (Array.isArray(x) ? x : x ? [x] : []);

async function one(env, id) {
  const A = await addrOf(env, id);
  if (!A) return { id, err: "주소 없음" };
  let doc = null;
  for (const q of [A.j, A.r].filter(Boolean)) {
    const r = await fetch(`https://dapi.kakao.com/v2/local/search/address.json?query=${encodeURIComponent(q)}&size=1`, { headers: { authorization: `KakaoAK ${env.KAKAO_REST_KEY}` } });
    if (!r.ok) continue;
    const j = await r.json(), d = j.documents && j.documents[0];
    if (d && d.address && d.address.b_code) { doc = d.address; break; }
  }
  if (!doc) return { id, err: "주소 변환 실패" };
  const b = doc.b_code, q = `?serviceKey=${encodeURIComponent(env.MOLIT_KEY)}&sigunguCd=${b.slice(0, 5)}&bjdongCd=${b.slice(5, 10)}&platGbCd=${doc.mountain_yn === "Y" ? 1 : 0}&bun=${String(doc.main_address_no || "0").padStart(4, "0")}&ji=${String(doc.sub_address_no || "0").padStart(4, "0")}&numOfRows=100&pageNo=1&_type=json`;
  const r = await fetch(HUB + q, { signal: AbortSignal.timeout(15000) });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch {
    // 가끔 JSON 대신 XML(오류·자료 없음)로 와요: 코드만 읽어서 처리해요
    const tg = (k) => { const m = t.match(new RegExp(`<${k}>([^<]*)</${k}>`)); return m ? m[1].trim() : ""; };
    const code = tg("resultCode") || tg("returnReasonCode"), msg = tg("resultMsg") || tg("returnAuthMsg") || tg("errMsg");
    if (/^0+$/.test(code) && !/<item>/.test(t)) return { id, kind: "none", apt: 0, off: 0, purps: "", addr: doc.address_name };
    return { id, err: `건축물대장 ${r.status} ${code} ${msg || t.replace(/\s+/g, " ").slice(0, 60)}` };
  }
  const hd = j.response && j.response.header;
  if (hd && hd.resultCode && !/^0+$/.test(hd.resultCode)) return { id, err: "건축물대장 " + hd.resultCode + " " + (hd.resultMsg || "") };
  const items = arr(j.response && j.response.body && j.response.body.items && j.response.body.items.item);
  if (!items.length) return { id, kind: "none", apt: 0, off: 0, purps: "", addr: doc.address_name };
  let apt = 0, off = 0, dosi = 0;
  const P = new Set();
  for (const it of items) {
    const main = String(it.mainPurpsCdNm || ""), etc = String(it.etcPurps || ""), all = main + " " + etc;
    P.add((main + (etc ? "(" + etc + ")" : "")).slice(0, 40));
    const hh = +it.hhldCnt || 0, ho = +it.hoCnt || 0;
    if (/도시형/.test(all)) dosi += hh || ho;
    else if (/오피스텔/.test(all)) off += ho || hh;
    else if (/아파트/.test(all)) apt += hh || ho;
  }
  const kind = apt > 0 && apt >= (off + dosi) ? "apt" : dosi > off ? "dosi" : off > 0 ? "offi" : "etc";
  return { id, kind, apt, off: off + dosi, purps: [...P].slice(0, 4).join(", "), addr: doc.address_name };
}

export async function bldRun(env, ids) {
  if (!env.KAKAO_REST_KEY || !env.MOLIT_KEY) return { error: "키 없음" };
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS bld (id TEXT PRIMARY KEY, kind TEXT, apt INTEGER, off INTEGER, purps TEXT, at INTEGER)").run();
  const out = [], st = [];
  for (const id of ids.slice(0, 8)) {
    let r; try { r = await one(env, id); } catch (e) { r = { id, err: String(e.message || e).slice(0, 80) }; }
    out.push(r);
    if (!r.err) st.push(env.DB.prepare("INSERT OR REPLACE INTO bld (id, kind, apt, off, purps, at) VALUES (?, ?, ?, ?, ?, ?)").bind(id, r.kind, r.apt, r.off, r.purps, Date.now()));
  }
  if (st.length) await env.DB.batch(st);
  return { done: out.filter((r) => !r.err).map((r) => r.id), errs: out.filter((r) => r.err).map((r) => r.id + ": " + r.err), sample: out[0] };
}

export async function bldJson(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS bld (id TEXT PRIMARY KEY, kind TEXT, apt INTEGER, off INTEGER, purps TEXT, at INTEGER)").run();
  const { results } = await env.DB.prepare("SELECT id, kind, apt, off, purps FROM bld").all();
  const o = {};
  for (const r of results) o[r.id] = [r.kind, r.apt, r.off, r.purps];
  return JSON.stringify(o);
}
