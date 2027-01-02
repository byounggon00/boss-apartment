// 공공 CCTV — 행정안전부 「CCTV정보 조회서비스」(공공데이터포털 15155042, apis.data.go.kr/1741000/cctv_info_v2)
// 지자체가 등록한 실외 공공 CCTV의 위치·설치목적·카메라 대수. 서울 것만 받아 D1에 저장해요.
// 학교 가는 길(카카오 도보 길) 가까이 있는 CCTV를 세어 "등하굣길이 안심돼요" 문장 밑에 근거로 보여 줘요. 점수에는 안 들어가요.
// 키는 MOLIT_KEY(공공데이터포털 인증키)를 같이 써요 · 포털에서 이 API 활용 신청을 해야 응답이 와요.
// 크론마다 몇 쪽씩 받아서, 다 받으면 일주일 동안 쉬었다가 처음부터 새로 받아요.

const WEEK = 7 * 864e5, ROWS = 100, PER_RUN = 8;
const PATHS = ["/info", "/getCctvInfo", ""];
let ready = false;

async function ensure(env) {
  if (ready) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS cctv (k TEXT PRIMARY KEY, lat REAL, lng REAL, n INTEGER, pu TEXT, at INTEGER)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS cctv_ll ON cctv (lat, lng)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS cctv_meta (k TEXT PRIMARY KEY, v TEXT)").run();
  ready = true;
}
const meta = async (env, k) => { const r = await env.DB.prepare("SELECT v FROM cctv_meta WHERE k = ?").bind(k).first(); return r ? r.v : null; };
const setMeta = (env, k, v) => env.DB.prepare("INSERT INTO cctv_meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(k, String(v)).run();
const num = (v) => { const x = parseFloat(String(v ?? "").replace(/,/g, "")); return Number.isFinite(x) ? x : null; };
const inSeoul = (la, lo) => la > 37.41 && la < 37.72 && lo > 126.76 && lo < 127.19;

// 응답 칸 이름이 문서에 없어서, 이름 모양으로 찾아요 (위도·경도·카메라 대수·설치목적·관리번호)
function pick(x) {
  const K = Object.keys(x), f = (re) => { const k = K.find((k) => re.test(k)); return k ? x[k] : null; };
  const la = num(f(/(^|_)(WGS84_)?LAT|위도/i)), lo = num(f(/(^|_)(WGS84_)?(LOT|LON|LNG)|경도/i));
  if (la == null || lo == null || !inSeoul(la, lo)) return null;
  const n = Math.max(1, Math.round(num(f(/CAM.*CNT|CNT|대수/i)) || 1)), pu = String(f(/PRPS|PURPOSE|목적/i) || "").slice(0, 20);
  const id = String(f(/MNG_?NO|MNGNO|관리번호/i) || "").slice(0, 60) || `${la.toFixed(6)},${lo.toFixed(6)}`;
  return { k: id, la, lo, n, pu };
}
function items(j) {
  const b = (j && (j.response ? j.response.body : j.body)) || {}, it = b.items && (b.items.item || b.items);
  return { rows: Array.isArray(it) ? it : it && typeof it === "object" ? [it] : [], total: +b.totalCount || 0, code: j && j.response && j.response.header && j.response.header.resultCode };
}
async function page(env, path, p) {
  const q = new URLSearchParams({ serviceKey: String(env.MOLIT_KEY || "").trim(), pageNo: String(p), numOfRows: String(ROWS), returnType: "json", "cond[LCTN_ROAD_NM_ADDR::LIKE]": "서울특별시" });
  const r = await fetch(`https://apis.data.go.kr/1741000/cctv_info_v2${path}?${q}`, { signal: AbortSignal.timeout(20000) });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* XML·오류 글 */ }
  if (!j) throw new Error(`http ${r.status} ${t.slice(0, 80)}`);
  return items(j);
}

export async function runCctv(env) {
  if (!env.MOLIT_KEY) return { skip: "no key" };
  await ensure(env);
  const done = +(await meta(env, "done") || 0);
  if (done && Date.now() - done < WEEK) return { idle: 1 };
  let p = +(await meta(env, "page") || 1), path = await meta(env, "path");
  try {
    if (path == null) { // 처음 한 번: 맞는 주소를 찾아요
      for (const c of PATHS) { try { const r = await page(env, c, 1); if (r.rows.length) { path = c; break; } } catch { /* 다음 */ } }
      if (path == null) { await setMeta(env, "err", "응답 없음 · 공공데이터포털에서 CCTV정보 조회서비스 활용 신청이 필요할 수 있어요"); return { err: 1 }; }
      await setMeta(env, "path", path);
    }
    let got = 0;
    for (let i = 0; i < PER_RUN; i++) {
      const { rows, total } = await page(env, path, p);
      if (total) await setMeta(env, "total", total);
      const P = rows.map(pick).filter(Boolean), now = Date.now();
      if (P.length) await env.DB.batch(P.map((x) => env.DB.prepare("INSERT OR REPLACE INTO cctv (k, lat, lng, n, pu, at) VALUES (?, ?, ?, ?, ?, ?)").bind(x.k, x.la, x.lo, x.n, x.pu, now)));
      got += P.length;
      if (rows.length < ROWS) { // 끝
        await setMeta(env, "page", 1); await setMeta(env, "done", now); await setMeta(env, "err", "");
        // 한 바퀴 동안 안 보인 것(철거 등)은 지워요
        await env.DB.prepare("DELETE FROM cctv WHERE at < ?").bind(now - WEEK).run();
        return { done: 1, got };
      }
      p++; await setMeta(env, "page", p);
    }
    return { page: p, got };
  } catch (e) { await setMeta(env, "err", String(e.message || e).slice(0, 160)); return { err: 1 }; }
}

export async function cctvStatus(env) {
  await ensure(env);
  const c = await env.DB.prepare("SELECT COUNT(*) AS n, SUM(n) AS cam FROM cctv").first();
  return { rows: (c && c.n) || 0, cam: (c && c.cam) || 0, page: +(await meta(env, "page") || 1), total: +(await meta(env, "total") || 0), done: +(await meta(env, "done") || 0), err: (await meta(env, "err")) || "" };
}

// 길(점 목록) 가까이(기본 30m) 있는 CCTV 카메라 대수 · 어린이보호 목적은 따로
export async function cctvNear(env, pts, r = 30) {
  await ensure(env);
  if (!pts || pts.length < 2) return null;
  const la = pts.map((p) => p[0]), lo = pts.map((p) => p[1]), pad = r / 88000;
  const { results } = await env.DB.prepare("SELECT k, lat, lng, n, pu FROM cctv WHERE lat BETWEEN ? AND ? AND lng BETWEEN ? AND ? LIMIT 3000")
    .bind(Math.min(...la) - pad, Math.max(...la) + pad, Math.min(...lo) - pad * 1.26, Math.max(...lo) + pad * 1.26).all();
  const X = 88200, Y = 111000, seg = (p, a, b) => { // 점 p에서 선분 ab까지 거리(m)
    const ax = a[1] * X, ay = a[0] * Y, bx = b[1] * X, by = b[0] * Y, px = p[1] * X, py = p[0] * Y, dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0; return Math.hypot(px - ax - t * dx, py - ay - t * dy);
  };
  let n = 0, kid = 0;
  for (const c of results || []) {
    const p = [c.lat, c.lng]; let near = false;
    for (let i = 1; i < pts.length && !near; i++) if (seg(p, pts[i - 1], pts[i]) <= r) near = true;
    if (near) { n += c.n || 1; if (/어린이|스쿨|학교/.test(c.pu || "")) kid += c.n || 1; }
  }
  return { n, kid };
}
