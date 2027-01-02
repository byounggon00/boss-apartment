// 대장 아파트 API — Cloudflare Pages Functions + D1
// 경로: /api/me, /api/ratings (GET·PUT), /api/logout, /api/poll(s), /api/auth/:provider, /api/auth/:provider/callback

import { runSync, syncStatus, trJson, molitPing, tmapSet, rentJson, rentOne, silvJson, molitPing2 } from "./sync.js";
import { runKapt, kaptJson, kaptStatus, kaptPing, kaptPick, kaptKeys } from "./kapt.js";
import { runPresale, presaleJson, presaleStatus, presalePing } from "./presale.js";
import { runPlans, plansJson, plansStatus } from "./plans.js";
import { runRebuild, rebuildJson, rebuildStatus } from "./rebuild.js";
import { cctvNear, cctvStatus } from "./cctv.js";
import { homeNotify, weeklyDigest } from "./homenote.js";
import { cached, bust } from "./blob.js";
import { bldRun, bldJson } from "./bld.js";
import { pushRoute, sendTo } from "./push.js";
import { seoSave, guTerms } from "./seo.js";
import { nqEnsure, nqGen, nqDay } from "./nq.js";

// 다른 회원에게 내려줄 때 빼는 것: '공유 안 함' 임장 기록, 단지 비교 메모(나만 보기), 포인트 사용 내역
function pubDoc(d) {
  if (!d || typeof d !== "object") return {};
  const o = { ...d };
  delete o.cmemo; delete o.adb;
  // 누가 무엇을 신고했는지는 내려주지 않아요 (건수만 따로 모아서 내려줘요)
  delete o.rpt;
  // 전문가 리포트: 본문은 빼고 앞부분만 (읽은 사람·작성자는 /api/rep 로 본문을 받아요)
  if (o.rep && typeof o.rep === "object") {
    const r = {};
    for (const [k, x] of Object.entries(o.rep)) if (x && typeof x === "object" && typeof x.t === "string") { const { t, ...rest } = x; r[k] = { ...rest, pv: t.slice(0, 90), n: t.length }; }
    o.rep = r;
  }
  if (o.vnote && typeof o.vnote === "object") {
    const v = {};
    for (const [k, x] of Object.entries(o.vnote)) if (x && typeof x === "object" && x.sh !== false) v[k] = x;
    o.vnote = v;
  }
  return o;
}
// 다른 사람 문서는 두 장으로 나눠 내려줘요.
// · 이름이 붙는 문서: 닉네임과, 원래 이름을 걸고 쓰는 글(이야기·질문·답·임장 기록·리포트 등)만
// · 이름 없는 문서: 투표·관심·우리 집 평가처럼 집계에만 쓰는 것. 아이디를 바꿔(되돌릴 수 없게) 누구 것인지 이어지지 않게
// 관심 단지 알림·폴더·포인트 사용 같은 개인 설정은 아예 내려주지 않아요.
const NAMED = ["nick", "av", "story", "stc", "dmc", "qs", "qa", "vnote", "rep", "brag", "fb", "dmade", "dtip", "stip", "at"];
const ANON = ["home", "dhome", "visits", "pv", "pvp", "duel", "rq", "fbv", "ulr", "repu", "ul", "uln", "asg", "at"];
async function anonId(env, uid) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("anon|" + (env.ANON_SALT || env.ADMIN_KEY || "daejang")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(uid)));
  return "x" + [...sig.slice(0, 6)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function splitDoc(d) {
  const p = pubDoc(d), n = {}, a = {};
  for (const k of NAMED) if (p[k] !== undefined) n[k] = p[k];
  for (const k of ANON) if (p[k] !== undefined) a[k] = p[k];
  // 관심 단지: 공개해 둔 사람만 이름 쪽, 나머지는 이름 없이 숫자에만
  if (p.likes && typeof p.likes === "object") { if (p.lpub) { n.likes = p.likes; n.lpub = true; if (p.lpm) n.lpm = true; } else a.likes = p.likes; }
  // 폴더는 공개한 것만
  if (p.cols && p.cols.f && Array.isArray(p.cols.o)) { const f = {}; for (const k of p.cols.o) if (p.cols.f[k] && p.cols.f[k].pub) f[k] = p.cols.f[k]; if (Object.keys(f).length) n.cols = { o: Object.keys(f), f }; }
  // 맞대결 한마디에 '주민' 표시: 자기 단지에 대해 쓴 한마디가 있을 때만 그 단지 하나만 알려요
  if (p.home && p.home.cid && n.dmc && JSON.stringify(n.dmc).includes(p.home.cid)) n.hres = p.home.cid;
  return { n, a: Object.keys(a).some((k) => k !== "at") ? a : null };
}
import { schoolProbe, schoolRun, schoolJson, privJson } from "./school.js";
import { runAca, acaStatus, acaJson } from "./aca.js";

// ---------- 운영: 방문 집계·운영 현황·운영자 알림 ----------
const kday = (t = Date.now()) => new Date(t + 9 * 36e5).toISOString().slice(0, 10);
const kstart = (d) => Date.parse(d + "T00:00:00+09:00");
// 운영자(admins 표)에게 알림. key 를 주면 같은 알림은 한 번만
export async function adminPush(env, msg, key) {
  try {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_log (k TEXT PRIMARY KEY, at INTEGER)").run();
    if (key) { const r = await env.DB.prepare("INSERT OR IGNORE INTO push_log (k, at) VALUES (?, ?)").bind("ops|" + key, Date.now()).run(); if (!r.meta || !r.meta.changes) return 0; }
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS admins (uid TEXT PRIMARY KEY, at INTEGER)").run();
    const { results } = await env.DB.prepare("SELECT uid FROM admins").all();
    let n = 0; for (const a of results || []) n += await sendTo(env, a.uid, msg, "https://" + (env.CANON || "daejang.app")).catch(() => 0);
    return n;
  } catch { return 0; }
}
// 운영 현황 숫자 (운영자 화면·저녁 요약 알림에 같이 써요)
// 작은 사진(미리보기): 목록·사진첩 칸에는 640px짜리를 보내요 · 없으면 원본으로 대신해요
export const fnv = (t) => { let h = 0x811c9dc5; for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(16).padStart(8, "0"); };
async function thumbGet(env, k) { try { await env.DB.prepare("CREATE TABLE IF NOT EXISTS thumb (k TEXT PRIMARY KEY, img BLOB, at INTEGER)").run(); const r = await env.DB.prepare("SELECT img FROM thumb WHERE k = ?").bind(k).first(); return r && r.img ? new Uint8Array(r.img) : null; } catch { return null; } }
const jpg = (b, cc) => new Response(b, { headers: { "content-type": "image/jpeg", "cache-control": cc } });
export async function opsStats(env) {
  const now = Date.now(), today = kday(now), t0 = kstart(today), d7 = kday(now - 6 * 864e5), w0 = kstart(d7), y0 = t0 - 864e5;
  const one = async (q, ...b) => { try { const r = await env.DB.prepare(q).bind(...b).first(); return r ? (r.n || 0) : 0; } catch { return 0; } };
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS visits (day TEXT, vid TEXT, at INTEGER, PRIMARY KEY (day, vid))").run();
  // 운영자 기기는 방문·참여 숫자에서 빼요 (운영자 모드로 한 번 연 기기가 자동 등록)
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS exvid (vid TEXT PRIMARY KEY, at INTEGER)").run();
  const EX = "vid NOT IN (SELECT vid FROM exvid)", exn = await one("SELECT COUNT(*) AS n FROM exvid");
  const { results: vd } = await env.DB.prepare(`SELECT day, COUNT(*) AS n FROM visits WHERE day >= ? AND ${EX} GROUP BY day ORDER BY day`).bind(d7).all();
  const days = []; for (let i = 6; i >= 0; i--) { const d = kday(now - i * 864e5), r = (vd || []).find((x) => x.day === d); days.push([d.slice(5), r ? r.n : 0]); }
  const vis = { today: days[6][1], yday: days[5][1], week: await one(`SELECT COUNT(DISTINCT vid) AS n FROM visits WHERE day >= ? AND ${EX}`, d7), days };
  const NG = "provider != 'guest'";
  const users = { today: await one(`SELECT COUNT(*) AS n FROM users WHERE ${NG} AND created >= ?`, t0), week: await one(`SELECT COUNT(*) AS n FROM users WHERE ${NG} AND created >= ?`, w0), all: await one(`SELECT COUNT(*) AS n FROM users WHERE ${NG}`), guest: await one("SELECT COUNT(*) AS n FROM users WHERE provider = 'guest'") };
  const votes = { today: (await one("SELECT COUNT(*) AS n FROM dv WHERE at >= ?", t0)) + (await one("SELECT COUNT(*) AS n FROM tap WHERE at >= ?", t0)), week: (await one("SELECT COUNT(*) AS n FROM dv WHERE at >= ?", w0)) + (await one("SELECT COUNT(*) AS n FROM tap WHERE at >= ?", w0)) };
  // 글: 회원 문서에서 작성 시각으로 세요
  const C = { story: [0, 0], cmt: [0, 0], ask: [0, 0], ans: [0, 0], note: [0, 0], rep: [0, 0], memo: [0, 0] }, add = (k, at) => { at = +at || 0; if (at >= w0) { C[k][1]++; if (at >= t0) C[k][0]++; } };
  try {
    const { results } = await env.DB.prepare("SELECT data FROM ratings WHERE updated >= ? LIMIT 5000").bind(w0).all();
    for (const r of results || []) { let d; try { d = JSON.parse(r.data); } catch { continue; } if (!d || typeof d !== "object") continue;
      for (const v of Object.values(d.story || {})) add("story", v && v.at);
      for (const v of Object.values(d.stc || {})) add("cmt", v && v.at);
      for (const v of Object.values(d.qs || {})) add("ask", v && v.at);
      for (const v of Object.values(d.qa || {})) add("ans", v && v.at);
      for (const v of Object.values(d.vnote || {})) add("note", v && (v.at || (v.loc && v.loc.at)));
      for (const v of Object.values(d.rep || {})) add("rep", v && v.at);
      for (const v of Object.values(d.duel || {})) if (v && v.m) add("memo", v.at); }
  } catch {}
  const proWait = await one("SELECT COUNT(*) AS n FROM pro WHERE st = 'wait'");
  // 최근 가입 회원 (어디로 들어왔는지 확인용)
  let ulist = [];
  try {
    const { results } = await env.DB.prepare("SELECT u.uid, u.provider, u.created, r.data FROM users u LEFT JOIN ratings r ON r.uid = u.uid ORDER BY u.created DESC LIMIT 30").all();
    ulist = (results || []).map((r) => { let nick = ""; try { const d = r.data && JSON.parse(r.data); nick = (d && d.nick) || ""; } catch {} return { uid: r.uid, p: r.provider, at: r.created, nick: String(nick).slice(0, 20) }; });
  } catch {}
  // 참여: 대장전(기기 수·판 수) · 공유 · 알림 켠 회원 · 주민 사진 확인 대기
  const qv = async (e, d0) => { try { const r = await env.DB.prepare(`SELECT COUNT(DISTINCT vid) u, COALESCE(SUM(n),0) n FROM qev WHERE e = ? AND day >= ? AND ${EX}`).bind(e, d0).first(); return [r ? r.u || 0 : 0, r ? r.n || 0 : 0]; } catch { return [0, 0]; } };
  const eng = { start: [await qv("qdstart", today), await qv("qdstart", d7)], done: [await qv("d5done", today), await qv("d5done", d7)], share: [await qv("share", today), await qv("share", d7)],
    back: await one(`SELECT COUNT(*) AS n FROM (SELECT vid FROM qev WHERE e = 'd5done' AND day >= ? AND ${EX} GROUP BY vid HAVING COUNT(DISTINCT day) >= 2)`, d7),
    push: await one("SELECT COUNT(DISTINCT uid) AS n FROM push_sub"), pushWk: await one("SELECT COUNT(DISTINCT uid) AS n FROM push_sub WHERE at >= ?", w0),
    qdn: await one('SELECT COUNT(*) AS n FROM qdn WHERE "on" = 1') };
  // 이상형 월드컵: 시작·완주(사람·판) · 여러 판 한 사람 · 이어서 하기 · 공유와 공유로 온 사람 · 취향 비율 · 우승 단지 Top 10 (운영자만)
  const wq = async (e) => [await qv(e, today), await qv(e, d7)];
  const wc = { start: await wq("wcstart"), done: await wq("wcdone"), resume: await wq("wcresume"), share: await wq("wcshare"), inn: await wq("wcin"), indone: await wq("wcindone"), again: await wq("wcagain"), home: await wq("wchome"), homein: await wq("wchomein"), homecmp: await wq("wchomecmp"), lhome: await wq("lhome"), iosg: await wq("iosguide"), hlstart: await wq("hlstart"), hlend: await wq("hlend"), hlshare: await wq("hlshare"), hlin: await wq("hlin"), hlold: await wq("hlold"),
    multi: await one(`SELECT COUNT(*) AS n FROM (SELECT vid FROM qev WHERE e = 'wcdone' AND day >= ? AND ${EX} GROUP BY vid HAVING SUM(n) >= 2)`, d7), tastes: [], wins: [] };
  try { const { results } = await env.DB.prepare(`SELECT substr(e, 4) k, COUNT(DISTINCT vid) u FROM qev WHERE substr(e, 1, 3) = 'wt_' AND day >= ? AND ${EX} GROUP BY e ORDER BY u DESC`).bind(d7).all(); wc.tastes = (results || []).map((r) => [r.k, r.u]); } catch {}
  try { const { results } = await env.DB.prepare(`SELECT id, COUNT(DISTINCT vid) u FROM wcwin WHERE day >= ? AND ${EX} GROUP BY id ORDER BY u DESC LIMIT 10`).bind(d7).all(); wc.wins = (results || []).map((r) => [r.id, r.u]); } catch {}
  const phWait = await one("SELECT COUNT(*) AS n FROM dph WHERE (src IS NULL OR src = '') AND COALESCE(ok, 0) >= 0 AND (rp >= 1 OR (cid IS NOT NULL AND cid != '' AND COALESCE(rep, 0) = 0 AND COALESCE(ok, 0) = 0 AND hid = 0))");
  return { at: now, today, vis, users, votes, posts: C, proWait, ulist, eng, wc, phWait, exn };
}
// 매일 저녁 9시 요약 (하루 한 번)
export async function dailyOps(env) {
  const S = await opsStats(env), P = S.posts, w = P.story[0] + P.cmt[0] + P.ask[0] + P.ans[0] + P.note[0] + P.rep[0] + P.memo[0];
  return adminPush(env, { t: `오늘 대장 아파트 · 방문 ${S.vis.today}명`, b: `새 가입 ${S.users.today} · 새 글 ${w}개(이야기 ${P.story[0]}·댓글 ${P.cmt[0]}·질문 ${P.ask[0]}) · 투표 ${S.votes.today}${S.proWait ? ` · 전문가 신청 대기 ${S.proWait}` : ""}`, u: "/#opsadm" }, "daily|" + S.today);
}

const PROVIDERS = {
  kakao: {
    auth: "https://kauth.kakao.com/oauth/authorize",
    token: "https://kauth.kakao.com/oauth/token",
    profile: "https://kapi.kakao.com/v2/user/me",
    id: (p) => p.id,
    idKey: "KAKAO_CLIENT_ID", secretKey: "KAKAO_CLIENT_SECRET",
    scope: "",
  },
  naver: {
    auth: "https://nid.naver.com/oauth2.0/authorize",
    token: "https://nid.naver.com/oauth2.0/token",
    profile: "https://openapi.naver.com/v1/nid/me",
    id: (p) => p.response && p.response.id,
    idKey: "NAVER_CLIENT_ID", secretKey: "NAVER_CLIENT_SECRET",
    scope: "",
  },
  google: {
    auth: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    profile: "https://openidconnect.googleapis.com/v1/userinfo",
    id: (p) => p.sub,
    idKey: "GOOGLE_CLIENT_ID", secretKey: "GOOGLE_CLIENT_SECRET",
    scope: "openid",
  },
};

const json = (d, status = 200, headers = {}) =>
  new Response(JSON.stringify(d), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });

const rid = (n = 16) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, "0")).join("");

function cookie(req, name) {
  const m = (req.headers.get("cookie") || "").match(new RegExp("(?:^|; )" + name + "=([^;]+)"));
  return m ? decodeURIComponent(m[1]) : null;
}
const setCookie = (name, val, maxAge) =>
  `${name}=${encodeURIComponent(val)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

// 운영자: 운영자 키를 보내거나, 운영자로 등록된 카카오(로그인) 계정이면 통과
async function isAdmin(env, request) {
  if (env.ADMIN_KEY && request.headers.get("x-admin-key") === env.ADMIN_KEY) return true;
  const s = await session(env, request);
  if (!s || s.provider === "guest") return false;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS admins (uid TEXT PRIMARY KEY, at INTEGER)").run();
  return !!(await env.DB.prepare("SELECT uid FROM admins WHERE uid = ?").bind(s.uid).first());
}

async function session(env, req) {
  const sid = cookie(req, "sid");
  if (!sid) return null;
  return await env.DB.prepare(
    "SELECT u.uid, u.provider FROM sessions s JOIN users u ON u.uid = s.uid WHERE s.sid = ? AND s.expires > ?"
  ).bind(sid, Date.now()).first();
}

async function login(env, provider, pid, next) {
  let u = await env.DB.prepare("SELECT uid FROM users WHERE provider = ? AND pid = ?").bind(provider, String(pid)).first();
  if (!u) {
    u = { uid: rid(8) };
    await env.DB.prepare("INSERT INTO users (uid, provider, pid, created) VALUES (?, ?, ?, ?)")
      .bind(u.uid, provider, String(pid), Date.now()).run();
  }
  const sid = rid(24), days = 60;
  await env.DB.prepare("INSERT INTO sessions (sid, uid, expires) VALUES (?, ?, ?)")
    .bind(sid, u.uid, Date.now() + days * 864e5).run();
  return new Response(null, {
    status: 302,
    headers: { location: "/" + (next && next.startsWith("#") ? next : "#home"), "set-cookie": setCookie("sid", sid, days * 86400) },
  });
}


const txt = (v, n) => (typeof v === "string" ? v.replace(/[\u0000-\u001f<>]/g, " ").trim().slice(0, n) : "");
const okId = (v) => typeof v === "string" && /^[A-Za-z0-9]{4,20}$/.test(v);
// 의견 받기 저장 형식: { q, nick, ids:[단지 2~3], o:{ 단지: { n 이름, m 한 줄, g 좋은 점[], b 아쉬운 점[], s 점수, pr 평당가 } } }
function cleanPoll(d) {
  if (!d || typeof d !== "object" || !Array.isArray(d.ids)) return null;
  const ids = [...new Set(d.ids.filter(okId))].slice(0, 3);
  if (ids.length < 2) return null;
  const o = {};
  for (const k of ids) {
    const x = (d.o && d.o[k]) || {};
    const arr = (a, n) => (Array.isArray(a) ? a.map((t) => txt(t, 24)).filter(Boolean).slice(0, n) : []);
    o[k] = { n: txt(x.n, 30) || k, m: txt(x.m, 100), g: arr(x.g, 3), b: arr(x.b, 3), s: typeof x.s === "number" && isFinite(x.s) ? Math.round(x.s * 10) / 10 : null, pr: typeof x.pr === "number" && isFinite(x.pr) ? Math.round(x.pr) : null, a: txt(x.a, 60) };
  }
  return { q: txt(d.q, 40) || "어디가 더 좋아 보여?", nick: txt(d.nick, 12), ids, o };
}
let pollReady = false;
async function ensurePoll(env) {
  if (pollReady) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS polls (id TEXT PRIMARY KEY, uid TEXT, data TEXT, at INTEGER)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS poll_votes (pid TEXT, vid TEXT, pick TEXT, name TEXT, msg TEXT, at INTEGER, PRIMARY KEY (pid, vid))").run();
  pollReady = true;
}
export async function pollMeta(env, id) {
  if (!/^[a-f0-9]{10}$/.test(id)) return null;
  try { await ensurePoll(env); const r = await env.DB.prepare("SELECT data FROM polls WHERE id = ?").bind(id).first(); return r ? JSON.parse(r.data) : null; } catch { return null; }
}

export async function handleApi({ request, env, params, ctx }) {
  const url = new URL(request.url);
  const route = (params.route || []).join("/");
  const method = request.method;

  // 내 정보
  // 구별 부동산 뉴스: 네이버 검색 API(공식)로 제목·언론사·날짜·원문 링크만 보여 줘요 (본문은 가져오지 않아요) · 구마다 3시간 캐시
  // 학군 정보 창고 · 주민 제보 채널(오픈채팅·밴드·카페): 운영자 승인 후에만 보여요 · 도움됐어요 / 신고 3번이면 숨김
  // 동네 소식: ① 한국관광공사 축제 일정(구 단위, 6시간 캐시) ② 주민 제보(구청·주민센터 공지 링크 필수, 운영자 승인 후 보여요) · 지난 소식은 안 보여요
  if (route === "dnews" || route === "admin/dnews") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS dnews (id TEXT PRIMARY KEY, g TEXT, d TEXT, t TEXT, s INTEGER, e INTEGER, pl TEXT, u TEXT, uid TEXT, st INTEGER, at INTEGER)").run();
    const ss = await session(env, request), uid = ss && ss.provider !== "guest" ? ss.uid : null;
    const today = +new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10).replace(/-/g, "");
    if (route === "admin/dnews") {
      if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
      if (method === "GET") { const { results } = await env.DB.prepare("SELECT id, g, d, t, s, e, pl, u, at FROM dnews WHERE st = 0 AND e >= ? ORDER BY at DESC LIMIT 100").bind(today).all(); return json({ L: results }, 200, { "cache-control": "no-store" }); }
      if (method === "POST") { let b = {}; try { b = await request.json(); } catch {} await env.DB.prepare("UPDATE dnews SET st = ? WHERE id = ?").bind(b.st === 1 ? 1 : -1, String(b.id || "")).run(); return json({ ok: 1 }); }
    }
    const GUC = { 종로구: "110", 중구: "140", 용산구: "170", 성동구: "200", 광진구: "215", 동대문구: "230", 중랑구: "260", 성북구: "290", 강북구: "305", 도봉구: "320", 노원구: "350", 은평구: "380", 서대문구: "410", 마포구: "440", 양천구: "470", 강서구: "500", 구로구: "530", 금천구: "545", 영등포구: "560", 동작구: "590", 관악구: "620", 서초구: "650", 강남구: "680", 송파구: "710", 강동구: "740" };
    const okD = (x) => typeof x === "string" && x.length >= 2 && x.length <= 20 && /^[가-힣0-9·.()]+$/.test(x);
    if (method === "GET" && !url.searchParams.get("tour")) {
      const g = String(url.searchParams.get("g") || ""), d = String(url.searchParams.get("d") || "");
      if (!GUC[g] || !okD(d)) return json({ L: [] });
      let ts = (env.TOUR_KEY ? "cache" : "no TOUR_KEY") + (env.SEOUL_KEY ? " +seoul" : " · no SEOUL_KEY");
      const fest = async (gc) => { let T = [];
        const ck = new Request(`https://daejang.app/__cache/fest4-${gc}-${today}`), cache = caches.default;
        let hit = await cache.match(ck);
        if (hit) { const o = await hit.json(); T = o.T || []; ts = "cache " + (o.ts || ""); }
        else {
          try {
            const key = String(env.TOUR_KEY).trim(), ek = /%[0-9A-Fa-f]{2}/.test(key) ? key : encodeURIComponent(key);
            const r = await fetch(`https://apis.data.go.kr/B551011/KorService2/searchFestival2?serviceKey=${ek}&numOfRows=30&pageNo=1&MobileOS=ETC&MobileApp=daejang&_type=json&arrange=A&eventStartDate=${today}&lDongRegnCd=11&lDongSignguCd=${gc}`);
            const raw = await r.text().catch(() => ""); let j = null; try { j = JSON.parse(raw); } catch { j = null; }
            const xm = !j && (raw.match(/<returnAuthMsg>([^<]*)/) || raw.match(/<resultMsg>([^<]*)/) || raw.match(/<errMsg>([^<]*)/));
            let it = j && j.response && j.response.body && j.response.body.items && j.response.body.items.item;
            it = Array.isArray(it) ? it : it ? [it] : [];
            T = it.map((x) => ({ id: "t" + x.contentid, t: String(x.title || "").slice(0, 60), s: +x.eventstartdate || 0, e: +x.eventenddate || 0, pl: String(x.addr1 || "").replace(/^서울특별시\s*/, "").slice(0, 40), img: String(x.firstimage || "").replace(/^http:/, "https:").slice(0, 300), mx: +x.mapx || 0, my: +x.mapy || 0, src: "tour" })).filter((x) => x.t && x.e >= today && !(x.s && x.e && (Date.UTC(+String(x.e).slice(0,4), +String(x.e).slice(4,6) - 1, +String(x.e).slice(6,8)) - Date.UTC(+String(x.s).slice(0,4), +String(x.s).slice(4,6) - 1, +String(x.s).slice(6,8))) > 90 * 864e5));
            // 1년 내내 하는 상설 공연·행사(90일 넘게 이어지는 것)는 '소식'이 아니라서 빼요
            // 정상 응답일 때만 6시간 저장 (승인 전·오류 응답이 남아 계속 비어 보이지 않게)
            const okH = j && j.response && j.response.header && String(j.response.header.resultCode) === "0000";
            ts = okH ? "ok" : (j && j.response && j.response.header && (j.response.header.resultCode + " " + (j.response.header.resultMsg || ""))) || (j && (j.resultMsg || j.message)) || (xm && xm[1]) || ("http " + r.status);
            // 정상 응답만 저장 · 결과가 있으면 6시간, 비어 있으면 30분 (새 행사가 금방 보이게)
            if (okH) await cache.put(ck, new Response(JSON.stringify({ T, ts: "ok " + T.length }), { headers: { "cache-control": `max-age=${T.length ? 21600 : 1800}` } }));
          } catch (e) { T = []; ts = "error " + String(e && e.message || e).slice(0, 80); }
        }
        return T; };
      // 서울시 문화행사 정보(서울문화포털 · 열린데이터광장): 하루 한 번 서울 전체를 받아 자치구별로 나눠 둠
      let SEO = null;
      const seoulAll = async () => {
        if (SEO) return SEO;
        if (!env.SEOUL_KEY) return (SEO = {});
        const ck = new Request(`https://daejang.app/__cache/seoul5-${today}`), cache = caches.default, hit = await cache.match(ck);
        if (hit) return (SEO = await hit.json());
        const M = {}, tday = String(today).replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3"), key = encodeURIComponent(String(env.SEOUL_KEY).trim());
        const ymd = (v) => +String(v || "").slice(0, 10).replace(/-/g, "") || 0, clean = (v) => String(v || "").replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
        let ok = false; const Dg = { tot: 0, rows: 0, gu: 0, end: 0, long: 0, kept: 0, ex: "" };
        try {
          // DATE 조건은 "그날 시작하는 행사"만 줘서 안 씀 → 최신순 목록을 앞에서부터 읽다가 90일보다 오래된 시작일만 남으면 멈춤
          const old = +new Date(Date.now() + 9 * 3600e3 - 120 * 864e5).toISOString().slice(0, 10).replace(/-/g, "");
          for (let a = 1; a <= 4001; a += 1000) {
            const r = await fetch(`http://openapi.seoul.go.kr:8088/${key}/json/culturalEventInfo/${a}/${a + 999}/`);
            const j = await r.json().catch(() => null), b = j && j.culturalEventInfo;
            if (!b) { Dg.ex = String((j && j.RESULT && (j.RESULT.CODE + " " + j.RESULT.MESSAGE)) || "http " + r.status).slice(0, 80); break; } ok = true; Dg.tot = b.list_total_count || 0; Dg.rows += (b.row || []).length; if (!Dg.ex && b.row && b.row[0]) Dg.ex = String(b.row[0].STRTDATE || "").slice(0, 10) + "~" + String(b.row[0].END_DATE || "").slice(0, 10);
            for (const x of b.row || []) {
              const gu = String(x.GUNAME || "").trim(); if (!GUC[gu]) { Dg.gu++; continue; }
              const sd = ymd(x.STRTDATE), ed = ymd(x.END_DATE); if (!x.TITLE || !ed || ed < today) { Dg.end++; continue; }
              const days = sd ? (Date.UTC(+String(ed).slice(0, 4), +String(ed).slice(4, 6) - 1, +String(ed).slice(6, 8)) - Date.UTC(+String(sd).slice(0, 4), +String(sd).slice(4, 6) - 1, +String(sd).slice(6, 8))) / 864e5 : 0;
              if (days > 90) { Dg.long++; continue; } // 상설 전시처럼 오래 이어지는 건 '소식'이 아니라서 빼요
              let la = +x.LAT || 0, lo = +x.LOT || 0; if (la > 100) [la, lo] = [lo, la];
              Dg.kept++; (M[gu] = M[gu] || []).push({ id: "s" + [...(gu + x.TITLE + sd)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36), t: clean(x.TITLE).slice(0, 60), s: sd, e: ed, pl: clean(x.PLACE).slice(0, 40), img: String(x.MAIN_IMG || "").replace(/^http:/, "https:").slice(0, 300), mx: lo, my: la, ov: clean(x.PROGRAM || x.ETC_DESC).slice(0, 300), hp: String(x.ORG_LINK || x.HMPG_ADDR || "").trim().slice(0, 300), fee: String(x.IS_FREE || "").trim() === "무료" ? "무료" : "", cat: clean(x.CODENAME).slice(0, 12), tg: clean(x.USE_TRGT).slice(0, 24), tm: clean(x.PRO_TIME || x.TIME).slice(0, 24), uf: clean(x.USE_FEE).slice(0, 24), org: clean(x.ORG_NAME).slice(0, 24), src: "seoul" });
            }
            Dg.pages = (Dg.pages || 0) + 1;
            if ((b.row || []).length && (b.row || []).every((x) => ymd(x.STRTDATE) && ymd(x.STRTDATE) < old)) break;
            if (!(b.list_total_count > a + 999)) break;
          }
        } catch {}
        M._d = Dg;
        for (const k in M) if (k !== "_d") M[k] = M[k].sort((p, q) => Math.max(p.s, today) - Math.max(q.s, today) || p.e - q.e).slice(0, 15);
        if (ok) await cache.put(ck, new Response(JSON.stringify(M), { headers: { "cache-control": "max-age=21600" } }));
        return (SEO = M);
      };
      const nt = (v) => String(v || "").replace(/[\s\[\]()「」『』<>〈〉'"·:.,!?-]/g, "").slice(0, 14);
      const pick = async (gu) => {
        const [A, B] = await Promise.all([env.TOUR_KEY ? fest(GUC[gu]).catch(() => []) : [], seoulAll().then((M) => M[gu] || []).catch(() => [])]);
        const out = [...A]; for (const x of B) if (!out.some((y) => nt(y.t) === nt(x.t))) out.push(x); return out;
      };
      const HAS = env.TOUR_KEY || env.SEOUL_KEY;
      let T = HAS ? await pick(g) : [];
      // 우리 구에 행사가 없으면 가까운 구 행사를 '근처 소식'으로 (가까운 순 2곳까지 · 3개)
      const NB = { 종로구: ["중구", "성북구", "서대문구", "동대문구"], 중구: ["종로구", "용산구", "성동구", "동대문구"], 용산구: ["중구", "마포구", "성동구", "동작구"], 성동구: ["광진구", "동대문구", "중구", "용산구"], 광진구: ["성동구", "동대문구", "중랑구", "송파구"], 동대문구: ["성북구", "중랑구", "성동구", "종로구"], 중랑구: ["동대문구", "노원구", "광진구", "성북구"], 성북구: ["종로구", "동대문구", "강북구", "중랑구"], 강북구: ["성북구", "도봉구", "노원구"], 도봉구: ["강북구", "노원구"], 노원구: ["도봉구", "강북구", "중랑구"], 은평구: ["서대문구", "종로구", "마포구"], 서대문구: ["마포구", "종로구", "은평구", "중구"], 마포구: ["서대문구", "용산구", "영등포구", "은평구"], 양천구: ["강서구", "구로구", "영등포구"], 강서구: ["양천구", "마포구", "영등포구"], 구로구: ["양천구", "금천구", "영등포구"], 금천구: ["구로구", "관악구", "영등포구"], 영등포구: ["동작구", "마포구", "구로구", "양천구"], 동작구: ["관악구", "영등포구", "서초구", "용산구"], 관악구: ["동작구", "금천구", "서초구"], 서초구: ["강남구", "동작구", "관악구"], 강남구: ["서초구", "송파구", "성동구"], 송파구: ["강남구", "강동구", "광진구"], 강동구: ["송파구", "광진구"] };
      if (HAS && !T.length) {
        // 붙은 구 전부 → 그래도 없으면 한 칸 더 바깥 구까지 (병렬 · 각 구별 캐시)
        const seen = new Set([g]), out = [];
        let ring = (NB[g] || []).filter((x) => GUC[x]);
        for (let step = 0; step < 2 && ring.length && out.length < 3; step++) {
          ring.forEach((x) => seen.add(x));
          const R = await Promise.all(ring.map((ng) => pick(ng).catch(() => [])));
          ring.forEach((ng, k) => { for (const x of R[k]) if (out.length < 3 && !out.some((y) => y.id === x.id)) out.push({ ...x, nb: ng }); });
          ring = [...new Set(ring.flatMap((x) => NB[x] || []))].filter((x) => GUC[x] && !seen.has(x)).slice(0, 6);
        }
        T = out;
      }
      const { results } = await env.DB.prepare("SELECT id, d, t, s, e, pl, u, uid, st FROM dnews WHERE g = ? AND (d = ? OR d = '') AND e >= ? AND (st = 1 OR uid = ?) ORDER BY s ASC LIMIT 20").bind(g, d, today, uid || "-").all();
      const U = results.map((x) => ({ id: x.id, t: x.t, s: x.s, e: x.e, pl: x.pl, u: x.u, src: "user", pend: x.st !== 1, mine: x.uid === uid }));
      const L = [...U, ...T].sort((a, b) => Math.max(a.s, today) - Math.max(b.s, today) || a.e - b.e).slice(0, 20);
      const seoul = !env.SEOUL_KEY ? "no SEOUL_KEY" : SEO ? "ok " + Object.entries(SEO).filter(([k]) => k !== "_d").reduce((n, [, v]) => n + v.length, 0) + " " + JSON.stringify(SEO._d || {}) : "-";
      return json({ L, today, ts, seoul }, 200, { "cache-control": "no-store" });
    }
    // 행사 자세히: 관광공사 공통정보(소개·홈페이지) · 하루 캐시
    if (method === "GET" && route === "dnews" && url.searchParams.get("tour")) {
      const id = String(url.searchParams.get("tour") || "").replace(/\D/g, "").slice(0, 12);
      if (!id || !env.TOUR_KEY) return json({ error: "id" }, 400);
      const ck = new Request(`https://daejang.app/__cache/festd-${id}`), cache = caches.default, hit = await cache.match(ck);
      if (hit) return json(await hit.json(), 200, { "cache-control": "no-store" });
      try {
        const key = String(env.TOUR_KEY).trim(), ek = /%[0-9A-Fa-f]{2}/.test(key) ? key : encodeURIComponent(key);
        const r = await fetch(`https://apis.data.go.kr/B551011/KorService2/detailCommon2?serviceKey=${ek}&MobileOS=ETC&MobileApp=daejang&_type=json&contentId=${id}`);
        const j = await r.json().catch(() => null);
        let it = j && j.response && j.response.body && j.response.body.items && j.response.body.items.item; it = Array.isArray(it) ? it[0] : it;
        if (!it) return json({ error: "none" }, 404);
        const hp = (String(it.homepage || "").match(/href=["']?(https?:\/\/[^"' >]+)/) || String(it.homepage || "").match(/(https?:\/\/[^\s"'<>]+)/) || [])[1] || "";
        const out = { ov: String(it.overview || "").replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().slice(0, 300), hp: hp.slice(0, 300), img: String(it.firstimage || "").replace(/^http:/, "https:").slice(0, 300) };
        await cache.put(ck, new Response(JSON.stringify(out), { headers: { "cache-control": "max-age=86400" } }));
        return json(out, 200, { "cache-control": "no-store" });
      } catch { return json({ error: "net" }, 502); }
    }
    if (method === "POST") {
      if (!uid) return json({ error: "login" }, 401);
      let b = {}; try { b = await request.json(); } catch {}
      const g = String(b.g || ""), d = String(b.d || ""), t = String(b.t || "").replace(/\s+/g, " ").trim().slice(0, 50), pl = String(b.pl || "").replace(/\s+/g, " ").trim().slice(0, 40), u = String(b.u || "").trim().slice(0, 300);
      const sd = +String(b.s || "").replace(/-/g, ""), ed = +String(b.e || b.s || "").replace(/-/g, "");
      if (!GUC[g] || !okD(d) || t.length < 2) return json({ error: "bad" }, 400);
      if (!(sd >= 20200101 && ed >= sd && ed >= today && ed - sd < 10000)) return json({ error: "date" }, 400);
      let host = ""; try { const uu = new URL(u); host = uu.protocol === "https:" || uu.protocol === "http:" ? uu.hostname : ""; } catch {}
      if (!/(^|\.)go\.kr$|(^|\.)seoul\.kr$/.test(host)) return json({ error: "url" }, 400);
      const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM dnews WHERE uid = ? AND st = 0").bind(uid).first();
      if (n && n.n >= 3) return json({ error: "limit" }, 429);
      await env.DB.prepare("INSERT INTO dnews (id, g, d, t, s, e, pl, u, uid, st, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)").bind(rid(8), g, d, t, sd, ed, pl, u, uid, Date.now()).run();
      return json({ ok: 1 });
    }
    return json({ error: "method" }, 405);
  }
  if (route.startsWith("chsub") || route === "admin/chsub") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS chsub (id TEXT PRIMARY KEY, g TEXT, d TEXT, k TEXT, n TEXT, u TEXT, uid TEXT, st INTEGER, up INTEGER, rp INTEGER, at INTEGER)").run();
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS chvote (id TEXT, uid TEXT, t TEXT, PRIMARY KEY (id, uid, t))").run();
    const ss = await session(env, request), uid = ss && ss.provider !== "guest" ? ss.uid : null;
    if (route === "admin/chsub") {
      if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
      if (method === "GET") { const { results } = await env.DB.prepare("SELECT id, g, d, k, n, u, st, up, rp, at FROM chsub WHERE st = 0 OR rp >= 3 ORDER BY at DESC LIMIT 100").all(); return json({ L: results }, 200, { "cache-control": "no-store" }); }
      if (method === "POST") { let b = {}; try { b = await request.json(); } catch {} const st = b.st === 1 ? 1 : -1; await env.DB.prepare("UPDATE chsub SET st = ?, rp = CASE WHEN ? = 1 THEN 0 ELSE rp END WHERE id = ?").bind(st, st, String(b.id || "")).run(); return json({ ok: 1 }); }
    }
    if (route === "chsub" && method === "GET") {
      const g = String(url.searchParams.get("g") || ""), d = String(url.searchParams.get("d") || "");
      const { results } = await env.DB.prepare("SELECT id, k, n, u, up, uid FROM chsub WHERE g = ? AND d = ? AND (st = 1 OR uid = ?) AND rp < 3 ORDER BY st DESC, up DESC, at DESC LIMIT 12").bind(g, d, uid || "-").all();
      let mv = []; if (uid && results.length) { const r2 = await env.DB.prepare(`SELECT id FROM chvote WHERE uid = ? AND t = 'up' AND id IN (${results.map(() => "?").join(",")})`).bind(uid, ...results.map((x) => x.id)).all(); mv = r2.results.map((x) => x.id); }
      const st = uid ? (await env.DB.prepare(`SELECT id, st FROM chsub WHERE uid = ? AND g = ? AND d = ?`).bind(uid, g, d).all()).results : [];
      return json({ L: results.map((x) => ({ id: x.id, k: x.k, n: x.n, u: x.u, up: x.up || 0, mine: x.uid === uid, voted: mv.includes(x.id), pend: x.uid === uid && !(st.find((y) => y.id === x.id) || {}).st })) }, 200, { "cache-control": "no-store" });
    }
    if (!uid) return json({ error: "login" }, 401);
    let b = {}; try { b = await request.json(); } catch {}
    if (route === "chsub" && method === "POST") {
      const g = String(b.g || ""), d = String(b.d || ""), n = String(b.n || "").replace(/\s+/g, " ").trim().slice(0, 30), u = String(b.u || "").trim(), k = ["open", "band", "cafe"].includes(b.k) ? b.k : "open";
      if (!/^[가-힣]{2,4}구$/.test(g) || !/^[가-힣0-9·]{2,8}동$/.test(d) || n.length < 2) return json({ error: "bad" }, 400);
      if (!/^https:\/\/(open\.kakao\.com\/o\/|(m\.)?band\.us\/|cafe\.naver\.com\/)[A-Za-z0-9_\-\/?=&.]{2,120}$/.test(u)) return json({ error: "url" }, 400);
      const day = await env.DB.prepare("SELECT COUNT(*) AS n FROM chsub WHERE uid = ? AND at > ?").bind(uid, Date.now() - 864e5).first();
      if (day && day.n >= 5) return json({ error: "limit" }, 429);
      if (await env.DB.prepare("SELECT id FROM chsub WHERE u = ? AND g = ? AND d = ?").bind(u, g, d).first()) return json({ error: "dup" }, 409);
      const id = rid(6); await env.DB.prepare("INSERT INTO chsub (id, g, d, k, n, u, uid, st, up, rp, at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?)").bind(id, g, d, k, n, u, uid, Date.now()).run();
      return json({ ok: 1, id });
    }
    if ((route === "chsub/up" || route === "chsub/rp") && method === "POST") {
      const id = String(b.id || ""), t = route === "chsub/up" ? "up" : "rp", col = t === "up" ? "up" : "rp";
      const had = await env.DB.prepare("SELECT id FROM chvote WHERE id = ? AND uid = ? AND t = ?").bind(id, uid, t).first();
      if (had && t === "up") { await env.DB.prepare("DELETE FROM chvote WHERE id = ? AND uid = ? AND t = ?").bind(id, uid, t).run(); await env.DB.prepare(`UPDATE chsub SET ${col} = MAX(0, ${col} - 1) WHERE id = ?`).bind(id).run(); }
      else if (!had) { await env.DB.prepare("INSERT INTO chvote (id, uid, t) VALUES (?, ?, ?)").bind(id, uid, t).run(); await env.DB.prepare(`UPDATE chsub SET ${col} = ${col} + 1 WHERE id = ?`).bind(id).run(); }
      const r = await env.DB.prepare("SELECT up FROM chsub WHERE id = ?").bind(id).first();
      return json({ ok: 1, up: r ? r.up : 0, on: t === "up" ? !had : true });
    }
    if (route === "chsub/del" && method === "POST") { await env.DB.prepare("DELETE FROM chsub WHERE id = ? AND uid = ?").bind(String(b.id || ""), uid).run(); return json({ ok: 1 }); }
    return json({ error: "method" }, 405);
  }
  // 학군 정보 창고: 그 동네 학원·학교 이야기가 많이 올라오는 네이버 카페와 최근 블로그 후기 (네이버 검색 API 결과만, 6시간 저장)
  if (route === "chan" && method === "GET") {
    const g = String(url.searchParams.get("g") || ""), d = String(url.searchParams.get("d") || ""), dbg = url.searchParams.get("dbg") === "1";
    if (!/^[가-힣]{2,4}구$/.test(g) || !/^[가-힣0-9·]{2,8}동$/.test(d)) return json({ error: "g/d" }, 400);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS chan (k TEXT PRIMARY KEY, data TEXT, at INTEGER)").run();
    const CK = g + "|" + d + "|v1", row = await env.DB.prepare("SELECT data, at FROM chan WHERE k = ?").bind(CK).first();
    if (!dbg && row && Date.now() - row.at < (row.data && row.data.length > 30 ? 6 * 3600e3 : 30 * 60e3)) return json(JSON.parse(row.data), 200, { "cache-control": "public, max-age=900" });
    const HUB = !!(env.NAVER_SEARCH_ID && env.NAVER_SEARCH_SECRET), NID = HUB ? env.NAVER_SEARCH_ID : env.NAVER_CLIENT_ID, NSEC = HUB ? env.NAVER_SEARCH_SECRET : env.NAVER_CLIENT_SECRET;
    if (!NID || !NSEC) return json({ cafes: [], blogs: [] });
    const strip = (t) => String(t || "").replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
    const call = async (kind, q) => { const qs = `query=${encodeURIComponent(q)}&display=50&sort=${kind === "blog" ? "date" : "sim"}`; const r = HUB ? await fetch(`https://naverapihub.apigw.ntruss.com/search/v1/${kind}?${qs}`, { headers: { "X-NCP-APIGW-API-KEY-ID": NID, "X-NCP-APIGW-API-KEY": NSEC } }) : await fetch(`https://openapi.naver.com/v1/search/${kind === "cafearticle" ? "cafearticle" : "blog"}.json?${qs}`, { headers: { "X-Naver-Client-Id": NID, "X-Naver-Client-Secret": NSEC } }); if (!r.ok) return { st: r.status, items: null }; const j = await r.json(); return { st: 200, items: j.items || [] }; };
    const ds = d.replace(/\d*동$/, ""), near = (t) => { const z = t.replace(/\s/g, ""); return z.includes(d) || (ds.length >= 2 && z.includes(ds)) || z.includes(g); };
    const edu = /학원|학교|초등|중학|학군|배정|입학|교육|과외|수학|영어|논술|돌봄|방과후/;
    const D = [], C = new Map(), B = [], seen = new Set(); let ok = 0;
    for (const q of [`${d} 학원`, `${d} 초등학교`, `${d} 중학교 배정`, `${ds} 학군`]) {
      try { const r = await call("cafearticle", q); if (dbg) D.push({ k: "cafe", q, st: r.st, n: r.items ? r.items.length : 0 }); if (!r.items) continue; ok++;
        for (const it of r.items) { const t = strip(it.title), ds2 = strip(it.description); if (!near(t + ds2) || !edu.test(t + ds2)) continue; const u = String(it.cafeurl || ""); if (!/^https?:\/\/cafe\.naver\.com\//.test(u)) continue;
          const o = C.get(u) || { n: strip(it.cafename).slice(0, 30), u, k: 0, ex: [] }; o.k++; const link = String(it.link || ""); if (o.ex.length < 2 && /^https?:\/\//.test(link) && !o.ex.some((e) => e.t === t)) o.ex.push({ t: t.slice(0, 60), u: link }); C.set(u, o); } } catch {}
    }
    for (const q of [`${d} 학원 후기`, `${d} 초등학교`, `${ds} 학군`]) {
      try { const r = await call("blog", q); if (dbg) D.push({ k: "blog", q, st: r.st, n: r.items ? r.items.length : 0 }); if (!r.items) continue; ok++;
        for (const it of r.items) { const t = strip(it.title); if (!near(t) || !edu.test(t)) continue; const key = t.replace(/\s/g, "").slice(0, 20); if (seen.has(key)) continue; seen.add(key); const link = String(it.link || ""); if (!/^https?:\/\//.test(link)) continue;
          B.push({ t: t.slice(0, 70), u: link, b: strip(it.bloggername).slice(0, 20), dt: String(it.postdate || "") }); } } catch {}
    }
    if (dbg) return json({ hub: HUB, ok, D, cafes: C.size, blogs: B.length }, 200, { "cache-control": "no-store" });
    if (!ok) return json({ cafes: [], blogs: [], err: "naver" });
    const cafes = [...C.values()].filter((o) => o.k >= 2).sort((a, b) => b.k - a.k).slice(0, 4);
    const y1 = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10).replace(/-/g, "");
    const blogs = B.filter((x) => !x.dt || x.dt >= y1).sort((a, b) => (b.dt || "").localeCompare(a.dt || "")).slice(0, 5);
    const out = { cafes, blogs, at: Date.now() };
    await env.DB.prepare("INSERT INTO chan (k, data, at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET data = excluded.data, at = excluded.at").bind(CK, JSON.stringify(out), Date.now()).run();
    return json(out, 200, { "cache-control": "public, max-age=900" });
  }
  if (route === "news" && method === "GET") {
    const g = String(url.searchParams.get("g") || "");
    if (!/^[가-힣]{2,4}구$/.test(g)) return json({ error: "g" }, 400);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS news (g TEXT PRIMARY KEY, data TEXT, at INTEGER)").run();
    const NK = g + "|v8", row = await env.DB.prepare("SELECT data, at FROM news WHERE g = ?").bind(NK).first(), dbg = url.searchParams.get("dbg") === "1";
    // 빈 결과는 20분만 기억해요 (기사가 없던 때의 빈 목록이 3시간 동안 남지 않게)
    if (!dbg && row && Date.now() - row.at < (row.data && row.data !== "[]" ? 3 * 3600e3 : 20 * 60e3)) return json({ L: JSON.parse(row.data || "[]") }, 200, { "cache-control": "public, max-age=600" });
    // 오래된 목록이 있으면 바로 돌려주고, 새 기사는 뒤에서 받아 둬요 (사용자가 기다리지 않게)
    if (!dbg && row && row.data && row.data !== "[]" && !url.searchParams.get("bg") && ctx && ctx.waitUntil) {
      const u2 = new URL(request.url); u2.searchParams.set("bg", "1");
      ctx.waitUntil(fetch(u2.toString()).catch(() => {}));
      return json({ L: JSON.parse(row.data) }, 200, { "cache-control": "public, max-age=120" });
    }
    // 새 키: NAVER API HUB(네이버 클라우드) · 예전 키: 네이버 개발자센터 (2027-06-30까지)
    const HUB = !!(env.NAVER_SEARCH_ID && env.NAVER_SEARCH_SECRET), NID = HUB ? env.NAVER_SEARCH_ID : env.NAVER_CLIENT_ID, NSEC = HUB ? env.NAVER_SEARCH_SECRET : env.NAVER_CLIENT_SECRET;
    if (!NID || !NSEC) return json({ L: row ? JSON.parse(row.data || "[]") : [] });
    const strip = (t) => String(t || "").replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
    const out = [], seen = new Set(), D = []; let okN = 0;
    const gs = g.slice(0, -1);
    // 그 구의 동 이름·대표 단지 이름이 제목에 들어간 기사만 (범용 시세 기사는 빼요)
    let T = { dongs: [], apts: [] }; try { T = await guTerms(env, g); } catch {}
    const dongs = T.dongs.map((d) => d.replace(/\(.*?\)/g, "")).filter((d) => d.length >= 2), dongShort = dongs.map((d) => d.replace(/\d*동$/, "")).filter((d) => d.length >= 2);
    const RE = /아파트|재건축|재개발|분양|청약|단지|정비|역세권|학군|학교|통학|집값|전세|매매|부동산|개발|착공|준공|입주|교통|철도|노선|도로|공원|주택|뉴타운|용적률|신속통합|모아타운|시세|거래/;
    // 구 이름만 들어간 기사는 부동산·생활 낱말이 같이 있을 때만 (구의회 예산 같은 일반 기사는 빼요)
    const hit = (t) => { const z = t.replace(/\s/g, ""); return (z.includes(g) && RE.test(z)) || (gs.length >= 2 && !["강서", "중"].includes(gs) && new RegExp(gs + "(?![가-힣]{0,1}(시|군))").test(z) && /아파트|재건축|재개발|분양|청약|단지|정비|역세권|학군|집값|전세|매매/.test(z)) || z.includes(gs + "구") || z.includes(gs + "뉴타운") || dongs.some((d) => z.includes(d)) || dongShort.some((d) => new RegExp(d + "(\\d*동|역|뉴타운|\\d*구역)").test(z)) || T.apts.some((n) => z.includes(n)); };
    // '역'은 역 이름(보문역~, 길음역 등)일 때만 교통 · 지역·전역·구역·역대 같은 말은 빼요
    const cat = (t) => /학교|학군|초등|중학|고교|학원|교육|통학|입학/.test(t) ? "학군" : /철도|GTX|지하철|노선|교통|도로|버스|트램|경전철/.test(t) || /[가-힣]{2,}(?<![지전구영무권해상외내])역(?=세권|사거리|$|[\s~·,…'’"”)\]])/.test(t) ? "교통" : "단지";
    // 최근 기사를 넉넉히: 구 단위 검색어 + 동 8곳 + 대표 단지 4곳
    const Q = [`${g} 재개발`, `${g} 재건축`, `${g} 청약 분양`, `${g} 학교 학군`, `${g} 교통 역`, `${g} 개발`, `${g} 아파트`, `${g} 부동산`, `${g} 집값 전세`, `${g} 입주 착공`, ...dongs.slice(0, 8).map((d) => `${d} 아파트`), ...T.apts.slice(0, 4)];
    // 검색어 여러 개를 한꺼번에 보내요 (하나씩 기다리면 몇 초씩 걸려요)
    const one = async (q) => { try { const qs = `query=${encodeURIComponent(q)}&display=50&sort=date`; return [q, HUB ? await fetch(`https://naverapihub.apigw.ntruss.com/search/v1/news?${qs}`, { headers: { "X-NCP-APIGW-API-KEY-ID": NID, "X-NCP-APIGW-API-KEY": NSEC } }) : await fetch(`https://openapi.naver.com/v1/search/news.json?${qs}`, { headers: { "X-Naver-Client-Id": NID, "X-Naver-Client-Secret": NSEC } })]; } catch { return [q, null]; } };
    const RS = []; for (let i = 0; i < Q.length; i += 6) RS.push(...(await Promise.all(Q.slice(i, i + 6).map(one))));
    for (const [q, r] of RS) {
      try {
        if (!r) continue;
        if (!r.ok) { if (dbg) D.push({ q, status: r.status, body: (await r.text()).slice(0, 160) }); continue; }
        okN++;
        const j = await r.json();
        if (dbg) D.push({ q, items: (j.items || []).length, hits: (j.items || []).filter((it) => hit(strip(it.title))).length });
        for (const it of j.items || []) {
          const ti = strip(it.title); if (!hit(ti)) continue;
          const key = ti.replace(/\s/g, "").slice(0, 24); if (seen.has(key)) continue; seen.add(key);
          const link = String(it.originallink || it.link || ""); if (!/^https?:\/\//.test(link)) continue;
          let src = ""; try { src = new URL(link).hostname.replace(/^www\./, ""); } catch {}
          out.push({ t: ti.slice(0, 80), u: link, s: src, at: Date.parse(it.pubDate) || 0, c: cat(ti) });
        }
      } catch {}
    }
    if (dbg) return json({ hub: HUB, okN, dongs: dongs.slice(0, 8), D }, 200, { "cache-control": "no-store" });
    if (!okN) return json({ L: row ? JSON.parse(row.data || "[]") : [], err: "naver" });
    // 최신순이 기본 · 이번 주 학군 기사만 맨 위로 올려요 (예전엔 교통 기사가 날짜와 상관없이 앞에 와서 오래된 기사가 위에 보였어요)
    // 2주 안 기사가 3개 넘으면 2주 안 것만, 모자라면 한 달 안까지
    const wk = Date.now() - 7 * 864e5, rk = (x) => x.c === "학군" && x.at >= wk ? 0 : 1; out.sort((a, b) => b.at - a.at);
    const w7 = out.filter((x) => Date.now() - x.at < 7 * 864e5), f14 = out.filter((x) => Date.now() - x.at < 14 * 864e5), L = (w7.length >= 3 ? w7 : f14.length >= 3 ? f14 : out.filter((x) => Date.now() - x.at < 30 * 864e5)).slice(0, 20).sort((a, b) => rk(a) - rk(b) || b.at - a.at);
    await env.DB.prepare("INSERT INTO news (g, data, at) VALUES (?, ?, ?) ON CONFLICT(g) DO UPDATE SET data = excluded.data, at = excluded.at").bind(NK, JSON.stringify(L), Date.now()).run();
    return json({ L }, 200, { "cache-control": "public, max-age=600" });
  }
  if (route === "me") {
    const s = await session(env, request);
    if (!s) return json({});
    let admin = false;
    if (s.provider !== "guest") { try { await env.DB.prepare("CREATE TABLE IF NOT EXISTS admins (uid TEXT PRIMARY KEY, at INTEGER)").run(); admin = !!(await env.DB.prepare("SELECT uid FROM admins WHERE uid = ?").bind(s.uid).first()); } catch { /* 없으면 일반 사용자 */ } }
    return json({ uid: s.uid, provider: s.provider, admin });
  }
  // 운영자 키를 가진 기기에서 카카오로 로그인하면, 그 계정을 운영자로 등록해요 (다음부터 키 없이 운영자)
  if (route === "admin/claim" && method === "POST") {
    const s = await session(env, request);
    if (!s || s.provider === "guest") return json({ error: "login" }, 401);
    if (!env.ADMIN_KEY || request.headers.get("x-admin-key") !== env.ADMIN_KEY) return json({ error: "admin only" }, 403);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS admins (uid TEXT PRIMARY KEY, at INTEGER)").run();
    await env.DB.prepare("INSERT OR IGNORE INTO admins (uid, at) VALUES (?, ?)").bind(s.uid, Date.now()).run();
    return json({ ok: true });
  }

  // 로그아웃
  if (route === "logout" && method === "POST") {
    const sid = cookie(request, "sid");
    if (sid) await env.DB.prepare("DELETE FROM sessions WHERE sid = ?").bind(sid).run();
    return json({ ok: true }, 200, { "set-cookie": setCookie("sid", "", 0) });
  }

  // 참여 데이터 (관심·임장·가격 투표·주민 평가)
  if (route === "ratings") {
    if (method === "GET") {
      // 다른 사람 문서는 '공개해도 되는 것'만 + 1분 캐시 (앱을 열 때마다 전체 회원 문서를 읽지 않게)
      const s = await session(env, request), adm = s && (await isAdmin(env, request));
      // 운영자는 운영 도구(참여 현황 등)에 원본이 필요해요
      const pub = await cached(env, adm ? "ratings_adm" : "ratings_pub3", 60e3, async () => {
        const { results } = await env.DB.prepare("SELECT uid, data FROM ratings ORDER BY updated DESC LIMIT 5000").all();
        const rpt = {}, docs = [], anon = [];
        for (const r of results) { try { const d = JSON.parse(r.data); if (d && d.rpt && typeof d.rpt === "object") for (const k of Object.keys(d.rpt).slice(0, 200)) rpt[k] = (rpt[k] || 0) + 1;
          if (adm) { docs.push({ id: r.uid, data: pubDoc(d) }); continue; }
          const { n, a } = splitDoc(d); docs.push({ id: r.uid, data: n }); if (a) anon.push({ id: await anonId(env, r.uid), data: a });
        } catch { /* 깨진 문서는 건너뛰어요 */ } }
        // 이름 없는 문서는 순서를 섞어 이름 문서와 나란히 놓여도 짝을 알 수 없게
        anon.sort((x, y) => (x.id < y.id ? -1 : 1));
        docs.push(...anon);
        return JSON.stringify({ docs, rpt });
      });
      const P = JSON.parse(pub), rpt = P.rpt || {};
      let docs = P.docs;
      // 내 문서는 늘 최신 원본 그대로 (내 이름 없는 문서는 빼서 두 번 세지 않게)
      if (s && !adm) { const ax = await anonId(env, s.uid); docs = docs.filter((x) => x.id !== ax); }
      if (s) {
        const own = await env.DB.prepare("SELECT data FROM ratings WHERE uid = ?").bind(s.uid).first();
        const i = docs.findIndex((x) => x.id === s.uid);
        if (own) { const o = { id: s.uid, data: JSON.parse(own.data) }; if (i >= 0) docs[i] = o; else docs.unshift(o); }
        else if (i >= 0) docs.splice(i, 1);
      }
      return json({ docs, rpt }, 200, { "cache-control": "no-store" });
    }
    if (method === "PUT") {
      const s = await session(env, request);
      if (!s) return json({ error: "login" }, 401);
      const body = await request.text();
      if (body.length > 120000) return json({ error: "too large" }, 413);
      let d;
      try { d = JSON.parse(body); } catch { return json({ error: "bad json" }, 400); }
      if (typeof d !== "object" || Array.isArray(d)) return json({ error: "bad shape" }, 400);
      // 새로 들어온 신고만 골라 따로 세요 → 3건이 되는 순간 운영자에게 알림
      let newR = [], od = {};
      try { const old = await env.DB.prepare("SELECT data FROM ratings WHERE uid = ?").bind(s.uid).first(); od = old ? JSON.parse(old.data) || {} : {}; } catch {}
      if (d.rpt && typeof d.rpt === "object") {
        const o = od.rpt || {}; newR = Object.keys(d.rpt).filter((k) => !(k in o) && k.length < 120).slice(0, 10);
      }
      // 커뮤니티 알림: 새 댓글 → 이야기 쓴 사람, 새 답 → 질문한 사람, 새 질문 → 그 단지 주민
      { const job = commNotify(env, s.uid, od, d, new URL(request.url).origin).catch(() => {}); if (ctx && ctx.waitUntil) ctx.waitUntil(job); }
      await env.DB.prepare(
        "INSERT INTO ratings (uid, data, updated) VALUES (?, ?, ?) ON CONFLICT(uid) DO UPDATE SET data = excluded.data, updated = excluded.updated"
      ).bind(s.uid, JSON.stringify(d), Date.now()).run();
      if (newR.length) {
        const job = (async () => {
          await env.DB.prepare("CREATE TABLE IF NOT EXISTS rptc (k TEXT, uid TEXT, at INTEGER, PRIMARY KEY (k, uid))").run();
          for (const k of newR) {
            await env.DB.prepare("INSERT OR IGNORE INTO rptc (k, uid, at) VALUES (?, ?, ?)").bind(k, s.uid, Date.now()).run();
            const c = await env.DB.prepare("SELECT COUNT(*) AS n FROM rptc WHERE k = ?").bind(k).first();
            if (c && c.n >= 3) await adminPush(env, { t: "신고 3건으로 글이 숨겨졌어요", b: "운영 현황에서 내용을 확인해 주세요", u: "/#opsadm" }, "rpt|" + k);
          }
        })().catch(() => {});
        if (ctx && ctx.waitUntil) ctx.waitUntil(job);
      }
      return json({ ok: true });
    }
  }

  // 전문가(세무사·변호사·공인중개사 등) 등록: 신청 → 운영자가 공식 명부에서 확인 → 승인된 사람만 '인증 전문가' 배지
  // 등록번호는 운영자만 봐요 (공개 목록에는 이름·자격·소속·소개만)
  if (route === "pro" || route === "pro/me" || route === "pro/apply" || route === "admin/pro" || route === "admin/pro/proxy" || route === "pro/link") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS pro (uid TEXT PRIMARY KEY, st TEXT, name TEXT, cred TEXT, no TEXT, org TEXT, intro TEXT, at INTEGER)").run();
    try { await env.DB.prepare("ALTER TABLE pro ADD COLUMN ct TEXT").run(); } catch {}
    try { await env.DB.prepare("ALTER TABLE pro ADD COLUMN lk TEXT").run(); } catch {}
    // 신청 연락처(휴대폰·이메일)는 운영자만 봐요 · 경력·활동 지역은 공개 프로필
    for (const c of ["ph", "em", "ar", "yr"]) { try { await env.DB.prepare(`ALTER TABLE pro ADD COLUMN ${c} TEXT`).run(); } catch {} }
    const YRS = ["1~3년", "3~5년", "5~10년", "10년 이상"];
    const CREDS = ["세무사", "변호사", "법무사", "공인중개사", "감정평가사", "공인회계사", "대출상담사", "건축사"];
    const clip = (v, n) => String(v || "").replace(/[<>]/g, "").trim().slice(0, n);
    if (route === "pro" && method === "GET") {
      const { results } = await env.DB.prepare("SELECT uid, name, cred, org, intro, ct, ar, yr, at FROM pro WHERE st = 'ok' ORDER BY at DESC LIMIT 500").all();
      return json({ L: results || [] }, 200, { "cache-control": "public, max-age=60" });
    }
    if (route === "pro/me" && method === "GET") {
      const s = await session(env, request);
      if (!s) return json({}, 200, { "cache-control": "no-store" });
      const r = await env.DB.prepare("SELECT st, name, cred, org, intro, ct, ph, em, ar, yr, at FROM pro WHERE uid = ?").bind(s.uid).first();
      return json(r || {}, 200, { "cache-control": "no-store" });
    }
    if (route === "pro/apply" && method === "POST") {
      const s = await session(env, request);
      if (!s || s.provider === "guest") return json({ error: "login" }, 401);
      let b; try { b = await request.json(); } catch { return json({ error: "bad json" }, 400); }
      const name = clip(b.name, 20), cred = CREDS.includes(b.cred) ? b.cred : "", no = clip(b.no, 30), org = clip(b.org, 40), intro = clip(b.intro, 80);
      // 상담 문의: https 링크(사무소 홈페이지·카카오 채널) 또는 사무소 전화번호만
      const ctRaw = clip(b.ct, 200), ct = /^https:\/\/[^\s"'<>]{4,190}$/.test(ctRaw) ? ctRaw : /^0\d{1,2}-?\d{3,4}-?\d{4}$/.test(ctRaw) ? ctRaw.replace(/-/g, "") : "";
      const phRaw = clip(b.ph, 20).replace(/[^0-9]/g, ""), ph = /^01\d{8,9}$/.test(phRaw) ? phRaw : "";
      const emRaw = clip(b.em, 80), em = /^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/i.test(emRaw) ? emRaw : "";
      const ar = clip(b.ar, 30), yr = YRS.includes(b.yr) ? b.yr : "";
      if (name.length < 2 || !cred || no.length < 3 || org.length < 2 || !ph) return json({ error: "fields" }, 400);
      const old = await env.DB.prepare("SELECT st FROM pro WHERE uid = ?").bind(s.uid).first();
      // 이미 승인된 사람이 정보를 바꾸면 다시 확인받아요
      await env.DB.prepare("INSERT INTO pro (uid, st, name, cred, no, org, intro, ct, ph, em, ar, yr, at) VALUES (?, 'wait', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(uid) DO UPDATE SET st='wait', name=excluded.name, cred=excluded.cred, no=excluded.no, org=excluded.org, intro=excluded.intro, ct=excluded.ct, ph=excluded.ph, em=excluded.em, ar=excluded.ar, yr=excluded.yr, at=excluded.at")
        .bind(s.uid, name, cred, no, org, intro, ct, ph, em, ar, yr, Date.now()).run();
      const job = adminPush(env, { t: "전문가 신청이 들어왔어요", b: `${cred} ${name} · ${org} — 자격 명부에서 확인해 주세요`, u: "/#proadm" }, "proapp|" + s.uid + "|" + kday());
      if (ctx && ctx.waitUntil) ctx.waitUntil(job); else await job;
      return json({ ok: true, was: old ? old.st : null });
    }
    // 대리 전문가 계정: 운영자가 전문가에게 받은 글을 대신 올리는 계정 · 나중에 본인이 링크로 카카오 계정과 연결
    if (route === "admin/pro/proxy" && method === "POST") {
      if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
      let b; try { b = await request.json(); } catch { return json({ error: "bad json" }, 400); }
      const PXC = [...CREDS, "임장 전문가"], name = clip(b.name, 20), cred = PXC.includes(b.cred) ? b.cred : "", org = clip(b.org, 40), intro = clip(b.intro, 80);
      if (name.length < 2 || !cred) return json({ error: "fields" }, 400);
      const uid = "px" + Math.random().toString(36).slice(2, 10), lk = Math.random().toString(36).slice(2, 8) + Math.random().toString(36).slice(2, 8);
      await env.DB.prepare("INSERT INTO pro (uid, st, name, cred, no, org, intro, ct, lk, at) VALUES (?, 'ok', ?, ?, '운영자 확인', ?, ?, '', ?, ?)").bind(uid, name, cred, org, intro, lk, Date.now()).run();
      return json({ ok: true, uid, lk });
    }
    // 본인 연결: 카카오로 로그인한 전문가가 연결 링크를 열면 대리 계정의 프로필·글이 본인 계정으로 옮겨가요
    if (route === "pro/link" && method === "POST") {
      const s = await session(env, request);
      if (!s || s.provider === "guest") return json({ error: "login" }, 401);
      let b; try { b = await request.json(); } catch { return json({ error: "bad json" }, 400); }
      const code = String(b.code || "").replace(/[^a-z0-9]/g, "").slice(0, 20);
      if (code.length < 8) return json({ error: "code" }, 400);
      const px = await env.DB.prepare("SELECT uid FROM pro WHERE lk = ? AND uid LIKE 'px%'").bind(code).first();
      if (!px) return json({ error: "used" }, 404);
      const mine = await env.DB.prepare("SELECT st FROM pro WHERE uid = ?").bind(s.uid).first();
      if (mine && mine.st === "ok") return json({ error: "already" }, 409);
      if (mine) await env.DB.prepare("DELETE FROM pro WHERE uid = ?").bind(s.uid).run();
      await env.DB.prepare("UPDATE pro SET uid = ?, lk = NULL WHERE uid = ?").bind(s.uid, px.uid).run();
      try { await env.DB.prepare("UPDATE col SET uid = ? WHERE uid = ?").bind(s.uid, px.uid).run(); } catch {}
      return json({ ok: true });
    }
    if (route === "admin/pro") {
      if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
      if (method === "GET") {
        const { results } = await env.DB.prepare("SELECT uid, st, name, cred, no, org, intro, ct, ph, em, ar, yr, lk, at FROM pro ORDER BY CASE st WHEN 'wait' THEN 0 WHEN 'ok' THEN 1 ELSE 2 END, at DESC LIMIT 500").all();
        return json({ L: results || [] }, 200, { "cache-control": "no-store" });
      }
      if (method === "POST") {
        let b; try { b = await request.json(); } catch { return json({ error: "bad json" }, 400); }
        if (!b || typeof b.uid !== "string" || !["ok", "no", "wait"].includes(b.st)) return json({ error: "bad" }, 400);
        await env.DB.prepare("UPDATE pro SET st = ? WHERE uid = ?").bind(b.st, b.uid).run();
        return json({ ok: true });
      }
    }
  }

  // 회원 수 (공개 화면의 '변경 이력'을 회원 100명부터 보여 주는 데 써요) · 10분 캐시
  if (route === "ucount" && method === "GET") {
    const body = await cached(env, "ucount", 600e3, async () => { let n = 0; try { const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first(); n = r ? r.n : 0; } catch {} return JSON.stringify({ n }); });
    return new Response(body, { headers: { "content-type": "application/json", "cache-control": "public, max-age=300" } });
  }

  // 방문 집계: 기기별 임의 번호로 하루 1번만 (개인정보 없음)
  if (route === "hit" && method === "POST") {
    const b = await request.json().catch(() => ({}));
    const vid = String(b.vid || "");
    if (!/^[a-z0-9]{8,24}$/.test(vid)) return json({ ok: false }, 400);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS visits (day TEXT, vid TEXT, at INTEGER, PRIMARY KEY (day, vid))").run();
    await env.DB.prepare("INSERT OR IGNORE INTO visits (day, vid, at) VALUES (?, ?, ?)").bind(kday(), vid, Date.now()).run();
    return json({ ok: true });
  }
  // 순위 기록: 운영자 기기가 일주일에 한 번 동네 주거·시세 순위를 올려 두면, 모두가 "지난주 대비 ▲▼"를 볼 수 있어요
  if (route === "rksnap") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS rksnap (day TEXT PRIMARY KEY, v TEXT, at INTEGER)").run();
    if (method === "GET") {
      const r = await env.DB.prepare("SELECT day, v FROM rksnap ORDER BY day DESC LIMIT 6").all();
      return json({ s: (r.results || []).map(x => ({ day: x.day, v: JSON.parse(x.v) })) }, 200, { "cache-control": "public, max-age=1800" });
    }
    if (method === "PUT") {
      if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
      const t = await request.text(); if (t.length > 700000) return json({ error: "too big" }, 413);
      try { const o = JSON.parse(t); if (!o || typeof o !== "object" || Array.isArray(o)) throw 0; } catch { return json({ error: "bad json" }, 400); }
      const day = kday();
      await env.DB.prepare("INSERT OR REPLACE INTO rksnap (day, v, at) VALUES (?, ?, ?)").bind(day, t, Date.now()).run();
      await env.DB.prepare("DELETE FROM rksnap WHERE day NOT IN (SELECT day FROM rksnap ORDER BY day DESC LIMIT 12)").run();
      return json({ ok: 1, day });
    }
    return json({ error: "method" }, 405);
  }
  // 단지 → 역 도보 길: 카카오맵 도보 경로 API를 단지마다 한 번만 부르고 D1에 저장해 둬요 (지도에 점선으로 그려요)
  // 친구 도움 정복: 내가 못 깬 동네를 그 동네 친구에게 부탁 · 친구가 링크로 10문제를 풀어 9개 이상 맞히면 내 지도에 채워져요
  // 이름·연락처는 받지 않아요 (부탁 번호 · 동네 · 결과만)
  const HELPTRY = 3;
  if (route === "help" || route === "help/done" || route === "help/name") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS help (t TEXT PRIMARY KEY, d TEXT, at INTEGER, ok INTEGER DEFAULT 0, c INTEGER, n INTEGER, dat INTEGER, nm TEXT)").run();
    for (const col of ["nm TEXT", "tr INTEGER DEFAULT 0", "rt TEXT", "op INTEGER DEFAULT 0", "uid TEXT", "huid TEXT"]) { try { await env.DB.prepare("ALTER TABLE help ADD COLUMN " + col).run(); } catch { /* 이미 있어요 */ } }
    const NS = { "cache-control": "no-store" };
    if (route === "help" && method === "POST") {
      let b; try { b = await request.json(); } catch { return json({ error: "bad" }, 400); }
      const d = String((b && b.d) || "");
      if (!/^[가-힣0-9·.()\s]{2,20}$/.test(d)) return json({ error: "bad" }, 400);
      // 같은 곳에서 하루 10번까지
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS helpn (k TEXT PRIMARY KEY, n INTEGER)").run();
      const day = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
      const ipb = new TextEncoder().encode((request.headers.get("cf-connecting-ip") || "x") + "|help");
      const hk = day + "|" + [...new Uint8Array(await crypto.subtle.digest("SHA-256", ipb))].slice(0, 8).map(x => x.toString(16).padStart(2, "0")).join("");
      const cnt = await env.DB.prepare("SELECT n FROM helpn WHERE k = ?").bind(hk).first();
      if (cnt && cnt.n >= 10) return json({ error: "limit" }, 429, NS);
      await env.DB.prepare("INSERT INTO helpn (k, n) VALUES (?, 1) ON CONFLICT(k) DO UPDATE SET n = n + 1").bind(hk).run();
      const t = [...crypto.getRandomValues(new Uint8Array(5))].map(x => x.toString(16).padStart(2, "0")).join("");
      // 로그인한 사람이면 부탁한 사람(uid)을 남겨요: 친구가 채워 주면 알림 · 친구끼리 정복 비교에만 써요
      const ss = await session(env, request).catch(() => null), ru = ss && ss.provider !== "guest" ? ss.uid : null;
      await env.DB.prepare("INSERT INTO help (t, d, at, ok, uid) VALUES (?, ?, ?, 0, ?)").bind(t, d, Date.now(), ru).run();
      return json({ t }, 200, NS);
    }
    if (route === "help" && method === "GET") {
      const t = String(url.searchParams.get("t") || "");
      if (t) {
        if (!/^[a-f0-9]{10}$/.test(t)) return json({ error: "bad" }, 400);
        const r = await env.DB.prepare("SELECT d, ok, at FROM help WHERE t = ?").bind(t).first();
        if (!r || Date.now() - r.at > 7 * 864e5) return json({ error: "gone" }, 404, NS);
        // 친구가 링크를 열어 본 횟수 (누가 열었는지는 남기지 않아요)
        await env.DB.prepare("UPDATE help SET op = COALESCE(op, 0) + 1 WHERE t = ?").bind(t).run();
        return json({ d: r.d, ok: r.ok ? 1 : 0 }, 200, NS);
      }
      // 친구끼리 정복 비교: 내가 보낸 부탁을 채워 준 친구(fs) · 내가 도와준 부탁의 주인(fh) — 로그인한 사람끼리, 정복 동네 수만
      if (url.searchParams.has("fs") || url.searchParams.has("fh")) {
        const ss = await session(env, request).catch(() => null); if (!ss || ss.provider === "guest") return json({ s: [], h: [] }, 200, NS);
        const tk = (k) => String(url.searchParams.get(k) || "").split(",").filter((x) => /^[a-f0-9]{10}$/.test(x)).slice(0, 30);
        await env.DB.prepare("CREATE TABLE IF NOT EXISTS qcr2 (uid TEXT PRIMARY KEY, n INTEGER, lv INTEGER, d TEXT, at INTEGER)").run();
        const pick = async (L, mine, other) => { if (!L.length) return []; const R = await env.DB.prepare(`SELECT h.t t, q.n n FROM help h JOIN qcr2 q ON q.uid = h.${other} WHERE h.t IN (${L.map(() => "?").join(",")}) AND h.${mine} = ? AND h.ok = 1 AND h.${other} IS NOT NULL AND h.${other} <> ?`).bind(...L, ss.uid, ss.uid).all(); return (R.results || []).map((x) => ({ t: x.t, n: x.n || 0 })); };
        return json({ s: await pick(tk("fs"), "uid", "huid"), h: await pick(tk("fh"), "huid", "uid") }, 200, NS);
      }
      const ts = String(url.searchParams.get("ts") || "").split(",").filter(x => /^[a-f0-9]{10}$/.test(x)).slice(0, 30);
      if (!ts.length) return json({ r: [] }, 200, NS);
      const R = await env.DB.prepare(`SELECT t, ok, nm, tr, c, op FROM help WHERE t IN (${ts.map(() => "?").join(",")})`).bind(...ts).all();
      return json({ r: (R.results || []).map(x => ({ t: x.t, ok: x.ok ? 1 : 0, nm: x.nm || "", tr: x.tr || 0, op: x.op || 0, c: x.ok ? null : (x.c == null ? null : x.c) })) }, 200, NS);
    }
    if (route === "help/done" && method === "POST") {
      let b; try { b = await request.json(); } catch { return json({ error: "bad" }, 400); }
      const t = String((b && b.t) || ""), c = +b.c, n = +b.n;
      if (!/^[a-f0-9]{10}$/.test(t) || !Number.isInteger(c) || !Number.isInteger(n) || n < 5 || n > 20 || c < 0 || c > n) return json({ error: "bad" }, 400);
      const r = await env.DB.prepare("SELECT ok, at, tr, uid, d FROM help WHERE t = ?").bind(t).first();
      if (!r || Date.now() - r.at > 7 * 864e5) return json({ error: "gone" }, 404, NS);
      if (r.ok) return json({ ok: 1, tr: r.tr || 1 }, 200, NS);
      // 한 부탁에 세 번까지 도전할 수 있어요
      if ((r.tr || 0) >= HELPTRY) return json({ ok: 0, tr: r.tr, max: 1 }, 200, NS);
      const ok = c >= n - 1 ? 1 : 0, tr = (r.tr || 0) + 1;
      const hs = await session(env, request).catch(() => null), hu = hs && hs.provider !== "guest" ? hs.uid : null;
      const up = await env.DB.prepare("UPDATE help SET ok = ?, c = ?, n = ?, dat = ?, tr = ?, huid = COALESCE(huid, ?) WHERE t = ? AND ok = 0").bind(ok, c, n, Date.now(), tr, hu, t).run();
      // 채워지면 부탁한 사람에게 알림 (알림을 켠 기기만 · 한 부탁에 한 번)
      if (ok && r.uid && up.meta && up.meta.changes && (await pushOnce(env, "hd|" + t))) {
        const dn = String(r.d || "").replace(/\(.*\)/, "");
        await sendTo(env, r.uid, { t: `친구가 ${dn}${/[가-힣]$/.test(dn) && (dn.charCodeAt(dn.length - 1) - 0xac00) % 28 ? "을" : "를"} 채워 줬어요`, b: "서울 정복 지도에 금색 칸이 생겼어요", u: "/#qmap" }, "https://" + (env.CANON || "daejang.app")).catch(() => 0);
      }
      return json({ ok, tr, ...(tr >= HELPTRY && !ok ? { max: 1 } : {}) }, 200, NS);
    }
    // 도와준 친구가 이름을 남겨요 (선택 · 12자 · 통과한 부탁에만)
    if (route === "help/name" && method === "POST") {
      let b; try { b = await request.json(); } catch { return json({ error: "bad" }, 400); }
      const t = String((b && b.t) || ""), nm = String((b && b.nm) || "").replace(/[<>"'`\\]/g, "").replace(/\s+/g, " ").trim().slice(0, 12);
      if (!/^[a-f0-9]{10}$/.test(t) || !nm) return json({ error: "bad" }, 400);
      const r = await env.DB.prepare("SELECT ok FROM help WHERE t = ?").bind(t).first();
      if (!r || !r.ok) return json({ error: "no" }, 400, NS);
      await env.DB.prepare("UPDATE help SET nm = ? WHERE t = ?").bind(nm, t).run();
      return json({ ok: 1 }, 200, NS);
    }
    return json({ error: "method" }, 405);
  }
  // 학교 위치: 학교 이름(최대 3곳)을 단지 근처에서 카카오 장소(학교 분류)로 찾아 좌표를 돌려줘요 · 학교마다 한 번 찾으면 저장
  // 학교 가는 길 지도에서 핀을 찍고, /api/walk 로 실제 걷는 길을 그려요
  if (route === "sch1" && method === "GET") {
    const id = String(url.searchParams.get("id") || ""), names = String(url.searchParams.get("n") || "").split("|").filter(Boolean).slice(0, 3);
    if (!/^[A-Za-z0-9]{1,24}$/.test(id) || !names.length || !names.every((n) => /^[가-힣A-Za-z0-9·]{2,40}(초등학교|중학교|고등학교)$/.test(n))) return json({ error: "bad" }, 400);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS schll (n TEXT PRIMARY KEY, v TEXT, at INTEGER)").run();
    if (!globalThis.__LCO) { try { const t = await (await env.ASSETS.fetch(new Request("https://assets.local/data/core.js"))).text(); const i = t.indexOf("RAW=") + 4, R = JSON.parse(t.slice(i, t.indexOf(";", i))); globalThis.__LCO = Object.fromEntries(R.filter((r) => r[25]).map((r) => [r[0], [r[25], r[26]]])); } catch { globalThis.__LCO = {}; } }
    const ll = globalThis.__LCO[id], out = [];
    let miss = 0;
    for (const n of names) {
      const hit = await env.DB.prepare("SELECT v FROM schll WHERE n = ?").bind(n).first();
      if (hit) { out.push(JSON.parse(hit.v)); continue; }
      if (!env.KAKAO_REST_KEY || !ll) { out.push(null); miss = 1; continue; }
      let v = null;
      try {
        const short = n.replace(/^서울(?=.)/, "");
        const r = await fetch(`https://dapi.kakao.com/v2/local/search/keyword.json?query=${encodeURIComponent(n)}&category_group_code=SC4&x=${ll[1]}&y=${ll[0]}&radius=8000&sort=distance&size=15`, { headers: { authorization: `KakaoAK ${env.KAKAO_REST_KEY}` } });
        if (r.ok) {
          const D = ((await r.json()).documents || []).filter((d) => !/병설|유치원|분교|운동장|체육관|후문|정문/.test(d.place_name || ""));
          const pick = D.find((d) => d.place_name === n || d.place_name === short) || D.find((d) => String(d.place_name).replace(/^서울/, "").replace(/\s/g, "") === short.replace(/\s/g, ""));
          if (pick) v = [n, +(+pick.y).toFixed(6), +(+pick.x).toFixed(6)];
        } else miss = 1;
      } catch { miss = 1; }
      if (v) await env.DB.prepare("INSERT OR REPLACE INTO schll (n, v, at) VALUES (?, ?, ?)").bind(n, JSON.stringify(v), Date.now()).run();
      out.push(v);
    }
    return json({ S: out }, 200, { "cache-control": miss ? "no-store" : "public, max-age=86400" });
  }
  // 소규모 단지 이름표: 단지 목록(K-apt)엔 없지만 국토부 아파트 실거래엔 나오는 작은 단지 · 점수·순위 없이 지도에 이름만
  if (route === "small" && method === "GET") {
    const gu = String(url.searchParams.get("gu") || ""), dong = String(url.searchParams.get("dong") || "");
    if (!/^[가-힣]{2,5}구$/.test(gu) || !/^[가-힣0-9·.]{1,12}$/.test(dong)) return json({ error: "bad" }, 400);
    try {
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS smallll (key TEXT PRIMARY KEY, v TEXT, at INTEGER)").run();
      const { results } = await env.DB.prepare("SELECT u.name, MAX(u.jibun) AS jibun, SUM(u.n) AS n FROM tr_unmatched u LEFT JOIN tmap_x x ON x.key = u.gu||'|'||u.dong||'|'||u.name WHERE u.gu = ? AND u.dong = ? AND x.key IS NULL GROUP BY u.name ORDER BY n DESC LIMIT 40").bind(gu, dong).all();
      const out = []; let miss = 0, calls = 0;
      for (const r of results) {
        const key = gu + "|" + dong + "|" + r.name, hit = await env.DB.prepare("SELECT v FROM smallll WHERE key = ?").bind(key).first();
        let v = hit ? JSON.parse(hit.v) : undefined;
        if (v === undefined) {
          if (!env.KAKAO_REST_KEY || calls >= 12 || !r.jibun) { miss = 1; continue; }
          calls++; v = null;
          try {
            const q = `서울 ${gu} ${dong} ${r.jibun}`, rr = await fetch(`https://dapi.kakao.com/v2/local/search/address.json?query=${encodeURIComponent(q)}&size=1`, { headers: { authorization: `KakaoAK ${env.KAKAO_REST_KEY}` } });
            if (rr.ok) { const d = ((await rr.json()).documents || [])[0]; if (d) v = [+(+d.y).toFixed(6), +(+d.x).toFixed(6)]; } else { miss = 1; continue; }
          } catch { miss = 1; continue; }
          await env.DB.prepare("INSERT OR REPLACE INTO smallll (key, v, at) VALUES (?, ?, ?)").bind(key, JSON.stringify(v), Date.now()).run();
        }
        if (v) out.push({ n: r.name, la: v[0], ln: v[1], t: r.n || 0 });
      }
      return json({ L: out }, 200, { "cache-control": miss ? "no-store" : "public, max-age=21600" });
    } catch { return json({ L: [] }); }
  }
  // 학교 가는 길 공공 CCTV: 단지 → 학교 도보 길(있으면 저장된 카카오 길, 없으면 직선) 30m 안 카메라 대수
  if (route === "cctvway" && method === "GET") {
    const cid = String(url.searchParams.get("cid") || ""), P = s => String(url.searchParams.get(s) || "").split(",").map(Number);
    const a = P("a"), b = P("b"), ok = p => p.length === 2 && p[0] > 37.3 && p[0] < 37.75 && p[1] > 126.7 && p[1] < 127.3;
    if (!/^[A-Za-z0-9]{1,24}$/.test(cid) || !ok(a) || !ok(b)) return json({ error: "bad" }, 400);
    if (Math.hypot((a[0] - b[0]) * 111000, (a[1] - b[1]) * 88200) > 3000) return json({ n: null }, 200, { "cache-control": "public, max-age=86400" });
    try {
      const st = await cctvStatus(env); if (!st.rows) return json({ n: null }, 200, { "cache-control": "public, max-age=3600" });
      let pts = [a, b], walk = 0;
      try { const key = [cid, a.map(x => x.toFixed(4)).join(","), b.map(x => x.toFixed(4)).join(",")].join("|"), hit = await env.DB.prepare("SELECT v FROM walkr WHERE k = ?").bind(key).first(); const v = hit && JSON.parse(hit.v); if (v && Array.isArray(v.p) && v.p.length >= 2) { pts = v.p; walk = 1; } } catch { /* 직선 */ }
      const r = await cctvNear(env, pts, 30);
      return json({ n: r ? r.n : null, kid: r ? r.kid : null, walk }, 200, { "cache-control": "public, max-age=86400" });
    } catch { return json({ n: null }, 200, { "cache-control": "no-store" }); }
  }
  if (route === "cctv/st" && method === "GET") { if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403); return json(await cctvStatus(env)); }
  if (route === "walk" && method === "GET") {
    const cid = String(url.searchParams.get("cid") || ""), P = s => String(url.searchParams.get(s) || "").split(",").map(Number);
    const a = P("a"), b = P("b"), ok = p => p.length === 2 && p[0] > 37.3 && p[0] < 37.75 && p[1] > 126.7 && p[1] < 127.3;
    if (!/^[A-Za-z0-9]{1,24}$/.test(cid) || !ok(a) || !ok(b)) return json({ error: "bad" }, 400);
    const dist = Math.hypot((a[0] - b[0]) * 111000, (a[1] - b[1]) * 88200);
    if (dist > 3000) return json({ p: null }, 200, { "cache-control": "public, max-age=86400" });
    const key = [cid, a.map(x => x.toFixed(4)).join(","), b.map(x => x.toFixed(4)).join(",")].join("|");
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS walkr (k TEXT PRIMARY KEY, v TEXT, at INTEGER)").run();
    const hit = await env.DB.prepare("SELECT v FROM walkr WHERE k = ?").bind(key).first();
    const CH = { "cache-control": "public, max-age=604800" };
    if (hit) return json(JSON.parse(hit.v), 200, CH);
    if (!env.KAKAO_REST_KEY) return json({ p: null }, 200, { "cache-control": "no-store" });
    // 하루 새로 부르는 횟수 상한 (무료 쿼터 보호)
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS walkn (day TEXT PRIMARY KEY, n INTEGER)").run();
    const day = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10), cnt = await env.DB.prepare("SELECT n FROM walkn WHERE day = ?").bind(day).first();
    if (cnt && cnt.n >= 3000) return json({ p: null }, 200, { "cache-control": "no-store" });
    await env.DB.prepare("INSERT INTO walkn (day, n) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET n = n + 1").bind(day).run();
    let out = { p: null };
    try {
      const q = `start_x=${a[1]}&start_y=${a[0]}&end_x=${b[1]}&end_y=${b[0]}&route_mode=SHORTEST`;
      const r = await fetch("https://dapi.kakao.com/v2/routing/walk?" + q, { headers: { authorization: `KakaoAK ${env.KAKAO_REST_KEY}` } });
      if (!r.ok) return json({ p: null, e: r.status }, 200, { "cache-control": "no-store" });
      const d = await r.json(), rt = d && d.route;
      if (d && d.status === "OK" && rt) {
        const pts = [];
        for (const lg of rt.legs || []) for (const st of lg.steps || []) for (const xy of ((st.path || {}).points || [])) {
          const p = [+(+xy[1]).toFixed(6), +(+xy[0]).toFixed(6)], l = pts[pts.length - 1];
          if (!l || l[0] !== p[0] || l[1] !== p[1]) pts.push(p);
        }
        const pr = rt.properties || {};
        out = { p: pts.length >= 2 ? pts : null, m: Math.round(pr.totalDistance || 0), s: Math.round(pr.totalTime || 0) };
      }
    } catch { return json({ p: null }, 200, { "cache-control": "no-store" }); }
    await env.DB.prepare("INSERT OR REPLACE INTO walkr (k, v, at) VALUES (?, ?, ?)").bind(key, JSON.stringify(out), Date.now()).run();
    return json(out, 200, CH);
  }
  // 운영자 메모장: 단지 이름·위치 점검 결과처럼 어느 기기에서나 이어 보는 값 (키 하나에 JSON 한 덩어리)
  if (route === "admin/kv") {
    if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS akv (k TEXT PRIMARY KEY, v TEXT, at INTEGER)").run();
    const k = String(url.searchParams.get("k") || "");
    if (!/^[a-z0-9_-]{1,32}$/.test(k)) return json({ error: "bad key" }, 400);
    if (method === "GET") { const r = await env.DB.prepare("SELECT v, at FROM akv WHERE k = ?").bind(k).first(); return json({ v: r ? JSON.parse(r.v) : null, at: r ? r.at : 0 }, 200, { "cache-control": "no-store" }); }
    if (method === "PUT") { const t = await request.text(); if (t.length > 400000) return json({ error: "too big" }, 413); try { JSON.parse(t); } catch { return json({ error: "bad json" }, 400); } const at = Date.now(); await env.DB.prepare("INSERT INTO akv (k, v, at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at").bind(k, t, at).run(); return json({ ok: 1, at }); }
    return json({ error: "method" }, 405);
  }
  if (route === "admin/stats" && method === "GET") {
    if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
    return json(await opsStats(env), 200, { "cache-control": "no-store" });
  }
  if (route === "admin/daily" && method === "POST") {
    if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
    const S = await opsStats(env), P = S.posts;
    const n = await adminPush(env, { t: `[미리보기] 오늘 대장 아파트 · 방문 ${S.vis.today}명`, b: `새 가입 ${S.users.today} · 이야기 ${P.story[0]}·댓글 ${P.cmt[0]}·질문 ${P.ask[0]} · 투표 ${S.votes.today}`, u: "/#opsadm" });
    return json({ ok: true, sent: n });
  }

  // 인증 전문가 칼럼: 서버가 승인된 전문가인지 확인하고 저장해요 · 목록에는 본문 대신 앞부분만
  if (route === "col") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS col (id TEXT PRIMARY KEY, uid TEXT, cat TEXT, cid TEXT, ti TEXT, t TEXT, p INTEGER, at INTEGER)").run();
    // 칼럼 사진: 이미 올린 사진(iph) id만 최대 4장 붙여요
    try { await env.DB.prepare("ALTER TABLE col ADD COLUMN im TEXT").run(); } catch {}
    const imOf = (v) => JSON.stringify((Array.isArray(v) ? v : []).filter((x) => /^[a-f0-9]{20}$/.test(String(x))).slice(0, 4));
    if (method === "GET") {
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS pro (uid TEXT PRIMARY KEY, st TEXT, name TEXT, cred TEXT, no TEXT, org TEXT, intro TEXT, at INTEGER)").run();
      // 운영자 글(uid='admin')은 무료라 본문(t)까지 내려가요. 전문가 칼럼도 초기에는 무료 (환경변수 COL_PAID=1 이면 미리보기만)
      const { results } = await env.DB.prepare("SELECT c.id, c.uid, c.cat, c.cid, c.ti, CASE WHEN c.uid = 'admin' OR ?1 = 1 THEN c.t ELSE NULL END AS t, substr(c.t, 1, 90) AS pv, length(c.t) AS n, c.p, c.at, c.im FROM col c LEFT JOIN pro p ON p.uid = c.uid WHERE c.uid = 'admin' OR p.st = 'ok' ORDER BY c.at DESC LIMIT 300").bind(env.COL_PAID === "1" ? 0 : 1).all();
      return json({ L: results || [] }, 200, { "cache-control": "no-store" });
    }
    // 대리 전문가 계정으로 올리기 (운영자만 · 아직 본인 연결 전인 계정만)
    if (url.searchParams.get("by") === "proxy") {
      if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
      if (method !== "POST") return json({ error: "method" }, 405);
      let b; try { b = await request.json(); } catch { return json({ error: "bad json" }, 400); }
      const as = String(b.as || "");
      if (!/^px[a-z0-9]{4,12}$/.test(as)) return json({ error: "as" }, 400);
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS pro (uid TEXT PRIMARY KEY, st TEXT, name TEXT, cred TEXT, no TEXT, org TEXT, intro TEXT, at INTEGER)").run();
      const ok = await env.DB.prepare("SELECT uid FROM pro WHERE uid = ? AND st = 'ok'").bind(as).first();
      if (!ok) return json({ error: "not pro" }, 403);
      const CATS = ["tax", "law", "loan", "market", "sub", "rebuild"];
      const ti = String(b.ti || "").trim().slice(0, 40), t = String(b.t || "").trim().slice(0, 4000), cat = CATS.includes(b.cat) ? b.cat : "", p = [20, 30, 50].includes(+b.p) ? +b.p : 30;
      const cid = /^[A-Za-z0-9]{4,20}$/.test(b.cid || "") ? b.cid : "";
      if (ti.length < 5 || t.length < 300 || !cat) return json({ error: "fields" }, 400);
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      await env.DB.prepare("INSERT INTO col (id, uid, cat, cid, ti, t, p, at, im) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(id, as, cat, cid, ti, t, p, Date.now(), imOf(b.im)).run();
      return json({ ok: true, id });
    }
    // 운영자 글: 임장 페이지 '임장 전에 읽어볼 글' (무료, 운영자 표시)
    if (url.searchParams.get("by") === "admin") {
      if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
      if (method === "POST") {
        let b; try { b = await request.json(); } catch { return json({ error: "bad json" }, 400); }
        const ti = String(b.ti || "").trim().slice(0, 40), t = String(b.t || "").trim().slice(0, 6000), cat = ["guide", "tax", "law", "loan", "market", "sub", "rebuild"].includes(b.cat) ? b.cat : "guide";
        if (ti.length < 3 || t.length < 50) return json({ error: "fields" }, 400);
        const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
        await env.DB.prepare("INSERT INTO col (id, uid, cat, cid, ti, t, p, at) VALUES (?, 'admin', ?, '', ?, ?, 0, ?)").bind(id, cat, ti, t, Date.now()).run();
        return json({ ok: true, id });
      }
      if (method === "DELETE") { await env.DB.prepare("DELETE FROM col WHERE id = ? AND uid = 'admin'").bind(url.searchParams.get("id") || "").run(); return json({ ok: true }); }
      return json({ error: "method" }, 405);
    }
    const s = await session(env, request);
    if (!s) return json({ error: "login" }, 401);
    if (method === "POST") {
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS pro (uid TEXT PRIMARY KEY, st TEXT, name TEXT, cred TEXT, no TEXT, org TEXT, intro TEXT, at INTEGER)").run();
      const ok = await env.DB.prepare("SELECT uid FROM pro WHERE uid = ? AND st = 'ok'").bind(s.uid).first();
      if (!ok) return json({ error: "not pro" }, 403);
      let b; try { b = await request.json(); } catch { return json({ error: "bad json" }, 400); }
      const CATS = ["tax", "law", "loan", "market", "sub", "rebuild"];
      const ti = String(b.ti || "").trim().slice(0, 40), t = String(b.t || "").trim().slice(0, 4000), cat = CATS.includes(b.cat) ? b.cat : "", p = [20, 30, 50].includes(+b.p) ? +b.p : 30;
      const cid = /^[A-Za-z0-9]{4,20}$/.test(b.cid || "") ? b.cid : "";
      if (ti.length < 5 || t.length < 300 || !cat) return json({ error: "fields" }, 400);
      const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM col WHERE uid = ? AND at > ?").bind(s.uid, Date.now() - 864e5).first();
      if (n && n.n >= 5) return json({ error: "daily limit" }, 429);
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      await env.DB.prepare("INSERT INTO col (id, uid, cat, cid, ti, t, p, at, im) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(id, s.uid, cat, cid, ti, t, p, Date.now(), imOf(b.im)).run();
      return json({ ok: true, id });
    }
    if (method === "DELETE") {
      const id = url.searchParams.get("id") || "";
      await env.DB.prepare("DELETE FROM col WHERE id = ? AND uid = ?").bind(id, s.uid).run();
      return json({ ok: true });
    }
  }

  // 전문가 리포트 본문: 작성자 본인 또는 내 문서에 열람 기록(repu)이 있는 사람만
  if (route === "rep" && method === "GET") {
    const s = await session(env, request);
    if (!s) return json({ error: "login" }, 401);
    const u = url.searchParams.get("u") || "", rid = url.searchParams.get("rid") || "";
    if (!u || u.length > 80 || !/^[a-z0-9]{1,16}$/.test(rid)) return json({ error: "bad" }, 400);
    if (s.uid !== u) {
      const mineRow = await env.DB.prepare("SELECT data FROM ratings WHERE uid = ?").bind(s.uid).first();
      let ok = false;
      try { const md = JSON.parse(mineRow ? mineRow.data : "{}"); ok = !!(md && md.repu && md.repu[u + "|" + rid]); } catch {}
      if (!ok) return json({ error: "locked" }, 403);
    }
    const row = await env.DB.prepare("SELECT data FROM ratings WHERE uid = ?").bind(u).first();
    let t = null;
    try { const d = JSON.parse(row ? row.data : "{}"); const x = d && d.rep && d.rep[rid]; if (x && typeof x.t === "string") t = x.t.slice(0, 2000); } catch {}
    if (t == null) { try { const c = await env.DB.prepare("SELECT t FROM col WHERE id = ? AND uid = ?").bind(rid, u).first(); if (c) t = c.t; } catch {} }
    if (t == null) return json({ error: "gone" }, 404);
    return json({ t }, 200, { "cache-control": "private, no-store" });
  }

  // 임장 체크리스트 사진: 640px로 줄인 jpg 를 D1에 저장. 아무도 추측할 수 없는 id 로만 열려요 (내 기록·내가 공유한 리포트에서만 링크가 보임)
  // 동네 사진첩: 그 동네 주민(우리 집·우리 동네를 등록한 사람)만 올려요 · 한 사람이 동네마다 3장 · 신고 3번이면 자동으로 가려요
  // 사진은 앱에서 1080px로 줄이고(EXIF 위치 정보도 지워짐) D1에 저장해요. 별도 저장소 설정 없이 동작
  // 같이 쓰는 임장 노트: 부부(최대 2명)가 한 단지 노트를 함께 써요 · 초대 코드로 합류 · 항목마다 사람별 답(좋아요 5 · 보통 3 · 아쉬워요 1 + 한 줄 메모)
  // 좌표·동호수는 받지 않아요 · 로그인한 사람만 · 순위·점수에는 안 쓰여요
  if (route === "jn" || route.startsWith("jn/")) {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS jn (id TEXT PRIMARY KEY, cid TEXT, owner TEXT, mem TEXT, inv TEXT, at INTEGER, up INTEGER, data TEXT)").run();
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS jnph (id TEXT PRIMARY KEY, nid TEXT, k TEXT, uid TEXT, at INTEGER, img BLOB)").run();
    const s = await session(env, request), uid = s && s.provider !== "guest" ? s.uid : null;
    if (!uid) return json({ error: "login" }, 401);
    const okId = (x) => /^[a-f0-9]{16}$/.test(String(x || ""));
    const load = async (id) => { const r = await env.DB.prepare("SELECT * FROM jn WHERE id = ?").bind(id).first(); if (!r) return null; let mem = [], data = {}; try { mem = JSON.parse(r.mem || "[]"); } catch {} try { data = JSON.parse(r.data || "{}"); } catch {} return { ...r, mem, data }; };
    const out = async (n) => { const nk = {}; for (const u of n.mem) { const d = await docOf(env, u); nk[u] = String(d.nick || "").slice(0, 12); } const { results: P } = await env.DB.prepare("SELECT id, k, uid FROM jnph WHERE nid = ? ORDER BY at").bind(n.id).all(); return { id: n.id, cid: n.cid, inv: n.inv, me: uid, mem: n.mem, nk, up: n.up, data: n.data, ph: (P || []).filter((x) => n.mem.includes(x.uid)).map((x) => ({ id: x.id, k: x.k, u: x.uid })) }; };
    // 임장 사진: 노트 멤버(부부 둘)만 보고 올려요 · 질문마다 한 사람 한 장 · 노트당 20장 · 사람이 크게 나온 사진은 막아요
    // (폰에서 다시 저장해 올리니 사진 속 위치 정보는 남지 않아요)
    const okP = (x) => /^[a-f0-9]{20}$/.test(String(x || ""));
    if (route === "jn/ph" && method === "POST") {
      const id = url.searchParams.get("id"), k = String(url.searchParams.get("k") || "");
      if (!okId(id) || !/^[a-z]{1,3}\d{1,2}$/.test(k)) return json({ error: "id" }, 400);
      const n = await load(id); if (!n) return json({ error: "gone" }, 404); if (!n.mem.includes(uid)) return json({ error: "member" }, 403);
      if ((request.headers.get("content-type") || "").split(";")[0] !== "image/jpeg") return json({ error: "type" }, 415);
      const buf = await request.arrayBuffer();
      if (buf.byteLength < 1000 || buf.byteLength > 400000) return json({ error: "size" }, 413);
      // 질문마다 한 사람 3장까지 (넘으면 가장 오래된 것을 바꿔요) · 노트당 40장
      const mineK = await env.DB.prepare("SELECT id FROM jnph WHERE nid = ? AND k = ? AND uid = ? ORDER BY at").bind(id, k, uid).all();
      const mk = (mineK.results || []);
      const c = await env.DB.prepare("SELECT COUNT(*) AS n FROM jnph WHERE nid = ?").bind(id).first();
      if (c && c.n - (mk.length >= 3 ? 1 : 0) >= 40) return json({ error: "limit" }, 429);
      if ((await personCheck(env, buf)) === "block") return json({ error: "person" }, 422);
      const pid = rid(10);
      if (mk.length >= 3) await env.DB.prepare("DELETE FROM jnph WHERE id = ?").bind(mk[0].id).run();
      await env.DB.prepare("INSERT INTO jnph (id, nid, k, uid, at, img) VALUES (?, ?, ?, ?, ?, ?)").bind(pid, id, k, uid, Date.now(), buf).run();
      await env.DB.prepare("UPDATE jn SET up = ? WHERE id = ?").bind(Date.now(), id).run();
      return json({ id: pid, k, u: uid });
    }
    if (route === "jn/ph" && method === "GET") {
      const pid = url.searchParams.get("p"); if (!okP(pid)) return json({ error: "id" }, 400);
      const r = await env.DB.prepare("SELECT nid, img FROM jnph WHERE id = ?").bind(pid).first(); if (!r) return json({ error: "gone" }, 404);
      const n = await load(r.nid); if (!n || !n.mem.includes(uid)) return json({ error: "member" }, 403);
      return new Response(r.img, { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=86400" } });
    }
    // 우리 후보: 부부 둘이 함께 채우는 후보 단지 목록 (최대 20곳) · 한 번 연결하면 새 노트가 자동으로 둘이 같이 써져요
    // 둘만 봐요 · 공개 순위·주거 점수에는 전혀 안 쓰여요
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS jnb (id TEXT PRIMARY KEY, mem TEXT, inv TEXT, cids TEXT, up INTEGER)").run();
    const bMine = async (u) => { const { results } = await env.DB.prepare("SELECT * FROM jnb WHERE mem LIKE ? LIMIT 3").bind(`%"${u}"%`).all(); for (const r of results || []) { let mem = [], cids = []; try { mem = JSON.parse(r.mem); cids = JSON.parse(r.cids || "[]"); } catch {} if (mem.includes(u)) return { id: r.id, inv: r.inv, mem, cids }; } return null; };
    const bSave = (x) => env.DB.prepare("UPDATE jnb SET mem = ?, cids = ?, inv = ?, up = ? WHERE id = ?").bind(JSON.stringify(x.mem), JSON.stringify(x.cids.slice(0, 20)), x.inv, Date.now(), x.id).run();
    const bNew = async (u) => { const x = { id: rid(8), mem: [u], inv: rid(4), cids: [] }; await env.DB.prepare("INSERT INTO jnb (id, mem, inv, cids, up) VALUES (?, ?, ?, ?, ?)").bind(x.id, JSON.stringify(x.mem), x.inv, "[]", Date.now()).run(); return x; };
    const bAdd = async (u, cid) => { const x = (await bMine(u)) || (await bNew(u)); if (!x.cids.includes(cid) && x.cids.length < 20) { x.cids.push(cid); await bSave(x); } return x; };
    const okC = (c) => /^[A-Za-z0-9_-]{2,20}$/.test(String(c || ""));
    // 연결: u 를 후보판 x 에 넣고, u 가 혼자 쓰던 후보판은 합쳐요 · 혼자 쓰던 후보 노트엔 배우자를 넣어요 (같은 단지를 둘이 따로 쓰고 있으면 그대로 둬요)
    const bPair = async (x, u) => {
      if (x.mem.includes(u)) return x; if (x.mem.length >= 2) return null;
      const mine = await bMine(u); if (mine) { if (mine.mem.length >= 2) return null; for (const c of mine.cids) if (!x.cids.includes(c)) x.cids.push(c); await env.DB.prepare("DELETE FROM jnb WHERE id = ?").bind(mine.id).run(); }
      x.mem.push(u); x.inv = rid(4); await bSave(x);
      const { results } = await env.DB.prepare("SELECT id, cid, mem FROM jn WHERE mem LIKE ? OR mem LIKE ? ORDER BY up DESC LIMIT 80").bind(`%"${x.mem[0]}"%`, `%"${x.mem[1]}"%`).all();
      const by = {}; for (const r of results || []) { let mem = []; try { mem = JSON.parse(r.mem); } catch {} if (!x.cids.includes(r.cid)) continue; (by[r.cid] = by[r.cid] || []).push({ id: r.id, mem }); }
      for (const L of Object.values(by)) { if (L.length !== 1) continue; const n = L[0]; if (n.mem.length === 1 && x.mem.includes(n.mem[0])) { n.mem.push(x.mem.find((v) => v !== n.mem[0])); await env.DB.prepare("UPDATE jn SET mem = ? WHERE id = ?").bind(JSON.stringify(n.mem), n.id).run(); } }
      return x;
    };
    if (route === "jn/board" && method === "GET") {
      const x = await bMine(uid); if (!x) return json({ b: null, N: [] }, 200, { "cache-control": "private, no-store" });
      const nk = {}; for (const u of x.mem) { const d = await docOf(env, u); nk[u] = String(d.nick || "").slice(0, 12); }
      const N = [];
      if (x.cids.length) { const { results } = await env.DB.prepare(`SELECT id, cid, mem, up, data FROM jn WHERE cid IN (${x.cids.map(() => "?").join(",")}) AND mem LIKE ? ORDER BY up DESC LIMIT 100`).bind(...x.cids, `%"${uid}"%`).all();
        for (const r of results || []) { let mem = [], data = {}; try { mem = JSON.parse(r.mem); data = JSON.parse(r.data || "{}"); } catch {} if (!mem.includes(uid)) continue; const a = {}; for (const [k, v] of Object.entries(data.a || {})) { const o = {}; for (const u of mem) if (v[u] && v[u].v) o[u] = v[u].v; if (Object.keys(o).length) a[k] = o; } N.push({ id: r.id, cid: r.cid, mem, up: r.up, done: data.done || {}, a }); } }
      return json({ b: { id: x.id, inv: x.inv, mem: x.mem, nk, cids: x.cids, me: uid }, N }, 200, { "cache-control": "private, no-store" });
    }
    let b = {}; if (method === "POST") { try { b = await request.json(); } catch {} }
    if (route === "jn/board" && method === "POST") {
      if (b.op === "mk") { const x = (await bMine(uid)) || (await bNew(uid)); return json({ id: x.id, inv: x.inv }); }
      if (b.op === "many") { /* 여러 곳 한 번에 담기 (궁합 결과 등) */ const L = (Array.isArray(b.cids) ? b.cids : []).filter(okC).slice(0, 20); let x = (await bMine(uid)) || (await bNew(uid)); for (const c of L) if (!x.cids.includes(c) && x.cids.length < 20) x.cids.push(c); await bSave(x); return json({ ok: 1, n: x.cids.length }); }
      const cid = String(b.cid || ""); if (!okC(cid)) return json({ error: "cid" }, 400);
      if (b.op === "del") { const x = await bMine(uid); if (x) { x.cids = x.cids.filter((c) => c !== cid); await bSave(x); } return json({ ok: 1 }); }
      const x = await bAdd(uid, cid); if (!x.cids.includes(cid)) return json({ error: "limit" }, 429); return json({ ok: 1 });
    }
    if (route === "jn/board/join" && method === "POST") {
      const id = String(b.id || ""), inv = String(b.inv || ""); if (!okId(id)) return json({ error: "id" }, 400);
      const r = await env.DB.prepare("SELECT * FROM jnb WHERE id = ?").bind(id).first(); if (!r) return json({ error: "gone" }, 404);
      let x = { id: r.id, inv: r.inv, mem: JSON.parse(r.mem || "[]"), cids: JSON.parse(r.cids || "[]") };
      if (x.mem.includes(uid)) return json({ ok: 1 }); if (r.inv !== inv) return json({ error: "inv" }, 403);
      const mine = await bMine(uid); if (mine && mine.mem.length >= 2) return json({ error: "paired" }, 409);
      x = await bPair(x, uid); if (!x) return json({ error: "full" }, 409); return json({ ok: 1 });
    }
    if (route === "jn/board/leave" && method === "POST") {
      const x = await bMine(uid); if (!x) return json({ ok: 1 });
      const mem = x.mem.filter((u) => u !== uid);
      if (!mem.length) await env.DB.prepare("DELETE FROM jnb WHERE id = ?").bind(x.id).run(); else { x.mem = mem; x.inv = rid(4); await bSave(x); }
      return json({ ok: 1 });
    }
    // 노트를 다 썼어요: 배우자에게 알림 (노트마다 사람마다 1시간에 한 번)
    if (route === "jn/done" && method === "POST") {
      const id = String(b.id || ""); if (!okId(id)) return json({ error: "id" }, 400);
      const n = await load(id); if (!n || !n.mem.includes(uid)) return json({ error: "member" }, 403);
      const d = n.data || {}; d.done = d.done || {}; d.done[uid] = Date.now();
      await env.DB.prepare("UPDATE jn SET data = ?, up = ? WHERE id = ?").bind(JSON.stringify(d), Date.now(), id).run();
      const pt = n.mem.find((u) => u !== uid); let sent = 0;
      if (pt) { try {
        await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_log (k TEXT PRIMARY KEY, at INTEGER)").run();
        const lk = `jndone|${id}|${uid}`, last = await env.DB.prepare("SELECT at FROM push_log WHERE k = ?").bind(lk).first(), now = Date.now();
        if (!last || now - last.at > 3600e3) {
          await env.DB.prepare("INSERT INTO push_log (k, at) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at").bind(lk, now).run();
          const me = String((await docOf(env, uid)).nick || "배우자").slice(0, 12);
          let nm = ""; try { const r = await env.DB.prepare("SELECT json_extract(b, '$.kaptName') n FROM kapt WHERE id = ?").bind(n.cid).first(); if (r && r.n) nm = String(r.n).replace(/\s*아파트\s*$/, "").trim(); } catch {}
          const job = sendTo(env, pt, { t: `${me}님이 임장 노트를 다 썼어요`, b: nm ? `${nm} · 내 생각도 남겨 보세요` : "내 생각도 남겨 보세요", u: "/#jn-" + id }, new URL(request.url).origin).catch(() => 0);
          if (ctx && ctx.waitUntil) ctx.waitUntil(job); else await job; sent = 1;
        } else sent = 1;
      } catch {} }
      return json({ ok: 1, sent });
    }
    if (route === "jn/new" && method === "POST") {
      const cid = String(b.cid || ""); if (!/^[A-Za-z0-9_-]{2,20}$/.test(cid)) return json({ error: "cid" }, 400);
      // 같은 단지에 내가 낀 노트가 있으면 그걸 다시 열어요
      const { results } = await env.DB.prepare("SELECT id, mem FROM jn WHERE cid = ? AND mem LIKE ? ORDER BY up DESC LIMIT 5").bind(cid, `%"${uid}"%`).all();
      const ex = (results || []).find((r) => { try { return JSON.parse(r.mem).includes(uid); } catch { return false; } });
      // 우리 후보에 넣고, 연결된 배우자가 있으면 같이 써요 (배우자가 먼저 만든 노트가 있으면 그 노트에 들어가요)
      const bx = await bAdd(uid, cid), pt = bx.mem.length > 1 ? bx.mem.find((u) => u !== uid) : null;
      if (ex) { const n0 = await load(ex.id); if (pt && n0.mem.length < 2 && !n0.mem.includes(pt)) { n0.mem.push(pt); await env.DB.prepare("UPDATE jn SET mem = ? WHERE id = ?").bind(JSON.stringify(n0.mem), n0.id).run(); } return json(await out(n0)); }
      if (pt) { const { results: R2 } = await env.DB.prepare("SELECT id, mem FROM jn WHERE cid = ? AND mem LIKE ? ORDER BY up DESC LIMIT 5").bind(cid, `%"${pt}"%`).all();
        const pn = (R2 || []).find((r) => { try { const m = JSON.parse(r.mem); return m.length === 1 && m[0] === pt; } catch { return false; } });
        if (pn) { const n0 = await load(pn.id); n0.mem.push(uid); await env.DB.prepare("UPDATE jn SET mem = ?, up = ? WHERE id = ?").bind(JSON.stringify(n0.mem), Date.now(), n0.id).run(); return json(await out(n0)); } }
      const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM jn WHERE owner = ?").bind(uid).first();
      if (n && n.n >= 60) return json({ error: "limit" }, 429);
      const id = rid(8), inv = rid(4), now = Date.now();
      await env.DB.prepare("INSERT INTO jn (id, cid, owner, mem, inv, at, up, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, cid, uid, JSON.stringify(pt ? [uid, pt] : [uid]), inv, now, now, "{}").run();
      return json(await out(await load(id)));
    }
    if (route === "jn/mine" && method === "GET") {
      const { results } = await env.DB.prepare("SELECT id, cid, mem, up, data FROM jn WHERE mem LIKE ? ORDER BY up DESC LIMIT 40").bind(`%"${uid}"%`).all();
      const L = []; for (const r of results || []) { let mem = [], data = {}; try { mem = JSON.parse(r.mem); data = JSON.parse(r.data || "{}"); } catch {} if (!mem.includes(uid)) continue; const a = data.a || {}; let mine = 0, all = 0; for (const k in a) { all++; if (a[k][uid]) mine++; } L.push({ id: r.id, cid: r.cid, n: mem.length, up: r.up, all, mine }); }
      return json({ L }, 200, { "cache-control": "private, no-store" });
    }
    if (route === "jn" && method === "GET") {
      const id = url.searchParams.get("id"); if (!okId(id)) return json({ error: "id" }, 400);
      const n = await load(id); if (!n) return json({ error: "gone" }, 404);
      if (!n.mem.includes(uid)) return json({ error: "member", n: n.mem.length }, 403);
      return json(await out(n), 200, { "cache-control": "private, no-store" });
    }
    if (route === "jn/join" && method === "POST") {
      const id = String(b.id || ""), inv = String(b.inv || ""); if (!okId(id)) return json({ error: "id" }, 400);
      const n = await load(id); if (!n) return json({ error: "gone" }, 404);
      if (!n.mem.includes(uid)) { if (n.inv !== inv) return json({ error: "inv" }, 403); if (n.mem.length >= 2) return json({ error: "full" }, 409); n.mem.push(uid); await env.DB.prepare("UPDATE jn SET mem = ?, up = ? WHERE id = ?").bind(JSON.stringify(n.mem), Date.now(), id).run();
        // 노트 초대로 들어오면 우리 후보도 연결해요 (둘 다 아직 다른 사람과 연결 안 됐을 때만)
        try { const o = n.mem.find((u) => u !== uid); if (o) { const x = (await bMine(o)) || (await bNew(o)); if (!x.cids.includes(n.cid)) x.cids.push(n.cid); await bSave(x); const mb = await bMine(uid); if (x.mem.length < 2 && !(mb && mb.mem.length >= 2)) await bPair(x, uid); } } catch {} }
      return json(await out(n));
    }
    if (route === "jn/put" && method === "POST") {
      const id = String(b.id || ""); if (!okId(id)) return json({ error: "id" }, 400);
      const n = await load(id); if (!n) return json({ error: "gone" }, 404); if (!n.mem.includes(uid)) return json({ error: "member" }, 403);
      const d = n.data || {};
      if (b.split) { /* 나눠 쓰기: 영역 키 → 담당 uid (또는 '같이') */ const sp = {}; for (const [k, v] of Object.entries(b.split).slice(0, 20)) if (/^[a-z]{1,8}$/.test(k) && (v === "both" || n.mem.includes(v))) sp[k] = v; d.split = sp; }
      if (b.k) { const k = String(b.k); if (!/^[a-z]{1,3}\d{1,2}$/.test(k)) return json({ error: "k" }, 400); d.a = d.a || {}; d.a[k] = d.a[k] || {};
        if (b.v == null && !b.m) delete d.a[k][uid]; else d.a[k][uid] = { v: [1, 3, 5].includes(+b.v) ? +b.v : 0, m: String(b.m || "").replace(/\s+/g, " ").trim().slice(0, 300), at: Date.now() };
        if (!Object.keys(d.a[k]).length) delete d.a[k]; }
      // 임장 항목 고르기: 뺀 항목 · 더한 항목 · 직접 추가한 질문(10개까지) · 노트마다 둘이 같이 봐요
      if (b.items) { const it = b.items, okK = (k) => /^[a-z]{1,3}\d{1,2}$/.test(String(k || "")); d.items = { off: [...new Set((Array.isArray(it.off) ? it.off : []).filter(okK))].slice(0, 60), add: [...new Set((Array.isArray(it.add) ? it.add : []).filter(okK))].slice(0, 60), cus: (Array.isArray(it.cus) ? it.cus : []).filter((x) => x && /^x\d{1,2}$/.test(x.k) && String(x.l || "").trim()).slice(0, 10).map((x) => ({ k: x.k, l: String(x.l).replace(/\s+/g, " ").trim().slice(0, 40) })) }; }
      if (b.mode !== undefined) d.mode = b.mode === "split" ? "split" : "blind";
      if (b.date !== undefined) d.date = /^\d{4}-\d{2}-\d{2}$/.test(String(b.date)) ? String(b.date) : "";
      const txt = JSON.stringify(d); if (txt.length > 60000) return json({ error: "size" }, 413);
      await env.DB.prepare("UPDATE jn SET data = ?, up = ? WHERE id = ?").bind(txt, Date.now(), id).run();
      n.data = d; n.up = Date.now(); return json(await out(n));
    }
    if (route === "jn/phdel" && method === "POST") {
      const pid = String(b.p || ""); if (!okP(pid)) return json({ error: "id" }, 400);
      await env.DB.prepare("DELETE FROM jnph WHERE id = ? AND uid = ?").bind(pid, uid).run();
      return json({ ok: 1 });
    }
    if (route === "jn/leave" && method === "POST") {
      const id = String(b.id || ""); if (!okId(id)) return json({ error: "id" }, 400);
      const n = await load(id); if (!n || !n.mem.includes(uid)) return json({ ok: 1 });
      const mem = n.mem.filter((u) => u !== uid);
      await env.DB.prepare("DELETE FROM jnph WHERE nid = ? AND uid = ?").bind(id, uid).run();
      if (!mem.length) await env.DB.prepare("DELETE FROM jn WHERE id = ?").bind(id).run();
      else await env.DB.prepare("UPDATE jn SET mem = ?, owner = ?, inv = ?, up = ? WHERE id = ?").bind(JSON.stringify(mem), mem[0], rid(4), Date.now(), id).run();
      return json({ ok: 1 });
    }
    return json({ error: "route" }, 404);
  }

  if (route === "dph" || route.startsWith("dph/")) {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS dph (id TEXT PRIMARY KEY, d TEXT, uid TEXT, at INTEGER, cap TEXT, img BLOB, rp INTEGER DEFAULT 0, hid INTEGER DEFAULT 0)").run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS dph_d ON dph (d, at)").run();
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS dphr (id TEXT, uid TEXT, at INTEGER, PRIMARY KEY (id, uid))").run();
    // 운영자가 올리는 공공 사진(공공누리 등): 출처를 함께 저장해 화면에 표시해요
    try { await env.DB.prepare("ALTER TABLE dph ADD COLUMN src TEXT").run(); } catch {}
    // 올린 사람 닉네임(화면에 'OO님 사진') · 사진 본 사람 수(큰 화면으로 연 사람만, 주마다 한 사람 한 번)
    try { await env.DB.prepare("ALTER TABLE dph ADD COLUMN nk TEXT").run(); } catch {}
    // 운영자 확인: 1 괜찮음 · -1 숨김 (확인 목록에서 빠져요)
    try { await env.DB.prepare("ALTER TABLE dph ADD COLUMN ok INTEGER DEFAULT 0").run(); } catch {}
    // 단지 대표 사진: 그 단지 주민이 '대표 사진으로' 올린 사진에 단지 id(cid)를 적어요 · 운영자가 승인(rep=1)한 사진만 목록 사진이 돼요 (-1 대표로는 안 씀)
    try { await env.DB.prepare("ALTER TABLE dph ADD COLUMN cid TEXT").run(); } catch {}
    try { await env.DB.prepare("ALTER TABLE dph ADD COLUMN rep INTEGER DEFAULT 0").run(); } catch {}
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS dphv (id TEXT, vid TEXT, wk INTEGER, PRIMARY KEY (id, vid, wk))").run();
    // 좋아요: 로그인한 사람만 · 사진마다 한 사람 한 번 (댓글은 없어요)
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS dphl (id TEXT, uid TEXT, at INTEGER, PRIMARY KEY (id, uid))").run();
    // 이번 주(월요일 0시 KST부터) 좋아요 수 = 이번 주 대표 사진을 고르는 기준
    const dy0 = Math.floor((Date.now() + 9 * 3600e3) / 864e5) * 864e5 - 9 * 3600e3, W7 = 7 * 864e5, wk0 = Math.floor((Date.now() + 9 * 3600e3 - 4 * 864e5) / W7) * W7 + 4 * 864e5 - 9 * 3600e3;
    const DMAX = 3, okD = (x) => typeof x === "string" && x.length >= 2 && x.length <= 20 && /^[가-힣0-9·.()]+$/.test(x);
    const s = await session(env, request), uid = s && s.provider !== "guest" ? s.uid : null;
    if (route === "dph" && method === "GET") {
      const d = url.searchParams.get("d") || "";
      if (!okD(d)) return json({ error: "d" }, 400);
      // 전체 사진 보기: 최신순(new) · 좋아요순(lk) · 60장씩 이어 보기(off)
      const so = url.searchParams.get("sort") === "lk" ? "lk DESC, at DESC" : "at DESC", off = Math.max(0, Math.min(100000, parseInt(url.searchParams.get("off") || "0", 10) || 0));
      const { results } = await env.DB.prepare("SELECT id, uid, at, cap, src, nk, (SELECT COUNT(*) FROM dphl l WHERE l.id = dph.id) AS lk, (SELECT COUNT(*) FROM dphl l WHERE l.id = dph.id AND l.at >= ?) AS wl, (SELECT COUNT(*) FROM dphl l WHERE l.id = dph.id AND l.uid = ?) AS ml FROM dph WHERE d = ? AND hid = 0 ORDER BY " + so + " LIMIT 60 OFFSET ?").bind(wk0, uid || "-", d, off).all();
      // 오늘 대표 사진: 오늘(KST 0시부터) 좋아요가 가장 많은 사진, 없으면 전체 좋아요가 가장 많은 사진
      // 동네 대표 사진: 이번 주 좋아요가 가장 많은 주민 사진 · 이번 주에 없으면 지금까지 좋아요가 가장 많은 사진 (1개 이상)
      const top = await env.DB.prepare("SELECT id, nk, cap, (SELECT COUNT(*) FROM dphl l WHERE l.id = dph.id AND l.at >= ?) AS dl, (SELECT COUNT(*) FROM dphl l WHERE l.id = dph.id AND l.at >= ?) AS wl, (SELECT COUNT(*) FROM dphl l WHERE l.id = dph.id) AS lk FROM dph WHERE d = ? AND hid = 0 AND (src IS NULL OR src = '') ORDER BY dl DESC, lk DESC, at DESC LIMIT 1").bind(dy0, wk0, d).first();
      const cnt = await env.DB.prepare("SELECT COUNT(*) AS n FROM dph WHERE d = ? AND hid = 0").bind(d).first();
      // 예전 사진은 닉네임이 비어 있어요: 한 번 찾아서 채워 둬요
      for (const r of results || []) if (!r.nk && !r.src && r.uid && r.uid !== "admin") { const dc = await docOf(env, r.uid); r.nk = String(dc.nick || "").slice(0, 12); if (r.nk) await env.DB.prepare("UPDATE dph SET nk = ? WHERE id = ?").bind(r.nk, r.id).run(); }
      return json({ L: (results || []).map((r) => ({ id: r.id, at: r.at, cap: r.cap || "", src: r.src || "", nk: r.src ? "" : r.nk || "", lk: r.lk || 0, wl: r.wl || 0, ml: !!r.ml, mine: !!uid && r.uid === uid })), n: (cnt && cnt.n) || 0, top: top && (top.dl >= 1 || top.lk >= 1) ? { id: top.id, nk: top.nk || "", dl: top.dl || 0, wl: top.wl || 0, lk: top.lk || 0 } : null }, 200, { "cache-control": "no-store" });
    }
    // 단지 대표 사진 목록: 승인된 사진 중 단지마다 좋아요가 가장 많은 한 장 · 앱이 한 번 받아 두고 목록 사진을 로드뷰 대신 바로 보여 줘요
    if (route === "dph/reps" && method === "GET") {
      const { results } = await env.DB.prepare("SELECT id, cid, nk, (SELECT COUNT(*) FROM dphl l WHERE l.id = dph.id) AS lk, at FROM dph WHERE rep = 1 AND hid = 0 AND cid IS NOT NULL AND cid != '' ORDER BY lk ASC, at ASC LIMIT 5000").all();
      const m = {}; for (const r of results || []) m[r.cid] = { id: r.id, nk: r.nk || "" };
      return json({ m }, 200, { "cache-control": "public, max-age=300" });
    }
    // 구 안 이번 주 인기 사진: 동네 여러 곳에서 이번 주 좋아요가 많은 사진 3장 (2개 이상)
    if (route === "dph/top" && method === "GET") {
      const ds = String(url.searchParams.get("ds") || "").split(",").filter(okD).slice(0, 40);
      if (!ds.length) return json({ L: [] });
      const { results } = await env.DB.prepare(`SELECT id, d, nk, cap, (SELECT COUNT(*) FROM dphl l WHERE l.id = dph.id AND l.at >= ?) AS wl FROM dph WHERE hid = 0 AND (src IS NULL OR src = '') AND d IN (${ds.map(() => "?").join(",")}) ORDER BY wl DESC, at DESC LIMIT 3`).bind(wk0, ...ds).all();
      return json({ L: (results || []).filter((r) => r.wl >= 2).map((r) => ({ id: r.id, d: r.d, nk: r.nk || "", wl: r.wl })) }, 200, { "cache-control": "public, max-age=300" });
    }
    if (route === "dph" && method === "POST" && url.searchParams.get("src")) {
      // 운영자 전용: 출처(라이선스·작가)를 꼭 적어야 올라가요 · 주민 확인·장수 제한 없음
      if (!(await isAdmin(env, request))) return json({ error: "admin" }, 403);
      const d = url.searchParams.get("d") || "", cap = String(url.searchParams.get("cap") || "").replace(/\s+/g, " ").trim().slice(0, 30), src = String(url.searchParams.get("src") || "").replace(/\s+/g, " ").trim().slice(0, 80);
      if (!okD(d) || src.length < 4) return json({ error: "d" }, 400);
      if ((request.headers.get("content-type") || "").split(";")[0] !== "image/jpeg") return json({ error: "type" }, 415);
      const buf = await request.arrayBuffer();
      if (buf.byteLength < 1000 || buf.byteLength > 400000) return json({ error: "size" }, 413);
      const id = rid(10);
      await env.DB.prepare("INSERT INTO dph (id, d, uid, at, cap, img, src) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(id, d, "admin", Date.now(), cap, buf, src).run();
      return json({ id });
    }
    // 올리기 전 미리 확인: 캡션을 쓰기 전에 사람이 나온 사진인지 알려줘요 (저장하지 않아요)
    if (route === "dph/check" && method === "POST") {
      if (!uid) return json({ error: "login" }, 401);
      const buf = await request.arrayBuffer();
      if (buf.byteLength < 1000 || buf.byteLength > 400000) return json({ error: "size" }, 413);
      return json({ pc: await personCheck(env, buf) }, 200, { "cache-control": "no-store" });
    }
    if (route === "dph" && method === "POST") {
      if (!uid) return json({ error: "login" }, 401);
      const d = url.searchParams.get("d") || "", cap = String(url.searchParams.get("cap") || "").replace(/\s+/g, " ").trim().slice(0, 30);
      if (!okD(d)) return json({ error: "d" }, 400);
      const doc = await docOf(env, uid), cid = url.searchParams.get("cid") || "";
      // 운영자 계정은 모든 동네에 장수 제한 없이 올려요 (인물 사진 거르기는 똑같이)
      const adm = await isAdmin(env, request);
      const res = adm || (doc.dhome && doc.dhome.dong === d) || (doc.home && cid && doc.home.cid === cid);
      if (!res) return json({ error: "resident" }, 403);
      if ((request.headers.get("content-type") || "").split(";")[0] !== "image/jpeg") return json({ error: "type" }, 415);
      const buf = await request.arrayBuffer();
      if (buf.byteLength < 1000 || buf.byteLength > 400000) return json({ error: "size" }, 413);
      // 하루 3장까지 (한국 시간 자정에 다시 열려요) · 한 동네에 한 사람이 보이는 사진은 30장까지
      const day0 = Math.floor((Date.now() + 9 * 3600e3) / 864e5) * 864e5 - 9 * 3600e3;
      const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM dph WHERE d = ? AND uid = ? AND at >= ?").bind(d, uid, day0).first();
      if (!adm && n && n.n >= DMAX) return json({ error: "limit" }, 429);
      const nt = await env.DB.prepare("SELECT COUNT(*) AS n FROM dph WHERE d = ? AND uid = ? AND hid = 0").bind(d, uid).first();
      if (!adm && nt && nt.n >= 30) return json({ error: "total" }, 409);
      // 인물 사진 거르기 (Workers AI 물체 찾기): 사람이 크게 나오면 막고, 애매하면 올리되 운영자 확인 목록(rp=1)에 넣어요
      // 멀리 작게 지나가는 행인은 통과 · AI가 없거나 실패하면 그냥 올리고 신고로 걸러요
      const pc = await personCheck(env, buf);
      if (pc === "block") return json({ error: "person" }, 422);
      const id = rid(10);
      const rcid = url.searchParams.get("cp") === "1" && /^[A-Za-z0-9_-]{2,20}$/.test(cid) && (adm || (doc.home && doc.home.cid === cid)) ? cid : null;
      await env.DB.prepare("INSERT INTO dph (id, d, uid, at, cap, img, nk, rp, cid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(id, d, uid, Date.now(), cap, buf, String(doc.nick || "").slice(0, 12), pc === "review" ? 1 : 0, rcid).run();
      return json({ id });
    }
    const dwk = (t) => Math.floor((t + 9 * 36e5 - 4 * 864e5) / (7 * 864e5));
    if (route === "dph/view" && method === "POST") {
      let b = {}; try { b = await request.json(); } catch {}
      const id = String(b.id || "");
      if (!/^[a-f0-9]{20}$/.test(id)) return json({ error: "id" }, 400);
      let vid = uid ? "u" + uid : cookie(request, "pv"), setPv = null;
      if (!vid || (!uid && !/^[a-f0-9]{16}$/.test(vid))) { vid = rid(8); setPv = setCookie("pv", vid, 365 * 86400); }
      const r = await env.DB.prepare("SELECT uid FROM dph WHERE id = ? AND hid = 0").bind(id).first();
      if (r && r.uid !== uid && r.uid !== "admin") await env.DB.prepare("INSERT OR IGNORE INTO dphv (id, vid, wk) VALUES (?, ?, ?)").bind(id, String(vid).slice(0, 40), dwk(Date.now())).run();
      return json({ ok: 1 }, 200, setPv ? { "set-cookie": setPv } : {});
    }
    // 서울 풍경(공공 사진) 좋아요: id 는 'sp' + 사진 주소 해시 · 올린 사람이 없어 알림은 없어요
    if (route === "dph/like" && method === "GET") {
      const id = String(url.searchParams.get("id") || "");
      if (!/^sp[a-z0-9]{1,16}$/.test(id)) return json({ error: "id" }, 400);
      const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM dphl WHERE id = ?").bind(id).first(), m = uid ? await env.DB.prepare("SELECT 1 FROM dphl WHERE id = ? AND uid = ?").bind(id, uid).first() : null;
      return json({ lk: (n && n.n) || 0, ml: !!m }, 200, { "cache-control": "no-store" });
    }
    if (route === "dph/like" && method === "POST" && /^sp[a-z0-9]{1,16}$/.test(String(url.searchParams.get("sp") || ""))) {
      if (!uid) return json({ error: "login" }, 401);
      const id = String(url.searchParams.get("sp")); let b = {}; try { b = await request.json(); } catch {}
      if (b.on) await env.DB.prepare("INSERT OR IGNORE INTO dphl (id, uid, at) VALUES (?, ?, ?)").bind(id, uid, Date.now()).run();
      else await env.DB.prepare("DELETE FROM dphl WHERE id = ? AND uid = ?").bind(id, uid).run();
      const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM dphl WHERE id = ?").bind(id).first();
      return json({ lk: (n && n.n) || 0, ml: !!b.on });
    }
    if (route === "dph/like" && method === "POST") {
      if (!uid) return json({ error: "login" }, 401);
      let b = {}; try { b = await request.json(); } catch {}
      const id = String(b.id || ""), on = !!b.on;
      if (!/^[a-f0-9]{20}$/.test(id)) return json({ error: "id" }, 400);
      const ph = await env.DB.prepare("SELECT uid, d FROM dph WHERE id = ? AND hid = 0").bind(id).first();
      if (!ph) return json({ error: "gone" }, 404);
      if (on) {
        const r = await env.DB.prepare("INSERT OR IGNORE INTO dphl (id, uid, at) VALUES (?, ?, ?)").bind(id, uid, Date.now()).run();
        // 올린 사람에게 알림: 사진마다 3시간에 한 번만 (그사이 좋아요는 모아서 숫자로)
        if (r.meta && r.meta.changes && ph.uid && ph.uid !== uid && ph.uid !== "admin") {
          try {
            await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_log (k TEXT PRIMARY KEY, at INTEGER)").run();
            const lk = "dphl|" + id, last = await env.DB.prepare("SELECT at FROM push_log WHERE k = ?").bind(lk).first(), now = Date.now();
            if (!last || now - last.at > 3 * 3600e3) {
              await env.DB.prepare("INSERT INTO push_log (k, at) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at").bind(lk, now).run();
              const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM dphl WHERE id = ?").bind(id).first(), dn = String(ph.d || "").replace(/\(.*\)/, "");
              const job = sendTo(env, ph.uid, { t: "내 동네 사진에 좋아요가 왔어요", b: `${dn} 사진 · 좋아요 ${(n && n.n) || 1}개`, u: "/#home" }, new URL(request.url).origin).catch(() => {});
              if (ctx && ctx.waitUntil) ctx.waitUntil(job); else await job;
            }
          } catch { /* 알림 실패는 좋아요에 영향 없어요 */ }
        }
        // 오늘 동네 대표 사진이 되면 올린 사람에게 한 번 알려요 (동네·날마다 한 번)
        if (ph.uid && ph.uid !== uid && ph.uid !== "admin") {
          try {
            const tp = await env.DB.prepare("SELECT id, (SELECT COUNT(*) FROM dphl l WHERE l.id = dph.id AND l.at >= ?) AS wl FROM dph WHERE d = ? AND hid = 0 AND (src IS NULL OR src = '') ORDER BY wl DESC, at DESC LIMIT 1").bind(dy0, ph.d).first();
            if (tp && tp.id === id && tp.wl >= 2) {
              await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_log (k TEXT PRIMARY KEY, at INTEGER)").run();
              const tk = "dphtop|" + ph.d + "|d" + dy0, had = await env.DB.prepare("SELECT 1 FROM push_log WHERE k = ?").bind(tk).first();
              if (!had) {
                await env.DB.prepare("INSERT INTO push_log (k, at) VALUES (?, ?)").bind(tk, Date.now()).run();
                const dn = String(ph.d || "").replace(/\(.*\)/, "");
                const job = sendTo(env, ph.uid, { t: `내 사진이 오늘 ${dn} 대표 사진이 됐어요`, b: `오늘 좋아요 ${tp.wl}개 · 동네 화면 맨 위에 보여요`, u: "/#home" }, new URL(request.url).origin).catch(() => {});
                if (ctx && ctx.waitUntil) ctx.waitUntil(job); else await job;
              }
            }
          } catch { /* 알림 실패는 좋아요에 영향 없어요 */ }
        }
      } else await env.DB.prepare("DELETE FROM dphl WHERE id = ? AND uid = ?").bind(id, uid).run();
      const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM dphl WHERE id = ?").bind(id).first();
      return json({ lk: (n && n.n) || 0, ml: on });
    }
    if (route === "dph/mine" && method === "GET") {
      if (!uid) return json({ L: [] });
      const w = dwk(Date.now());
      const { results } = await env.DB.prepare("SELECT d.id, d.d, d.cap, (SELECT COUNT(*) FROM dphv v WHERE v.id = d.id AND v.wk = ?) AS w, (SELECT COUNT(*) FROM dphv v WHERE v.id = d.id AND v.wk = ?) AS lw, (SELECT COUNT(*) FROM dphv v WHERE v.id = d.id) AS t, (SELECT COUNT(*) FROM dphl l WHERE l.id = d.id) AS lk FROM dph d WHERE d.uid = ? AND d.hid = 0 ORDER BY d.at DESC LIMIT 20").bind(w, w - 1, uid).all();
      return json({ L: results || [], wk: w }, 200, { "cache-control": "private, no-store" });
    }
    if (route === "dph/rp" && method === "POST") {
      if (!uid) return json({ error: "login" }, 401);
      let b = {}; try { b = await request.json(); } catch {}
      const id = String(b.id || "");
      if (!/^[a-f0-9]{20}$/.test(id)) return json({ error: "id" }, 400);
      const r = await env.DB.prepare("INSERT OR IGNORE INTO dphr (id, uid, at) VALUES (?, ?, ?)").bind(id, uid, Date.now()).run();
      if (r.meta && r.meta.changes) await env.DB.prepare("UPDATE dph SET rp = rp + 1, hid = CASE WHEN rp + 1 >= 3 THEN 1 ELSE hid END WHERE id = ?").bind(id).run();
      return json({ ok: 1 });
    }
    // 미리보기 올리기: 자기 사진(d-아이디)은 올린 사람이 · 서울 풍경(s1-·s2-)과 나머지는 운영자만
    if (route === "dph/thumb" && method === "POST") {
      const k = String(url.searchParams.get("k") || "");
      if (!/^(d-[a-f0-9]{20}|s[12]-[a-f0-9]{8})$/.test(k)) return json({ error: "k" }, 400);
      const adm = await isAdmin(env, request);
      if (!adm) { if (!uid || !k.startsWith("d-")) return json({ error: "admin" }, 403); const o = await env.DB.prepare("SELECT uid FROM dph WHERE id = ?").bind(k.slice(2)).first(); if (!o || o.uid !== uid) return json({ error: "owner" }, 403); }
      if ((request.headers.get("content-type") || "").split(";")[0] !== "image/jpeg") return json({ error: "type" }, 415);
      const buf = await request.arrayBuffer();
      if (buf.byteLength < 500 || buf.byteLength > 300000) return json({ error: "size" }, 413);
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS thumb (k TEXT PRIMARY KEY, img BLOB, at INTEGER)").run();
      await env.DB.prepare("INSERT INTO thumb (k, img, at) VALUES (?, ?, ?) ON CONFLICT (k) DO UPDATE SET img = excluded.img, at = excluded.at").bind(k, buf, Date.now()).run();
      return json({ ok: 1 });
    }
    // 미리보기가 아직 없는 사진 (운영자 · 한꺼번에 만들기용)
    if (route === "dph/thumb" && method === "GET") {
      if (!(await isAdmin(env, request))) return json({ error: "admin" }, 403);
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS thumb (k TEXT PRIMARY KEY, img BLOB, at INTEGER)").run();
      const { results: D } = await env.DB.prepare("SELECT id FROM dph WHERE hid = 0 AND ('d-' || id) NOT IN (SELECT k FROM thumb) ORDER BY at DESC LIMIT 500").all();
      const { results: K } = await env.DB.prepare("SELECT k FROM thumb WHERE k LIKE 's%'").all();
      return json({ d: (D || []).map((r) => r.id), s: (K || []).map((r) => r.k) }, 200, { "cache-control": "no-store" });
    }
    // 주민 사진 확인 목록 (운영자): AI가 애매하다고 본 사진 · 신고된 사진 · 신고로 자동 숨김된 사진
    if (route === "dph/review") {
      if (!(await isAdmin(env, request))) return json({ error: "admin" }, 403);
      if (method === "GET") {
        const { results } = await env.DB.prepare("SELECT id, d, nk, cap, rp, hid, at, cid, rep, (SELECT COUNT(*) FROM dphr r WHERE r.id = dph.id) AS nr FROM dph WHERE (src IS NULL OR src = '') AND COALESCE(ok, 0) >= 0 AND (rp >= 1 OR (cid IS NOT NULL AND cid != '' AND COALESCE(rep, 0) = 0 AND COALESCE(ok, 0) = 0 AND hid = 0)) ORDER BY hid DESC, at DESC LIMIT 120").all();
        return json({ L: results || [] }, 200, { "cache-control": "no-store" });
      }
      if (method === "POST") {
        let b = {}; try { b = await request.json(); } catch {}
        const pid = String(b.id || ""), a = String(b.a || "");
        if (!/^[a-f0-9]{20}$/.test(pid)) return json({ error: "id" }, 400);
        const ck = new Request(`https://daejang.app/__cache/dph-${pid}`);
        const ct = new Request(`https://daejang.app/__cache/dth-${pid}`);
        if (a === "hide") { await env.DB.prepare("UPDATE dph SET ok = -1, hid = 1 WHERE id = ?").bind(pid).run(); try { await caches.default.delete(ck); await caches.default.delete(ct); } catch {} }
        else if (a === "del") { await env.DB.prepare("DELETE FROM dph WHERE id = ?").bind(pid).run(); try { await env.DB.prepare("DELETE FROM thumb WHERE k = ?").bind("d-" + pid).run(); } catch {} try { await caches.default.delete(ck); await caches.default.delete(ct); } catch {} }
        else if (a === "ok") await env.DB.prepare("UPDATE dph SET ok = 1, rp = 0, hid = 0 WHERE id = ?").bind(pid).run();
        else if (a === "rep") await env.DB.prepare("UPDATE dph SET ok = 1, rp = 0, hid = 0, rep = 1 WHERE id = ?").bind(pid).run();
        else if (a === "norep") await env.DB.prepare("UPDATE dph SET ok = CASE WHEN rp >= 1 THEN ok ELSE 1 END, rep = -1 WHERE id = ?").bind(pid).run();
        else return json({ error: "a" }, 400);
        return json({ ok: 1 });
      }
      return json({ error: "method" }, 405);
    }
    const id = route.slice(4);
    if (/^[a-f0-9]{20}$/.test(id)) {
      // 운영자는 숨김 사진도 볼 수 있어요 (확인 목록용 · 캐시 안 함)
      if (method === "GET" && url.searchParams.get("adm") && (await isAdmin(env, request))) {
        const r = await env.DB.prepare("SELECT img FROM dph WHERE id = ?").bind(id).first().catch(() => null);
        if (!r || !r.img) return json({ error: "not found" }, 404);
        return new Response(new Uint8Array(r.img), { headers: { "content-type": "image/jpeg", "cache-control": "no-store" } });
      }
      if (method === "GET" && url.searchParams.get("s")) {
        const tk = new Request(`https://daejang.app/__cache/dth-${id}`), th = await caches.default.match(tk).catch(() => null);
        if (th) return th;
        const hd = await env.DB.prepare("SELECT hid FROM dph WHERE id = ?").bind(id).first().catch(() => null);
        if (!hd || hd.hid) return json({ error: "not found" }, 404);
        const b = await thumbGet(env, "d-" + id);
        if (b) { const res = jpg(b, "public, max-age=2592000, immutable"); try { const pr = caches.default.put(tk, res.clone()); if (ctx && ctx.waitUntil) ctx.waitUntil(pr); else await pr; } catch {} return res; }
        const r = await env.DB.prepare("SELECT img FROM dph WHERE id = ?").bind(id).first().catch(() => null);
        if (!r || !r.img) return json({ error: "not found" }, 404);
        return jpg(new Uint8Array(r.img), "public, max-age=3600");
      }
      if (method === "GET") {
        // 사진은 지역 캐시에 두고 바로 내줘요 (DB에서 매번 꺼내면 느려요) · 숨김 처리되면 캐시도 지워요
        const ck = new Request(`https://daejang.app/__cache/dph-${id}`), hit = await caches.default.match(ck).catch(() => null);
        if (hit) return hit;
        const r = await env.DB.prepare("SELECT img, hid FROM dph WHERE id = ?").bind(id).first().catch(() => null);
        if (!r || !r.img || r.hid) return json({ error: "not found" }, 404);
        const res = new Response(new Uint8Array(r.img), { headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=86400" } });
        try { const pr = caches.default.put(ck, res.clone()); if (ctx && ctx.waitUntil) ctx.waitUntil(pr); else await pr; } catch {}
        return res;
      }
      if (method === "DELETE") { try { await caches.default.delete(new Request(`https://daejang.app/__cache/dph-${id}`)); await caches.default.delete(new Request(`https://daejang.app/__cache/dth-${id}`)); } catch {}
        if (!uid) return json({ error: "login" }, 401);
        const dr = (await isAdmin(env, request)) ? await env.DB.prepare("DELETE FROM dph WHERE id = ?").bind(id).run() : await env.DB.prepare("DELETE FROM dph WHERE id = ? AND uid = ?").bind(id, uid).run();
        if (dr.meta && dr.meta.changes) { try { await env.DB.prepare("DELETE FROM thumb WHERE k = ?").bind("d-" + id).run(); } catch {} }
        return json({ ok: 1 });
      }
    }
    return json({ error: "method" }, 405);
  }
  // 동네 사진첩 첫 칸: 서울 풍경 사진(포토코리아 · 공공누리 1유형). 하루 한 번만 API를 부르고 결과를 캐시해요
  // 동네 사진으로 저장하지 않아요. 화면에 '서울 풍경'과 출처를 함께 표시해요
  // 동네 대표 사진(주민 사진이 아직 없을 때): 동네 한가운데에서 가까운 명소의 한국관광공사 사진 · 이미지 있는 곳만 거리순 · 7일 저장
  if (route === "dongph" && method === "GET") {
    const d = String(url.searchParams.get("d") || ""), la = +url.searchParams.get("la"), lo = +url.searchParams.get("lo");
    if (!/^[가-힣0-9·.()\s]{2,20}$/.test(d) || !(la > 37.4 && la < 37.72 && lo > 126.75 && lo < 127.2)) return json({ error: "bad" }, 400);
    const ck = new Request("https://daejang.app/__cache/dongph-v1-" + encodeURIComponent(d)), hit = await caches.default.match(ck).catch(() => null);
    if (hit) return hit;
    if (!env.TOUR_KEY) return json({ p: null }, 200, { "cache-control": "public, max-age=600" });
    const key = String(env.TOUR_KEY).trim(), ek = /%[0-9A-Fa-f]{2}/.test(key) ? key : encodeURIComponent(key);
    let p = null, ok = false;
    for (const rad of [1500, 3000]) {
      const r = await fetch(`https://apis.data.go.kr/B551011/KorService2/locationBasedList2?serviceKey=${ek}&numOfRows=30&pageNo=1&MobileOS=ETC&MobileApp=daejang&_type=json&arrange=S&mapX=${lo}&mapY=${la}&radius=${rad}`).catch(() => null);
      let j = null; try { j = r ? await r.json() : null; } catch {}
      if (!(j && j.response && j.response.header && String(j.response.header.resultCode) === "0000")) break;
      ok = true;
      let it = j.response.body && j.response.body.items && j.response.body.items.item; it = Array.isArray(it) ? it : it ? [it] : [];
      // 사람이 많이 나올 만한 행사·축제, 가게(음식점·숙박·쇼핑)는 빼요
      const x = it.find((x) => x && x.firstimage && !["15", "32", "38", "39"].includes(String(x.contenttypeid)) && !/축제|행사|공연|체험|시장|카페|식당|호텔|모텔|게스트/.test(String(x.title || "")));
      if (x) { p = { t: String(x.title || "").replace(/\(.*?\)/g, "").trim().slice(0, 30), u: String(x.firstimage).replace(/^http:/, "https:"), m: Math.round(+x.dist || 0) }; break; }
    }
    const res = json({ p }, 200, { "cache-control": "public, max-age=" + (ok ? 86400 : 600) });
    if (ok) await caches.default.put(ck, new Response(JSON.stringify({ p }), { headers: { "content-type": "application/json", "cache-control": "max-age=" + 7 * 86400 } })).catch(() => {});
    return res;
  }
  if (route === "seoulph" || route === "seoulph/img") {
    const okU = (u) => { try { const x = new URL(u); return x.protocol === "https:" && /(^|\.)visitkorea\.or\.kr$/.test(x.hostname); } catch { return false; } };
    if (route === "seoulph/img") {
      const u = String(url.searchParams.get("u") || "").replace(/^http:/, "https:");
      if (!okU(u) || !/\.(jpe?g|png)$/i.test(new URL(u).pathname)) return json({ error: "u" }, 400);
      const sz = url.searchParams.get("s");
      if (sz === "1" || sz === "2") {
        const tk = new Request(`https://daejang.app/__cache/sth${sz}-${fnv(u)}`), th = await caches.default.match(tk).catch(() => null);
        if (th) return th;
        const b = await thumbGet(env, `s${sz}-${fnv(u)}`);
        if (b) { const res = jpg(b, "public, max-age=2592000, immutable"); try { const pr = caches.default.put(tk, res.clone()); if (ctx && ctx.waitUntil) ctx.waitUntil(pr); else await pr; } catch {} return res; }
      }
      // 관광공사 사진: 한 번 받은 건 지역 캐시에서 바로 (매번 관광공사 서버까지 가지 않게)
      const ck = new Request("https://daejang.app/__cache/sph-" + encodeURIComponent(u)), hit = await caches.default.match(ck).catch(() => null);
      if (hit) return sz ? new Response(hit.body, { headers: { "content-type": hit.headers.get("content-type") || "image/jpeg", "cache-control": "public, max-age=3600" } }) : hit;
      const r = await fetch(u, { cf: { cacheTtl: 604800, cacheEverything: true } }).catch(() => null);
      if (!r || !r.ok || !/^image\//.test(r.headers.get("content-type") || "")) return json({ error: "fetch" }, 502);
      const res = new Response(r.body, { headers: { "content-type": r.headers.get("content-type"), "cache-control": "public, max-age=604800, immutable" } });
      try { const pr = caches.default.put(ck, res.clone()); if (ctx && ctx.waitUntil) ctx.waitUntil(pr); else await pr; } catch {}
      return sz ? new Response(res.body, { headers: { "content-type": res.headers.get("content-type"), "cache-control": "public, max-age=3600" } }) : res;
    }
    const ck = new Request("https://daejang.app/__cache/seoulph-v2"), cache = caches.default;
    const hit = await cache.match(ck).catch(() => null);
    if (hit) return hit;
    if (!env.TOUR_KEY) return json({ L: [] }, 200, { "cache-control": "public, max-age=600" });
    const key = String(env.TOUR_KEY).trim(), ek = /%[0-9A-Fa-f]{2}/.test(key) ? key : encodeURIComponent(key);
    const seen = new Set(), L = [];
    for (const kw of ["서울 전경", "서울 야경", "서울 스카이라인", "한강 야경"]) {
      const r = await fetch(`https://apis.data.go.kr/B551011/PhotoGalleryService1/gallerySearchList1?serviceKey=${ek}&numOfRows=60&pageNo=1&MobileOS=ETC&MobileApp=daejang&arrange=A&_type=json&keyword=${encodeURIComponent(kw)}`).catch(() => null);
      if (!r) continue;
      let j = null; try { j = await r.json(); } catch {}
      let it = j && j.response && j.response.body && j.response.body.items && j.response.body.items.item; if (!it) continue; if (!Array.isArray(it)) it = [it];
      for (const x of it) {
        const u = String((x && x.galWebImageUrl) || "").replace(/^http:/, "https:");
        if (!okU(u) || seen.has(u)) continue;
        if (!/서울/.test(String(x.galTitle || "") + String(x.galPhotographyLocation || "") + String(x.galSearchKeyword || ""))) continue;
        // 동네 사진첩엔 인물 사진을 넣지 않아요: 사람이 많이 나올 만한 거리·골목·시장·축제 사진은 빼고 전경·야경 위주로
        if (/거리|골목|길|시장|축제|행사|공연|체험|사람|인파|시민|관광객|카페|맛집|한옥마을|북촌|익선|인사동|명동|홍대|이태원/.test(String(x.galTitle || "") + " " + String(x.galSearchKeyword || ""))) continue;
        seen.add(u); L.push({ t: String(x.galTitle || "").slice(0, 40), u, by: String(x.galPhotographer || "").slice(0, 30) });
      }
    }
    const res = json({ L: L.slice(0, 120) }, 200, { "cache-control": "public, max-age=" + (L.length ? 86400 : 600) });
    if (L.length) await cache.put(ck, res.clone()).catch(() => {});
    return res;
  }
  // 운영자 전용: 한국관광공사 포토코리아(공공누리 1유형) 사진 검색 · 키는 Cloudflare 비밀값 TOUR_KEY 에만 있어요
  // 자동으로 올리지 않아요. 운영자가 후보를 보고 골라서 기존 '사진 올리기'(출처 필수)로 올려요
  if (route === "tourph" || route === "tourph/img") {
    if (!(await isAdmin(env, request))) return json({ error: "admin" }, 403);
    if (!env.TOUR_KEY) return json({ error: "nokey" }, 503);
    const okU = (u) => { try { const x = new URL(u); return /(^|\.)visitkorea\.or\.kr$/.test(x.hostname); } catch { return false; } };
    if (route === "tourph/img") {
      const u = String(url.searchParams.get("u") || "").replace(/^http:/, "https:");
      if (!okU(u)) return json({ error: "u" }, 400);
      const r = await fetch(u, { cf: { cacheTtl: 86400 } }).catch(() => null);
      if (!r || !r.ok) return json({ error: "fetch" }, 502);
      const ct = r.headers.get("content-type") || "image/jpeg";
      if (!/^image\//.test(ct)) return json({ error: "type" }, 415);
      return new Response(r.body, { headers: { "content-type": ct, "cache-control": "private, max-age=3600" } });
    }
    const q = String(url.searchParams.get("q") || "").trim().slice(0, 30);
    if (q.length < 2) return json({ error: "q" }, 400);
    const pg = Math.max(1, Math.min(20, parseInt(url.searchParams.get("p") || "1", 10) || 1));
    const key = String(env.TOUR_KEY).trim(), ek = /%[0-9A-Fa-f]{2}/.test(key) ? key : encodeURIComponent(key);
    const api = `https://apis.data.go.kr/B551011/PhotoGalleryService1/gallerySearchList1?serviceKey=${ek}&numOfRows=30&pageNo=${pg}&MobileOS=ETC&MobileApp=daejang&arrange=A&_type=json&keyword=${encodeURIComponent(q)}`;
    const r = await fetch(api).catch(() => null);
    if (!r) return json({ error: "fetch" }, 502);
    const txt = await r.text();
    let j = null; try { j = JSON.parse(txt); } catch {}
    if (!j) return json({ error: "api", msg: (txt.match(/<returnAuthMsg>([^<]+)/) || txt.match(/<errMsg>([^<]+)/) || [])[1] || txt.slice(0, 120) }, 502);
    const body = j.response && j.response.body, hd = j.response && j.response.header;
    if (hd && hd.resultCode && hd.resultCode !== "0000") return json({ error: "api", msg: hd.resultMsg || hd.resultCode }, 502);
    let it = body && body.items && body.items.item; if (!it) it = []; if (!Array.isArray(it)) it = [it];
    const L = it.filter((x) => x && x.galWebImageUrl && okU(x.galWebImageUrl)).map((x) => ({
      t: String(x.galTitle || "").slice(0, 60), u: String(x.galWebImageUrl).replace(/^http:/, "https:"),
      loc: String(x.galPhotographyLocation || "").slice(0, 60), by: String(x.galPhotographer || "").slice(0, 30),
      mon: String(x.galPhotographyMonth || ""), kw: String(x.galSearchKeyword || "").slice(0, 120),
    }));
    return json({ L, n: (body && body.totalCount) || L.length, p: pg }, 200, { "cache-control": "private, no-store" });
  }
  if (route === "iph" && method === "POST") {
    const s = await session(env, request);
    if (!s) return json({ error: "login" }, 401);
    const cid = url.searchParams.get("cid") || "";
    if (!/^[A-Za-z0-9]{4,20}$/.test(cid)) return json({ error: "bad id" }, 400);
    if ((request.headers.get("content-type") || "").split(";")[0] !== "image/jpeg") return json({ error: "type" }, 415);
    const buf = await request.arrayBuffer();
    if (buf.byteLength < 1000 || buf.byteLength > 220000) return json({ error: "size" }, 413);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS iph (id TEXT PRIMARY KEY, uid TEXT, cid TEXT, at INTEGER, img BLOB)").run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS iph_u ON iph (uid, at)").run();
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM iph WHERE uid = ? AND at > ?").bind(s.uid, Date.now() - 864e5).first();
    if (n && n.n >= 60) return json({ error: "daily limit" }, 429);
    const id = rid(10);
    await env.DB.prepare("INSERT INTO iph (id, uid, cid, at, img) VALUES (?, ?, ?, ?, ?)").bind(id, s.uid, cid, Date.now(), buf).run();
    return json({ id });
  }
  if (route.startsWith("iph/")) {
    const id = route.slice(4);
    if (!/^[a-f0-9]{20}$/.test(id)) return json({ error: "not found" }, 404);
    if (method === "GET") {
      const r = await env.DB.prepare("SELECT img FROM iph WHERE id = ?").bind(id).first().catch(() => null);
      if (!r || !r.img) return json({ error: "not found" }, 404);
      return new Response(new Uint8Array(r.img), { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=31536000, immutable" } });
    }
    if (method === "DELETE") {
      const s = await session(env, request);
      if (!s) return json({ error: "login" }, 401);
      await env.DB.prepare("DELETE FROM iph WHERE id = ? AND uid = ?").bind(id, s.uid).run();
      return json({ ok: true });
    }
  }

  // 정문 인증 사진: 기록당 1장, 작게(640px) 줄여 D1에 저장. 별도 저장소 설정 없이 동작
  if (route === "gate" && method === "POST") {
    const s = await session(env, request);
    if (!s) return json({ error: "login" }, 401);
    const cid = url.searchParams.get("cid") || "", d = Math.round(+url.searchParams.get("d") || 0);
    if (!/^[A-Za-z0-9]{4,20}$/.test(cid)) return json({ error: "bad id" }, 400);
    if ((request.headers.get("content-type") || "").split(";")[0] !== "image/jpeg") return json({ error: "type" }, 415);
    const buf = await request.arrayBuffer();
    if (buf.byteLength < 1000 || buf.byteLength > 200000) return json({ error: "size" }, 413);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS gate (id TEXT PRIMARY KEY, uid TEXT, cid TEXT, at INTEGER, d INTEGER, img BLOB)").run();
    const day = Date.now() - 864e5;
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM gate WHERE uid = ? AND at > ?").bind(s.uid, day).first();
    if (n && n.n >= 20) return json({ error: "daily limit" }, 429);
    const id = Date.now().toString(36) + rid(4);
    await env.DB.prepare("INSERT INTO gate (id, uid, cid, at, d, img) VALUES (?, ?, ?, ?, ?, ?)").bind(id, s.uid, cid, Date.now(), d, buf).run();
    return json({ id });
  }
  if (route.startsWith("gate/") && method === "GET") {
    const id = route.slice(5);
    if (!/^[a-z0-9]{8,24}$/.test(id)) return json({ error: "not found" }, 404);
    const r = await env.DB.prepare("SELECT img FROM gate WHERE id = ?").bind(id).first();
    if (!r || !r.img) return json({ error: "not found" }, 404);
    return new Response(new Uint8Array(r.img), { headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=31536000, immutable" } });
  }


  // 의견 받기 (어디가 좋아?) — 만든 사람은 로그인, 투표는 링크만 있으면 누구나
  if (route === "poll" || route === "polls" || route.startsWith("poll/")) {
    await ensurePoll(env);
    if (route === "poll" && method === "POST") {
      const s = await session(env, request);
      if (!s) return json({ error: "login" }, 401);
      let d;
      try { d = await request.json(); } catch { return json({ error: "bad json" }, 400); }
      const p = cleanPoll(d);
      if (!p) return json({ error: "bad poll" }, 400);
      const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM polls WHERE uid = ? AND at > ?").bind(s.uid, Date.now() - 864e5).first();
      if (n && n.n >= 20) return json({ error: "daily limit" }, 429);
      // 화면에서 미리 만든 id(10자리 16진수)를 쓰면 공유 창을 바로 띄울 수 있어요 · 겹치면 새로 만들어요
      let id = typeof d.id === "string" && /^[a-f0-9]{10}$/.test(d.id) ? d.id : rid(5);
      if (await env.DB.prepare("SELECT 1 FROM polls WHERE id = ?").bind(id).first()) id = rid(5);
      await env.DB.prepare("INSERT INTO polls (id, uid, data, at) VALUES (?, ?, ?, ?)").bind(id, s.uid, JSON.stringify(p), Date.now()).run();
      return json({ id });
    }
    if (route === "polls" && method === "GET") {
      const s = await session(env, request);
      if (!s) return json({ polls: [] });
      const { results } = await env.DB.prepare(
        "SELECT p.id, p.data, p.at, (SELECT COUNT(*) FROM poll_votes v WHERE v.pid = p.id) AS n FROM polls p WHERE p.uid = ? ORDER BY p.at DESC LIMIT 30"
      ).bind(s.uid).all();
      // 선택지별 표 수 (보낸 맞대결 목록에서 스코어로 보여줘요)
      const ids = results.map((r) => r.id), tally = {};
      if (ids.length) {
        const q = await env.DB.prepare(`SELECT pid, pick, COUNT(*) AS n FROM poll_votes WHERE pid IN (${ids.map(() => "?").join(",")}) GROUP BY pid, pick`).bind(...ids).all();
        for (const r of q.results || []) (tally[r.pid] = tally[r.pid] || {})[r.pick] = r.n;
      }
      return json({ polls: results.map((r) => ({ id: r.id, at: r.at, n: r.n, t: tally[r.id] || {}, ...JSON.parse(r.data) })) }, 200, { "cache-control": "no-store" });
    }
    const pm = route.match(/^poll\/([a-f0-9]{10})(\/vote)?$/);
    if (!pm) return json({ error: "not found" }, 404);
    const pid = pm[1], row = await env.DB.prepare("SELECT uid, data, at FROM polls WHERE id = ?").bind(pid).first();
    if (!row) return json({ error: "not found" }, 404);
    const s = await session(env, request), owner = !!(s && s.uid === row.uid);
    let vid = cookie(request, "pv"), setPv = null;
    if (!vid || !/^[a-f0-9]{16}$/.test(vid)) { vid = rid(8); setPv = setCookie("pv", vid, 365 * 86400); }
    const hdr = setPv ? { "set-cookie": setPv, "cache-control": "no-store" } : { "cache-control": "no-store" };
    if (!pm[2] && method === "GET") {
      const { results } = await env.DB.prepare("SELECT vid, pick, name, msg, at FROM poll_votes WHERE pid = ? ORDER BY at DESC LIMIT 300").bind(pid).all();
      const votes = results.map((r) => ({ pick: r.pick, name: r.name, msg: r.msg, at: r.at, mine: r.vid === vid }));
      return json({ id: pid, at: row.at, owner, ...JSON.parse(row.data), votes }, 200, hdr);
    }
    if (!pm[2] && method === "DELETE") {
      if (!owner) return json({ error: "owner only" }, 403);
      await env.DB.prepare("DELETE FROM poll_votes WHERE pid = ?").bind(pid).run();
      await env.DB.prepare("DELETE FROM polls WHERE id = ?").bind(pid).run();
      return json({ ok: true });
    }
    if (pm[2] && method === "POST") {
      if (owner) return json({ error: "owner" }, 400);
      let d;
      try { d = await request.json(); } catch { return json({ error: "bad json" }, 400); }
      const p = JSON.parse(row.data), pick = String(d.pick || "");
      if (!p.ids.includes(pick)) return json({ error: "pick" }, 400);
      const cnt = await env.DB.prepare("SELECT COUNT(*) AS n FROM poll_votes WHERE pid = ?").bind(pid).first();
      if (cnt && cnt.n >= 300) return json({ error: "full" }, 429);
      const name = txt(d.name, 10), msg = txt(d.msg, 80);
      await env.DB.prepare("INSERT INTO poll_votes (pid, vid, pick, name, msg, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(pid, vid) DO UPDATE SET pick=excluded.pick, name=excluded.name, msg=excluded.msg, at=excluded.at")
        .bind(pid, vid, pick, name, msg, Date.now()).run();
      // 링크 주인에게 알림: 같은 맞대결은 1시간에 한 번만 (그사이 표는 모아서 스코어로)
      try {
        await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_log (k TEXT PRIMARY KEY, at INTEGER)").run();
        const lk = "poll|" + pid, last = await env.DB.prepare("SELECT at FROM push_log WHERE k = ?").bind(lk).first(), now = Date.now();
        if (!last || now - last.at > 3600e3) {
          await env.DB.prepare("INSERT INTO push_log (k, at) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at").bind(lk, now).run();
          const { results: tr } = await env.DB.prepare("SELECT pick, COUNT(*) AS n FROM poll_votes WHERE pid = ? GROUP BY pick").bind(pid).all();
          const T = Object.fromEntries((tr || []).map((r) => [r.pick, r.n])), nm = (k) => String((p.o && p.o[k] && p.o[k].n) || k).slice(0, 14);
          const tot = Object.values(T).reduce((a, b) => a + b, 0);
          const body = p.ids.length === 2 ? `${nm(p.ids[0])} ${T[p.ids[0]] || 0} : ${T[p.ids[1]] || 0} ${nm(p.ids[1])}` : `지금까지 ${tot}명이 골랐어요`;
          const job = sendTo(env, row.uid, { t: name ? `${name}님이 맞대결에 답했어요` : "친구가 맞대결에 답했어요", b: body, u: "/#poll-" + pid }, new URL(request.url).origin).catch(() => {});
          if (ctx && ctx.waitUntil) ctx.waitUntil(job); else await job;
        }
      } catch (e) { /* 알림 실패는 투표에 영향 없어요 */ }
      return json({ ok: true }, 200, hdr);
    }
    return json({ error: "not found" }, 404);
  }


  // 실거래 자동 수집 결과 (앱이 받아 감) · 30분 캐시
  // 생활 편의: 단지 좌표 주변의 대형마트(가장 가까운 거리)·병의원(500m 안 개수)·공원(가장 가까운 거리)
  // 좌표는 앱이 갖고 있어서, 운영자 화면이 10곳씩 보내면 서버가 카카오 장소 검색으로 세어 저장해요
  // 슬세권 가는 길 한 단지: 이름·좌표가 아직 없으면 그 자리에서 카카오로 모아 저장하고 돌려줘요 (단지를 처음 펼친 사람이 기다리지 않게)
  // 좌표는 앱 데이터(core.js)에서 읽어요 · 한 번 모으면 저장돼서 단지마다 한 번만 조회해요
  if (route === "life1" && method === "GET") {
    const id = String(url.searchParams.get("id") || "");
    if (!/^A\d{6,12}$/.test(id)) return json({ error: "id" }, 400);
    const read = async () => { try { const r = await env.DB.prepare("SELECT mt, hp, pk, cc, cn, x2, v FROM life WHERE id = ?").bind(id).first(); if (r && r.v === 3 && r.x2) return [r.mt, r.hp, r.pk, r.cc ?? null, r.cn ?? null, JSON.parse(r.x2)]; } catch {} return null; };
    let got = await read();
    // 가장 가까운 어린이집·유치원 이름(c)이 없는 예전 기록이면 한 번 다시 모아요
    if (got && got[5] && !(got[5].mv >= 2)) got = null; // mv 2: 대형마트에서 동네 슈퍼를 뺀 뒤 다시 모은 기록
    if (!got && env.KAKAO_REST_KEY && env.ADMIN_KEY) {
      if (!globalThis.__LCO) { try { const t = await (await env.ASSETS.fetch(new Request("https://assets.local/data/core.js"))).text(); const i = t.indexOf("RAW=") + 4, R = JSON.parse(t.slice(i, t.indexOf(";", i))); globalThis.__LCO = Object.fromEntries(R.filter((r) => r[25]).map((r) => [r[0], [r[25], r[26]]])); } catch { globalThis.__LCO = {}; } }
      const ll = globalThis.__LCO[id];
      if (ll) { try { await handleApi({ request: new Request("https://daejang.app/api/life", { method: "POST", headers: { "content-type": "application/json", "x-admin-key": env.ADMIN_KEY }, body: JSON.stringify({ list: [{ id, lat: ll[0], lng: ll[1] }] }) }), env, params: { route: ["life"] }, ctx }); } catch {} got = await read(); }
    }
    return json({ L: got }, 200, { "cache-control": got && got[5] && got[5].mv >= 2 ? "public, max-age=3600" : "no-store" });
  }
  // 교통 칸의 '병의원·공원'에 보여 줄 이름난 곳 하나씩: 5km 안 대학병원(없으면 종합병원) · 4km 안 서울 대표 공원
  // 공원 목록만 정해 두고 위치는 카카오에서 찾아 저장해요 · 단지마다 한 번만 조회해요
  if (route === "near1" && method === "GET") {
    const id = String(url.searchParams.get("id") || "");
    if (!/^A\d{6,12}$/.test(id)) return json({ error: "id" }, 400);
    const OK = { "cache-control": "public, max-age=86400" }, NO = { "cache-control": "no-store" };
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS near1 (id TEXT PRIMARY KEY, v TEXT, at INTEGER)").run();
    const hit = await env.DB.prepare("SELECT v FROM near1 WHERE id = ?").bind(id).first();
    if (hit) return json(JSON.parse(hit.v), 200, OK);
    if (!env.KAKAO_REST_KEY) return json({}, 200, NO);
    if (!globalThis.__LCO) { try { const t = await (await env.ASSETS.fetch(new Request("https://assets.local/data/core.js"))).text(); const i = t.indexOf("RAW=") + 4, R = JSON.parse(t.slice(i, t.indexOf(";", i))); globalThis.__LCO = Object.fromEntries(R.filter((r) => r[25]).map((r) => [r[0], [r[25], r[26]]])); } catch { return json({}, 200, NO); } }
    const ll = globalThis.__LCO[id];
    if (!ll) return json({}, 200, NO);
    try {
      const get = async (q) => { const r = await fetch("https://dapi.kakao.com/v2/local/search/keyword.json?" + q, { headers: { authorization: `KakaoAK ${env.KAKAO_REST_KEY}` } }); if (!r.ok) throw new Error("kakao " + r.status); return (await r.json()).documents || []; };
      const dist = (la, ln) => Math.round(Math.hypot((la - ll[0]) * 111000, (ln - ll[1]) * 88200));
      const hosp = async (w) => (await get(`query=${encodeURIComponent(w)}&category_group_code=HP8&x=${ll[1]}&y=${ll[0]}&radius=5000&sort=distance&size=15`)).find((d) => new RegExp(w).test(d.category_name || "") && /(병원|의료원|메디컬센터)$/.test(d.place_name || "") && !/장례|동물|치과|한방|요양|정신|암병원|안과병원|어린이병원/.test(d.place_name));
      const h = (await hosp("대학병원")) || (await hosp("종합병원"));
      let row = await env.DB.prepare("SELECT v FROM near1 WHERE id = '_parks'").first(), PK = row ? JSON.parse(row.v) : null;
      if (!PK) {
        const N = ["서울숲", "올림픽공원", "월드컵공원", "여의도공원", "보라매공원", "북서울꿈의숲", "서울어린이대공원", "남산공원", "용산가족공원", "매헌시민의숲", "선유도공원", "서울식물원", "경의선숲길", "낙산공원", "도산공원", "석촌호수", "천호공원", "푸른수목원", "서서울호수공원", "중랑캠핑숲", "경춘선숲길", "용마폭포공원", "서대문독립공원", "효창공원", "여의도한강공원", "뚝섬한강공원", "반포한강공원", "망원한강공원", "잠실한강공원", "이촌한강공원", "잠원한강공원", "광나루한강공원", "난지한강공원", "양화한강공원", "강서한강공원"];
        const sq = (x) => String(x || "").replace(/\s/g, "");
        PK = (await Promise.all(N.map(async (n) => { const d = (await get(`query=${encodeURIComponent(n)}&rect=126.75,37.41,127.2,37.71&size=5`)).find((d) => sq(d.place_name) === n); return d ? [n, +(+d.y).toFixed(6), +(+d.x).toFixed(6)] : null; }))).filter(Boolean);
        if (PK.length >= 20) await env.DB.prepare("INSERT OR REPLACE INTO near1 (id, v, at) VALUES ('_parks', ?, ?)").bind(JSON.stringify(PK), Date.now()).run();
      }
      const pk = PK.map((x) => [x[0], dist(x[1], x[2])]).filter((x) => x[1] <= 4000).sort((x, y) => x[1] - y[1])[0] || null;
      const out = { h: h ? [String(h.place_name).slice(0, 30), +h.distance] : null, p: pk };
      if (PK.length >= 20) await env.DB.prepare("INSERT OR REPLACE INTO near1 (id, v, at) VALUES (?, ?, ?)").bind(id, JSON.stringify(out), Date.now()).run();
      return json(out, 200, PK.length >= 20 ? OK : NO);
    } catch { return json({}, 200, NO); }
  }
  if (route === "life") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS life (id TEXT PRIMARY KEY, mt INTEGER, hp INTEGER, pk INTEGER, at INTEGER)").run();
    // 어린이집·유치원(카카오 분류 PS3): cc = 500m 안 개수, cn = 가장 가까운 곳까지 m (1km 안에 없으면 1000)
    try { await env.DB.prepare("ALTER TABLE life ADD COLUMN cc INTEGER").run(); } catch {}
    try { await env.DB.prepare("ALTER TABLE life ADD COLUMN cn INTEGER").run(); } catch {}
    // 슬세권 가는 길: 마트·공원 이름, 하천·산책로(청계천 같은 곳) 거리·이름, 1km 안 소아과 수 · v=2면 새로 모은 것
    // 슬세권 가는 길(v=3): 곳마다 [이름, 거리m, 위도, 경도] · m 대형마트 · p 공원 · r 하천·산책로 · s 스타벅스 · b 백화점·쇼핑몰
    for (const col of ["x2 TEXT", "v INTEGER"]) { try { await env.DB.prepare("ALTER TABLE life ADD COLUMN " + col).run(); } catch {} }
    if (method === "GET") return new Response(await cached(env, "life", 600e3, async () => { const { results } = await env.DB.prepare("SELECT id, mt, hp, pk, cc, cn, x2, v FROM life").all(); const o = {}; for (const r of results) { let x = null; if (r.v === 3 && r.x2) { try { x = JSON.parse(r.x2); } catch {} } o[r.id] = [r.mt, r.hp, r.pk, r.cc ?? null, r.cn ?? null, x]; } return JSON.stringify(o); }), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=300" } });
    if (method === "POST") {
      if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
      if (!env.KAKAO_REST_KEY) return json({ error: "KAKAO_REST_KEY 없음" }, 500);
      const b = await request.json().catch(() => ({}));
      const L = (Array.isArray(b.list) ? b.list : []).filter((x) => /^A\d{6,12}$/.test(x.id || "") && isFinite(x.lat) && isFinite(x.lng)).slice(0, 10);
      const H = { headers: { authorization: `KakaoAK ${env.KAKAO_REST_KEY}` } }, K = "https://dapi.kakao.com/v2/local/search/";
      const get = async (u) => { const r = await fetch(K + u, H); if (!r.ok) throw new Error("kakao " + r.status); return r.json(); };
      const done = [], errs = [], rows = [];
      for (const x of L) {
        try {
          const xy = `x=${x.lng}&y=${x.lat}`;
          const [m, h, p, c1, c5, rvq, sbq, bq, mq] = await Promise.all([
            get(`category.json?category_group_code=MT1&${xy}&radius=3000&sort=distance&size=15`),
            get(`category.json?category_group_code=HP8&${xy}&radius=500&size=1`),
            get(`keyword.json?query=${encodeURIComponent("공원")}&${xy}&radius=2000&sort=distance&size=15`),
            get(`category.json?category_group_code=PS3&${xy}&radius=1000&sort=distance&size=15`),
            get(`category.json?category_group_code=PS3&${xy}&radius=500&size=1`),
            get(`category.json?category_group_code=AT4&${xy}&radius=2000&sort=distance&size=15`),
            get(`keyword.json?query=${encodeURIComponent("스타벅스")}&${xy}&radius=2000&sort=distance&size=1`),
            get(`keyword.json?query=${encodeURIComponent("백화점")}&${xy}&radius=3000&sort=distance&size=10`),
            get(`keyword.json?query=${encodeURIComponent("대형마트")}&${xy}&radius=3000&sort=distance&size=15`),
          ]);
          // 카카오 MT1(대형마트) 묶음에는 GS더프레시·이마트에브리데이 같은 동네 슈퍼도 섞여 있어요 → 분류가 '대형마트'인 곳만 (창고형 포함)
          const isMart = (d) => /대형마트/.test(d.category_name || "") && !/슈퍼|에브리데이|익스프레스|노브랜드|주차|식당|카페/.test((d.place_name || "") + " " + (d.category_name || "").replace(/대형마트/g, ""));
          const md = [...(m.documents || []), ...(mq.documents || [])].filter(isMart).sort((a, b) => +a.distance - +b.distance)[0] || null;
          // 단지 안 어린이집: 단지 좌표의 도로명주소(도로명 + 건물 본번)와 같은 주소에 있는 어린이집을 단지 안으로 봐요
          let ca = null;
          try { const r = await fetch(`https://dapi.kakao.com/v2/local/geo/coord2address.json?${xy}`, H); if (r.ok) { const j = await r.json(), ra = j.documents && j.documents[0] && j.documents[0].road_address; if (ra && ra.road_name && ra.main_building_no) ca = [ra.road_name, String(ra.main_building_no)]; } } catch (e) {}
          const inC = (d) => { if (!ca) return 0; const a = String(d.road_address_name || ""); const i = a.indexOf(ca[0] + " " + ca[1]); if (i < 0) return 0; const nx = a.charAt(i + ca[0].length + 1 + ca[1].length); return nx === "" || nx === " " || nx === "(" ? 1 : 0; };
          // 하천·산책로: 청계천·중랑천·한강공원 같은 곳 (관광명소 중 하천·산책로·호수로 분류된 곳만)
          const rd = (rvq.documents || []).find((d) => /하천|산책로|호수|저수지|강변|둘레길/.test(d.category_name || "") || /(천|한강|천변)(\s|$)/.test(d.place_name || ""));
          const P = (d) => d ? [String(d.place_name).slice(0, 30), +d.distance, +(+d.y).toFixed(6), +(+d.x).toFixed(6)] : null;
          const sb = (sbq.documents || []).find((d) => /스타벅스/.test(d.place_name || ""));
          const bd = (bq.documents || []).find((d) => /백화점|쇼핑몰|복합쇼핑/.test(d.category_name || "") && !/주차|매장|식당|카페/.test(d.category_name || ""));
          const cn = c1.documents && c1.documents[0] ? +c1.documents[0].distance : 1000, cc = c5.meta ? +c5.meta.total_count || 0 : 0;
          const mt = md ? +md.distance : 3000;
          const hp = h.meta ? +h.meta.total_count || 0 : 0;
          const pd = (p.documents || []).find((d) => /공원/.test(d.category_name || "") && !/주차|테마파크|놀이공원|묘지|공원묘원/.test(d.category_name + d.place_name));
          const pk = pd ? +pd.distance : 2000;
          const x2 = JSON.stringify({ mv: 2, m: P(md), p: P(pd), r: P(rd), s: P(sb), b: P(bd), c: P(c1.documents && c1.documents[0]), cs: (c1.documents || []).slice(0, 15).map((d) => [String(d.place_name).slice(0, 30), +d.distance, inC(d)]), ca: ca ? ca.join(" ") : null });
          rows.push(env.DB.prepare("INSERT INTO life (id, mt, hp, pk, cc, cn, x2, v, at) VALUES (?, ?, ?, ?, ?, ?, ?, 3, ?) ON CONFLICT(id) DO UPDATE SET mt = excluded.mt, hp = excluded.hp, pk = excluded.pk, cc = excluded.cc, cn = excluded.cn, x2 = excluded.x2, v = 3, at = excluded.at").bind(x.id, mt, hp, pk, cc, cn, x2, Date.now()));
          done.push(x.id);
        } catch (e) { errs.push(x.id + ": " + String(e.message || e).slice(0, 80)); }
      }
      if (rows.length) await env.DB.batch(rows); // 서버 요청 수 제한 때문에 한 번에 저장해요
      await bust(env, "life");
      return json({ done, errs });
    }
  }
  // 단지 정리: 운영자가 '아파트 맞음(ok) / 아님(no)'으로 확정한 단지
  if (route === "aptcls") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS aptcls (id TEXT PRIMARY KEY, v TEXT, at INTEGER)").run();
    if (method === "GET") return new Response(await cached(env, "aptcls", 600e3, async () => { const { results } = await env.DB.prepare("SELECT id, v FROM aptcls").all(); const o = {}; for (const r of results) o[r.id] = r.v; return JSON.stringify(o); }), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
    if (method === "POST") {
      if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
      const b = await request.json().catch(() => ({}));
      if (!/^A\d{6,12}$/.test(b.id || "") || !["ok", "no", ""].includes(b.v)) return json({ error: "bad" }, 400);
      if (b.v) await env.DB.prepare("INSERT INTO aptcls (id, v, at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET v = excluded.v, at = excluded.at").bind(b.id, b.v, Date.now()).run();
      else await env.DB.prepare("DELETE FROM aptcls WHERE id = ?").bind(b.id).run();
      await bust(env, "aptcls");
      return json({ ok: true });
    }
  }
  // 운영자 점검: 학교알리미 apiType 번호별로 무엇이 나오는지 (?from=0&to=20&kind=03&yr=2025)
  // 학원 좌표 (구 단위) · 관리자: 진행 상황 보기 / 조금 더 받기
  if (route === "aca" && method === "GET") {
    const g = String(url.searchParams.get("g") || "");
    if (!/^[가-힣]{1,4}구$/.test(g)) return json({ error: "g" }, 400);
    return new Response(await cached(env, "aca|" + g, 6 * 3600e3, () => acaJson(env, g)), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=3600" } });
  }
  if (route === "admin/aca") {
    if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
    if (method === "POST" || url.searchParams.get("run") === "1") { try { const r = await runAca(env, { pages: 3, geo: 40 }); const st = await acaStatus(env); return json({ ...r, n: st.n, withXY: st.withXY, addrLeft: st.addrLeft }); } catch (e) { return json({ error: String(e && e.message || e) }, 500); } }
    return json(await acaStatus(env), 200, { "cache-control": "no-store" });
  }
  if (route === "admin/school" && method === "GET") {
    if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
    // 찾기 모드: /api/admin/school?find=1&from=1&to=40 → 응답이 있는 번호만, 학업성취·진로 낱말이 보이는지 함께
    const brief = !!url.searchParams.get("find");
    const f = Math.max(0, +url.searchParams.get("from") || 0), t = Math.min(f + (brief ? 39 : 9), url.searchParams.get("to") != null ? +url.searchParams.get("to") : f + 9);
    return json(await schoolProbe(env, f, t, /^0[2-7]$/.test(url.searchParams.get("kind") || "") ? url.searchParams.get("kind") : "03", /^\d{4}$/.test(url.searchParams.get("yr") || "") ? url.searchParams.get("yr") : "2026", (url.searchParams.get("types") || "").split(",").filter((x) => /^\d{1,2}$/.test(x)), brief), 200, { "cache-control": "no-store" });
  }
  // 지하철역 → 업무지구(광화문·강남·여의도) 실제 대중교통 시간 (ODsay) · 키는 도메인 제한(URI) 키라 운영자 브라우저가 불러요
  if (route === "odsay") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS odsay (st TEXT, hub INTEGER, t INTEGER, at INTEGER, PRIMARY KEY (st, hub))").run();
    if (method === "GET") return new Response(await cached(env, "odsay", 600e3, async () => { const { results } = await env.DB.prepare("SELECT st, hub, t FROM odsay").all(); const o = {}; for (const r of results) (o[r.st] = o[r.st] || [null, null, null])[r.hub] = r.t; return JSON.stringify(o); }), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
    if (method === "POST") {
      if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
      const b = await request.json().catch(() => ({}));
      const rows = (Array.isArray(b.rows) ? b.rows : []).filter((r) => Array.isArray(r) && typeof r[0] === "string" && r[0].length < 40 && [0, 1, 2].includes(r[1]) && Number.isFinite(r[2]) && r[2] >= 0 && r[2] < 240).slice(0, 50);
      if (rows.length) await env.DB.batch(rows.map((r) => env.DB.prepare("INSERT OR REPLACE INTO odsay (st, hub, t, at) VALUES (?, ?, ?, ?)").bind(r[0], r[1], Math.round(r[2]), Date.now())));
      await bust(env, "odsay");
      return json({ ok: rows.length });
    }
  }
  // 서버 자동 수집 대기열: 운영자 화면이 할 일 목록을 한 번 올려 두면, 크론이 5분마다 조금씩 처리해요 (화면을 열어 둘 필요 없음)
  if (route === "admin/jobq") {
    if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS jobq (t TEXT PRIMARY KEY, list TEXT, i INTEGER, at INTEGER, err TEXT, pause TEXT, done INTEGER)").run();
    if (method === "GET") { const { results } = await env.DB.prepare("SELECT t, list, i, at, err, pause, done FROM jobq").all(); const o = {}; for (const r of results || []) { let n = 0; try { n = JSON.parse(r.list || "[]").length; } catch {} o[r.t] = { n, i: r.i || 0, at: r.at || 0, err: r.err || "", pause: r.pause || "", done: r.done || 0 }; } return json(o, 200, { "cache-control": "no-store" }); }
    if (method === "POST") {
      const b = await request.json().catch(() => ({})), t = String(b.t || "");
      if (!["life", "bld", "sch", "ods"].includes(t)) return json({ error: "t" }, 400);
      if (b.clear) { await env.DB.prepare("DELETE FROM jobq WHERE t = ?").bind(t).run(); return json({ ok: 1 }); }
      const list = Array.isArray(b.list) ? b.list.slice(0, 6000) : [];
      await env.DB.prepare("INSERT OR REPLACE INTO jobq (t, list, i, at, err, pause, done) VALUES (?, ?, 0, ?, '', '', 0)").bind(t, JSON.stringify(list), Date.now()).run();
      return json({ ok: 1, n: list.length });
    }
  }
  if (route === "admin/odsaykey" && method === "GET") {
    if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
    return json({ key: env.ODSAY_KEY || "" }, 200, { "cache-control": "no-store" });
  }
  // 학교 공시(학교알리미): 공개는 결과만, 수집은 운영자 화면이 구 하나씩 보내요
  if (route === "privsch" && method === "GET") return new Response(await cached(env, "privsch", 600e3, () => privJson(env)), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  if (route === "school") {
    if (method === "GET") return new Response(await cached(env, "school", 600e3, () => schoolJson(env)), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
    if (method === "POST") {
      if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
      const b = await request.json().catch(() => ({}));
      if (!/^11\d{3}$/.test(String(b.sgg || ""))) return json({ error: "bad sgg" }, 400);
      const r = await schoolRun(env, String(b.sgg));
      await bust(env, "school"); await bust(env, "privsch");
      return json(r);
    }
  }
  // 건축물대장 확인: 공개는 결과만, 수집은 운영자 화면이 8곳씩 보내요
  if (route === "bld") {
    if (method === "GET") return new Response(await cached(env, "bld", 600e3, () => bldJson(env)), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
    if (method === "POST") {
      if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
      const b = await request.json().catch(() => ({}));
      const ids = (Array.isArray(b.ids) ? b.ids : []).filter((x) => /^A\d{6,12}$/.test(x));
      const r = await bldRun(env, ids);
      await bust(env, "bld");
      return json(r);
    }
  }
  if (route === "rent" && method === "GET") return new Response(await cached(env, "rent", 1800e3, rentJson), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=600" } });
  if (route === "rent1" && method === "GET") {
    const k = new URL(request.url).searchParams.get("k") || "";
    if (!/^A\d{6,12}$/.test(k)) return json({ error: "bad k" }, 400);
    return new Response(await rentOne(env, k), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=600" } });
  }
  if (route === "silv" && method === "GET") return new Response(await cached(env, "silv", 1800e3, silvJson), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=600" } });
  if (route === "tr" && method === "GET") {
    return new Response(await cached(env, "tr", 1800e3, trJson), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=600" } });
  }
  // 운영자: 수집 상태 보기 / 지금 한 번 돌리기
  // 단지 기본정보 (K-apt) — 앱이 받아 가는 숫자 묶음
  if (route === "kapt" && method === "GET") {
    return new Response(await cached(env, "kapt", 1800e3, kaptJson), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=600" } });
  }
  if (route === "admin/kapt") {
    if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
    const kid = url.searchParams.get("keys");
    if (method === "GET" && kid != null) return json(await kaptKeys(env, /^A\d{6,12}$/.test(kid) ? kid : "A13880105"), 200, { "cache-control": "no-store" });
    const pid = url.searchParams.get("ping");
    if (method === "GET" && pid) return json(await kaptPing(env, /^A\d{6,12}$/.test(pid) ? pid : "A13880105"), 200, { "cache-control": "no-store" });
    if (method === "GET") return json(await kaptStatus(env), 200, { "cache-control": "no-store" });
    if (method === "POST" && url.searchParams.get("pick")) {
      const b = await request.json().catch(() => ({}));
      const r = await kaptPick(env, b.id, b.pick || "");
      await bust(env, "kapt");
      return json(r);
    }
    if (method === "POST") {
      const r = await runKapt(env, Math.max(1, Math.min(20, +url.searchParams.get("n") || 10)));
      await bust(env, "kapt");
      return json(r);
    }
  }

  // 임장 체크리스트: 본인만 읽는 저장 공간. share=1 이면 항목별 좋음·보통·아쉬움 개수만 익명 통계로 공개
  if (route === "insp" || route === "inspstat") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS insp (uid TEXT, cid TEXT, d TEXT, share INTEGER, at INTEGER, PRIMARY KEY (uid, cid))").run();
    if (route === "inspstat" && method === "GET") {
      const v = await cached(env, "inspstat", 1800e3, async () => {
        const { results } = await env.DB.prepare("SELECT cid, d FROM insp WHERE share = 1").all();
        const o = {};
        for (const r of results) {
          let f; try { f = JSON.parse(r.d).f || {}; } catch { continue; }
          const m = o[r.cid] || (o[r.cid] = { n: 0 });
          m.n++;
          for (const [k, x] of Object.entries(f)) {
            if (!/^[a-z]\d{1,2}$/.test(k)) continue;
            const i = x === "g" ? 0 : x === "m" ? 1 : x === "b" ? 2 : -1;
            if (i < 0) continue;
            (m[k] || (m[k] = [0, 0, 0]))[i]++;
          }
        }
        return o;
      });
      return new Response(v, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=300" } });
    }
    const s = await session(env, request);
    if (!s) return json({ error: "login" }, 401);
    if (method === "GET") {
      const { results } = await env.DB.prepare("SELECT cid, d, share, at FROM insp WHERE uid = ?").bind(s.uid).all();
      const items = {};
      for (const r of results) { try { items[r.cid] = { d: JSON.parse(r.d), share: !!r.share, at: r.at }; } catch { /* 깨진 행 무시 */ } }
      return json({ items }, 200, { "cache-control": "no-store" });
    }
    if (method === "PUT") {
      const raw = await request.text();
      if (raw.length > 40000) return json({ error: "too big" }, 413);
      let b; try { b = JSON.parse(raw); } catch { return json({ error: "bad" }, 400); }
      if (!/^[A-Za-z0-9]{4,20}$/.test(b.cid || "") || !b.d || typeof b.d !== "object") return json({ error: "bad" }, 400);
      await env.DB.prepare("INSERT INTO insp (uid, cid, d, share, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(uid, cid) DO UPDATE SET d = excluded.d, share = excluded.share, at = excluded.at")
        .bind(s.uid, b.cid, JSON.stringify(b.d), b.share === false ? 0 : 1, Date.now()).run();
      return json({ ok: true });
    }
  }

  // 임장 리포트 공유: 링크를 아는 사람만 봐요 (로그인 불필요). 같은 기기에서 다시 공유하면 tok 으로 같은 링크를 갱신
  if (route === "rep") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS reps (id TEXT PRIMARY KEY, cid TEXT, d TEXT, tok TEXT, at INTEGER)").run();
    if (method === "GET") {
      const id = url.searchParams.get("id") || "";
      if (!/^[a-f0-9]{10}$/.test(id)) return json({ error: "bad" }, 400);
      const r = await env.DB.prepare("SELECT cid, d, at FROM reps WHERE id = ?").bind(id).first();
      if (!r) return json({ error: "not found" }, 404);
      return json({ cid: r.cid, d: JSON.parse(r.d), at: r.at }, 200, { "cache-control": "no-store" });
    }
    if (method === "POST") {
      const raw = await request.text();
      if (raw.length > 40000) return json({ error: "too big" }, 413);
      let b; try { b = JSON.parse(raw); } catch { return json({ error: "bad" }, 400); }
      if (!/^[A-Za-z0-9]{4,20}$/.test(b.cid || "") || !b.d || typeof b.d !== "object") return json({ error: "bad" }, 400);
      const d = JSON.stringify(b.d), now = Date.now();
      if (b.id && b.tok && /^[a-f0-9]{10}$/.test(b.id)) {
        const r = await env.DB.prepare("UPDATE reps SET d = ?, at = ? WHERE id = ? AND tok = ? AND cid = ?").bind(d, now, b.id, String(b.tok), b.cid).run();
        if (r.meta && r.meta.changes) return json({ id: b.id, tok: b.tok });
      }
      const hex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((x) => x.toString(16).padStart(2, "0")).join("");
      const id = hex(5), tok = hex(12);
      await env.DB.prepare("INSERT INTO reps (id, cid, d, tok, at) VALUES (?, ?, ?, ?, ?)").bind(id, b.cid, d, tok, now).run();
      return json({ id, tok });
    }
  }

  // 로그인 없이 맞대결 투표 (단톡방 링크용) — 기기당 1표, 같은 인터넷 주소에서 몰리는 표는 막아요
  // 주민 체감 합계: 단지별 한 줄 투표 답을 모아요 (5분 캐시) → {cid:{q:{g,m,b}}}
  // 웹 푸시: 구독 등록·해제, 답변·채택 알림 보내기
  if (route.startsWith("push/")) return pushRoute(env, request, route, method, await session(env, request), json);

  // 주민 체감 합계: 주거 점수의 주민 보정에 쓰여요 · 같은 IP의 여러 기기 표는 1표(가장 최근 답)
  if (route === "tapsum" && method === "GET") {
    const v = await cached(env, "tapsum", 300e3, async () => {
      try {
        // 주거 점수 보정에는 '주민 표'(로그인 + 이 단지를 내 단지로 등록한 사람)만 써요
        try { await env.DB.prepare("ALTER TABLE tap ADD COLUMN r INTEGER DEFAULT 0").run(); } catch {}
        const { results } = await env.DB.prepare("SELECT k, a, COUNT(*) AS n FROM (SELECT k, ip, a, MAX(at) FROM tap WHERE k LIKE 'tq:%' AND r = 1 GROUP BY k, COALESCE(ip, vid)) GROUP BY k, a").all();
        const o = {};
        for (const r of results) { const [, cid, q] = String(r.k).split(":"); if (!cid || !q) continue; ((o[cid] || (o[cid] = {}))[q] || (o[cid][q] = {}))[r.a] = r.n; }
        return JSON.stringify(o);
      } catch { return "{}"; }
    });
    return new Response(v, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=120" } });
  }
  // 탭 한 번 참여(로그인 없이, 기기 1표): 주민 한 줄 투표 tq:, 단지 응원 ch:, 한마디 공감 mr:
  // 이야기 조회수: 기기마다 1번만 세요 (글쓴이에게 "N명이 봤어요")
  // 이상형 월드컵 한 판 한 판의 선택 (기기당 1표) · 고를 때 "몇 %가 이쪽을 골랐는지" 보여주는 데만 써요 (공개 순위·맞대결 집계에는 안 써요)
  if (route === "wcp") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS wcp (k TEXT, vid TEXT, p TEXT, at INTEGER, PRIMARY KEY (k, vid))").run();
    const okId = (x) => /^[A-Za-z0-9_-]{3,24}$/.test(x || ""), okK = (k) => { const [a, b, c] = String(k || "").split("|"); return !c && okId(a) && okId(b) && a < b; };
    const count = async (ks) => { const o = {}; if (!ks.length) return o; const { results } = await env.DB.prepare(`SELECT k, p, COUNT(*) AS n FROM wcp WHERE k IN (${ks.map(() => "?").join(",")}) GROUP BY k, p`).bind(...ks).all(); for (const r of results || []) (o[r.k] = o[r.k] || {})[r.p] = r.n; return o; };
    if (method === "GET") { const ks = [...new Set((url.searchParams.get("ks") || "").split(",").filter(okK))].slice(0, 16); return json(await count(ks), 200, { "cache-control": "no-store" }); }
    if (method === "POST") {
      const b = await request.json().catch(() => ({})), vid = String(b.vid || "").slice(0, 24), k = String(b.k || ""), pk = String(b.p || "");
      if (!/^[A-Za-z0-9_-]{6,24}$/.test(vid) || !okK(k) || !k.split("|").includes(pk)) return json({ ok: 0 }, 400);
      await env.DB.prepare("INSERT INTO wcp (k, vid, p, at) VALUES (?, ?, ?, ?) ON CONFLICT(k, vid) DO UPDATE SET p = excluded.p, at = excluded.at").bind(k, vid, pk, Date.now()).run();
      return json({ ok: 1 });
    }
  }
  // 주민만 아는 정보: 우리 집을 등록한 주민이 자기 단지에 5문항(3단 선택)으로 답해요
  // 주고 받기: 내 단지에 답한 사람만 다른 단지 주민 답을 봐요 · 주민 3명 이상 모여야 열려요 · 순위·점수에는 안 쓰여요
  if (route === "rq" || route.startsWith("rq/")) {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS rq (cid TEXT, uid TEXT, a TEXT, at INTEGER, PRIMARY KEY (cid, uid))").run();
    // 주민 리포트: 임장 노트와 같은 질문에 살아 본 경험으로 답 + 한 줄 팁 3개 · 2단계 주고 받기 (내 단지 리포트를 쓰면 다른 단지 리포트 전문이 열려요)
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS rqr (cid TEXT, uid TEXT, d TEXT, yr TEXT, at INTEGER, fl INTEGER DEFAULT 0, PRIMARY KEY (cid, uid))").run();
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS rqw (cid TEXT, vid TEXT, at INTEGER, PRIMARY KEY (cid, vid))").run();
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS rqf (cid TEXT, ru TEXT, vid TEXT, PRIMARY KEY (cid, ru, vid))").run();
    const RQK = ["el", "pk", "ns", "bs", "mg"], okC = (c) => /^[A-Za-z0-9_-]{2,20}$/.test(String(c || ""));
    const s0 = await session(env, request), uid = s0 && s0.provider !== "guest" ? s0.uid : null;
    const doc = uid ? await docOf(env, uid) : {}, hc = doc && doc.home && doc.home.cid;
    const mineRow = uid && hc ? await env.DB.prepare("SELECT a FROM rq WHERE cid = ? AND uid = ?").bind(hc, uid).first() : null;
    const myRep = uid && hc ? await env.DB.prepare("SELECT d, yr FROM rqr WHERE cid = ? AND uid = ?").bind(hc, uid).first() : null;
    // 기다리기: 주민 리포트가 없을 때 '기다리는 사람'으로 세요 (로그인 없이 폰 번호(vid)로 · 한 번만)
    if (route === "rq/wait" && method === "POST") {
      const b = await request.json().catch(() => ({})), cid = String(b.cid || ""), vid = String(b.vid || "");
      if (!okC(cid) || !/^[A-Za-z0-9_-]{6,24}$/.test(vid)) return json({ ok: 0 }, 400);
      await env.DB.prepare("INSERT OR IGNORE INTO rqw (cid, vid, at) VALUES (?, ?, ?)").bind(cid, vid, Date.now()).run();
      return json({ ok: 1 });
    }
    // 신고: 3명이 신고하면 그 리포트는 가려져요
    if (route === "rq/flag" && method === "POST") {
      const b = await request.json().catch(() => ({})), cid = String(b.cid || ""), vid = String(b.vid || "");
      let ru = String(b.u || ""); const _v = String(b.vid || "");
      if (!okC(cid) || !/^[A-Za-z0-9_-]{4,8}$/.test(ru) || !/^[A-Za-z0-9_-]{6,24}$/.test(vid)) return json({ ok: 0 }, 400);
      const row = await env.DB.prepare("SELECT uid FROM rqr WHERE cid = ? AND substr(uid, -6) = ?").bind(cid, ru).first(); if (!row) return json({ ok: 0 });
      ru = row.uid;
      await env.DB.prepare("INSERT OR IGNORE INTO rqf (cid, ru, vid) VALUES (?, ?, ?)").bind(cid, ru, vid).run();
      const c = await env.DB.prepare("SELECT COUNT(*) AS n FROM rqf WHERE cid = ? AND ru = ?").bind(cid, ru).first();
      await env.DB.prepare("UPDATE rqr SET fl = ? WHERE cid = ? AND uid = ?").bind(c ? c.n : 0, cid, ru).run();
      return json({ ok: 1 });
    }
    if (route === "rq/rep" && method === "POST") {
      if (!uid) return json({ error: "login" }, 401);
      const b = await request.json().catch(() => ({})), cid = String(b.cid || "");
      if (!okC(cid) || cid !== hc) return json({ error: "home" }, 403);
      const clean = (t) => String(t || "").replace(/\s+/g, " ").trim().slice(0, 200);
      const bad = (t) => /\d{1,4}\s*동\s*\d{2,4}\s*호|\d{3,4}\s*호/.test(t) ? "unit" : /(억|천만|만\s*원|시세|호가|매매가|실거래가|집값)/.test(t) ? "price" : "";
      const d = {}; let nv = 0;
      for (const [k, x] of Object.entries(b.d || {}).slice(0, 40)) { if (!/^[a-z]{1,3}\d{1,2}$/.test(k)) continue; const v = [1, 3, 5].includes(+(x && x.v)) ? +x.v : 0, m = clean(x && x.m); if (m && bad(m)) return json({ error: bad(m) }, 422); if (v || m) { d[k] = { v, m }; if (v) nv++; } }
      const tips = (Array.isArray(b.tips) ? b.tips : []).slice(0, 3).map(clean); for (const t of tips) if (t && bad(t)) return json({ error: bad(t) }, 422);
      if (nv < 10 || !tips.some(Boolean)) return json({ error: "few" }, 400);
      const yr = ["a", "b", "c", "d"].includes(b.yr) ? b.yr : "";
      await env.DB.prepare("INSERT INTO rqr (cid, uid, d, yr, at, fl) VALUES (?, ?, ?, ?, ?, 0) ON CONFLICT(cid, uid) DO UPDATE SET d = excluded.d, yr = excluded.yr, at = excluded.at").bind(cid, uid, JSON.stringify({ a: d, t: tips }), yr, Date.now()).run();
      await env.DB.prepare("DELETE FROM rqf WHERE cid = ? AND ru = ?").bind(cid, uid).run();
      return json({ ok: 1 });
    }
    if (method === "POST") {
      if (!uid) return json({ error: "login" }, 401);
      const b = await request.json().catch(() => ({})), cid = String(b.cid || "");
      if (!okC(cid) || cid !== hc) return json({ error: "home" }, 403);
      const a = {}; for (const k of RQK) { const v = +((b.a || {})[k]); if ([1, 3, 5].includes(v)) a[k] = v; }
      if (Object.keys(a).length < 3) return json({ error: "few" }, 400);
      await env.DB.prepare("INSERT INTO rq (cid, uid, a, at) VALUES (?, ?, ?, ?) ON CONFLICT(cid, uid) DO UPDATE SET a = excluded.a, at = excluded.at").bind(cid, uid, JSON.stringify(a), Date.now()).run();
      return json({ ok: 1 });
    }
    const cid = url.searchParams.get("cid"); if (!okC(cid)) return json({ error: "cid" }, 400);
    const { results } = await env.DB.prepare("SELECT uid, a FROM rq WHERE cid = ? LIMIT 2000").bind(cid).all();
    // 지금도 그 단지를 우리 집으로 둔 사람의 답만 세요 (이사 가면 빠져요)
    const R = []; for (const r of results || []) { try { const d = await docOf(env, r.uid); if (d && d.home && d.home.cid === cid) R.push(JSON.parse(r.a)); } catch {} }
    const un = !!mineRow, n = R.length, out = { n, un, home: hc || null, mine: !!(uid && hc === cid && mineRow), login: !!uid };
    if (un && n >= 3) { const S = {}; for (const k of RQK) { const c = { 5: 0, 3: 0, 1: 0 }; for (const a of R) if (a[k]) c[a[k]]++; S[k] = c; } out.S = S; }
    // 주민 리포트: 지금도 그 단지 주민인 사람 것만 · 신고 3번이면 빠져요 · 내 단지 리포트를 쓴 사람만 전문을 봐요
    const { results: RR } = await env.DB.prepare("SELECT uid, d, yr, at FROM rqr WHERE cid = ? AND fl < 3 ORDER BY at DESC LIMIT 30").bind(cid).all();
    const REP = []; for (const r of RR || []) { try { const dd = await docOf(env, r.uid); if (dd && dd.home && dd.home.cid === cid) REP.push({ u: r.uid, nk: String(dd.nick || "주민").slice(0, 12), yr: r.yr || "", at: r.at, ...JSON.parse(r.d) }); } catch {} }
    const w = await env.DB.prepare("SELECT COUNT(*) AS n FROM rqw WHERE cid = ?").bind(cid).first();
    out.rn = REP.length; out.wn = w ? w.n : 0; out.un2 = !!myRep;
    if (uid && hc === cid && myRep) { try { out.my = { ...JSON.parse(myRep.d), yr: myRep.yr || "" }; } catch {} }
    if (myRep) out.R = REP.slice(0, 10).map((x) => ({ ...x, u: x.u === uid ? "me" : x.u.slice(-6) }));
    return json(out, 200, { "cache-control": "private, no-store" });
  }
  // 이상형 인기: 월드컵이 끝나면 출전 단지·4강·우승만 남겨요 (누가 했는지는 안 남김 · 같은 폰은 하루 한 판만 셈)
  // 순위는 최근 7일 우승률(우승 ÷ 출전) · 30번 넘게 출전한 단지만 · 주거 점수·공개 순위에는 안 쓰여요
  if (route === "wcst") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS wcst (day TEXT, vid TEXT, f TEXT, s TEXT, w TEXT, PRIMARY KEY (day, vid))").run();
    const okI = (x) => /^[A-Za-z0-9_-]{3,24}$/.test(x || ""), kst = (t) => new Date(t + 9 * 3600e3).toISOString().slice(0, 10);
    if (method === "POST") {
      const b = await request.json().catch(() => ({})), vid = String(b.vid || ""), w = String(b.w || "");
      const f = [...new Set((Array.isArray(b.f) ? b.f : []).filter(okI))].slice(0, 16), s4 = [...new Set((Array.isArray(b.s) ? b.s : []).filter(okI))].slice(0, 4);
      if (!/^[A-Za-z0-9_-]{6,24}$/.test(vid) || !okI(w) || f.length < 8 || !f.includes(w)) return json({ ok: 0 }, 400);
      await env.DB.prepare("INSERT OR IGNORE INTO wcst (day, vid, f, s, w) VALUES (?, ?, ?, ?, ?)").bind(kst(Date.now()), vid, f.join(","), s4.join(","), w).run();
      return json({ ok: 1 });
    }
    const since = kst(Date.now() - 6 * 864e5);
    const { results } = await env.DB.prepare("SELECT f, s, w FROM wcst WHERE day >= ? LIMIT 20000").bind(since).all();
    const A = {}, W = {}, F = {}; for (const r of results || []) { for (const id of String(r.f || "").split(",")) if (id) A[id] = (A[id] || 0) + 1; for (const id of String(r.s || "").split(",")) if (id) F[id] = (F[id] || 0) + 1; if (r.w) W[r.w] = (W[r.w] || 0) + 1; }
    const L = Object.keys(A).filter((id) => A[id] >= 30 && W[id]).map((id) => ({ id, r: Math.round((W[id] / A[id]) * 1000) / 10, f: Math.round(((F[id] || 0) / A[id]) * 1000) / 10, n: A[id] })).sort((x, y) => y.r - x.r || y.f - x.f).slice(0, 200);
    return json({ L, n: (results || []).length }, 200, { "cache-control": "public, max-age=600" });
  }
  // 이상형 월드컵 친구 초대: 보낸 사람(로그인)에게 링크 번호를 주고, 친구가 끝까지 하면 보낸 사람에게 알림 (링크 하나당 1시간에 한 번)
  if (route === "wcinv" && method === "POST") {
    const s0 = await session(env, request); if (!s0) return json({ error: "login" }, 401);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS wcinv (id TEXT PRIMARY KEY, uid TEXT, at INTEGER)").run();
    const old = await env.DB.prepare("SELECT id FROM wcinv WHERE uid = ? ORDER BY at DESC LIMIT 1").bind(s0.uid).first();
    if (old) return json({ id: old.id });
    const id = [...crypto.getRandomValues(new Uint8Array(5))].map((x) => x.toString(16).padStart(2, "0")).join("");
    await env.DB.prepare("INSERT INTO wcinv (id, uid, at) VALUES (?, ?, ?)").bind(id, s0.uid, Date.now()).run();
    return json({ id });
  }
  if (route === "wcinv/list" && method === "GET") {
    const s0 = await session(env, request); if (!s0) return json({ L: [] });
    try {
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS wcdone (id TEXT, w TEXT, t TEXT, f TEXT, at INTEGER)").run();
      const { results } = await env.DB.prepare("SELECT d.w, d.t, d.f, d.at FROM wcdone d JOIN wcinv i ON i.id = d.id WHERE i.uid = ? ORDER BY d.at DESC LIMIT 10").bind(s0.uid).all();
      return json({ L: results.map((r) => ({ w: r.w, t: r.t || "", f: r.f ? String(r.f).split(",") : [], at: r.at })) }, 200, { "cache-control": "no-store" });
    } catch { return json({ L: [] }); }
  }
  if (route === "wcinv/done" && method === "POST") {
    const b = await request.json().catch(() => ({})), id = String(b.id || ""), w = String(b.w || "");
    if (!/^[a-f0-9]{10}$/.test(id) || !/^[A-Za-z0-9_-]{3,24}$/.test(w)) return json({ ok: 0 }, 400);
    const okI = (x) => /^[A-Za-z0-9_-]{3,24}$/.test(x || ""), f4 = (Array.isArray(b.f) ? b.f : []).filter(okI).slice(0, 4), tk = /^[a-z]{2,4}$/.test(b.t || "") ? b.t : "";
    try {
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS wcinv (id TEXT PRIMARY KEY, uid TEXT, at INTEGER)").run();
      const row = await env.DB.prepare("SELECT uid FROM wcinv WHERE id = ?").bind(id).first(); if (!row) return json({ ok: 0 });
      // 보낸 사람이 '함께 고르기'에서 볼 수 있게 친구 결과(우승·4강·취향)만 남겨요 · 친구가 누구인지는 남기지 않아요
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS wcdone (id TEXT, w TEXT, t TEXT, f TEXT, at INTEGER)").run();
      await env.DB.prepare("INSERT INTO wcdone (id, w, t, f, at) VALUES (?, ?, ?, ?, ?)").bind(id, w, tk, f4.join(","), Date.now()).run();
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_log (k TEXT PRIMARY KEY, at INTEGER)").run();
      const lk = "wcinv|" + id, last = await env.DB.prepare("SELECT at FROM push_log WHERE k = ?").bind(lk).first(), now = Date.now();
      if (!last || now - last.at > 3600e3) {
        await env.DB.prepare("INSERT INTO push_log (k, at) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at").bind(lk, now).run();
        let nm = ""; try { const r = await env.DB.prepare("SELECT json_extract(b, '$.kaptName') n FROM kapt WHERE id = ?").bind(w).first(); if (r && r.n) nm = String(r.n).replace(/\s*아파트\s*$/, "").trim(); } catch {}
        const job = sendTo(env, row.uid, { t: "친구가 이상형 월드컵을 끝냈어요", b: nm ? `친구의 이상형은 ${nm} · 나랑 비교해 보세요` : "친구의 이상형을 확인해 보세요", u: "/#quick" }, new URL(request.url).origin).catch(() => {});
        if (ctx && ctx.waitUntil) ctx.waitUntil(job); else await job;
      }
    } catch { /* 알림 실패는 무시 */ }
    return json({ ok: 1 });
  }
  if (route === "seen") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS seen (k TEXT, vid TEXT, at INTEGER, PRIMARY KEY (k, vid))").run();
    const okS = (k) => /^st:[A-Za-z0-9_.-]{1,40}:[a-z0-9]{1,12}$/.test(k || "");
    const count = async (ks) => { const o = {}; if (!ks.length) return o; const { results } = await env.DB.prepare(`SELECT k, COUNT(*) AS n FROM seen WHERE k IN (${ks.map(() => "?").join(",")}) GROUP BY k`).bind(...ks).all(); for (const k of ks) o[k] = 0; for (const r of results) o[r.k] = r.n; return o; };
    if (method === "GET") { const ks = [...new Set((url.searchParams.get("ks") || "").split(",").filter(okS))].slice(0, 40); return json(await count(ks), 200, { "cache-control": "no-store" }); }
    if (method === "POST") {
      const b = await request.json().catch(() => ({})), vid = String(b.vid || "").slice(0, 24);
      const ks = [...new Set((Array.isArray(b.ks) ? b.ks : []).filter(okS))].slice(0, 20);
      if (!/^[a-z0-9]{8,24}$/.test(vid) || !ks.length) return json({ error: "bad" }, 400);
      await env.DB.batch(ks.map((k) => env.DB.prepare("INSERT OR IGNORE INTO seen (k, vid, at) VALUES (?, ?, ?)").bind(k, vid, Date.now())));
      return json(await count(ks));
    }
  }
  // 뉴스 클릭 수: 사람들이 많이 눌러 본 기사 (한 사람 한 번만 · 주소·제목만 저장)
  if (route === "nclick") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS nclick (u TEXT, vid TEXT, g TEXT, t TEXT, s TEXT, at INTEGER, PRIMARY KEY (u, vid))").run();
    if (method === "POST") {
      let b = {}; try { b = await request.json(); } catch {}
      const u = String(b.u || "").slice(0, 500), g = String(b.g || ""), vid = String(b.vid || "").slice(0, 24);
      if (!/^https?:\/\//.test(u) || !/^[가-힣]{2,4}구$/.test(g) || !/^[A-Za-z0-9_-]{6,24}$/.test(vid)) return json({ ok: 0 }, 400);
      await env.DB.prepare("INSERT OR IGNORE INTO nclick (u, vid, g, t, s, at) VALUES (?, ?, ?, ?, ?, ?)").bind(u, vid, g, String(b.t || "").slice(0, 200), String(b.s || "").slice(0, 60), Date.now()).run();
      if (Math.random() < 0.02) await env.DB.prepare("DELETE FROM nclick WHERE at < ?").bind(Date.now() - 60 * 864e5).run();
      return json({ ok: 1 });
    }
    if (method === "GET") {
      const g = String(url.searchParams.get("g") || ""); if (!/^[가-힣]{2,4}구$/.test(g)) return json({ error: "g" }, 400);
      const days = Math.min(30, Math.max(1, +url.searchParams.get("d") || 7));
      const { results } = await env.DB.prepare("SELECT u, MAX(t) t, MAX(s) s, COUNT(*) n FROM nclick WHERE g = ? AND at >= ? GROUP BY u HAVING n >= 2 ORDER BY n DESC LIMIT 5").bind(g, Date.now() - days * 864e5).all();
      return json({ L: results || [] }, 200, { "cache-control": "public, max-age=600" });
    }
    return json({ error: "method" }, 405);
  }
  // 주민 체크: 단지마다 장점 문항에 그래요/아니에요 (기기마다 한 번 · 바꾸면 덮어써요)
  // 주민이 알려 주는 학교: 우리 단지 아이들이 실제로 다니는 초·중학교 (기기마다 하나 · 연도와 함께) · 학교 평가는 받지 않아요
  if (route === "sch") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS schv (cid TEXT, k TEXT, vid TEXT, s TEXT, y INTEGER, at INTEGER, ip TEXT, PRIMARY KEY (cid, k, vid))").run();
    const okC = (c) => /^[A-Za-z0-9_-]{2,30}$/.test(c || "");
    if (method === "POST") {
      let b = {}; try { b = await request.json(); } catch {}
      const c = String(b.c || ""), k = String(b.k || ""), vid = String(b.vid || ""), sn = b.s == null ? null : String(b.s).replace(/[<>"&]/g, "").slice(0, 30);
      if (!okC(c) || !["e", "m"].includes(k) || !/^[a-z0-9]{8,24}$/.test(vid)) return json({ ok: 0 }, 400);
      if (!sn) await env.DB.prepare("DELETE FROM schv WHERE cid = ? AND k = ? AND vid = ?").bind(c, k, vid).run();
      else await env.DB.prepare("INSERT OR REPLACE INTO schv (cid, k, vid, s, y, at, ip) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(c, k, vid, sn, new Date(Date.now() + 9 * 36e5).getUTCFullYear(), Date.now(), request.headers.get("cf-connecting-ip") || "").run();
      return json({ ok: 1 });
    }
    if (method === "GET") {
      const y0 = new Date(Date.now() + 9 * 36e5).getUTCFullYear() - 2;
      // 대장전 문제용: 여러 단지의 학교별 답 수 · 3명 이상 답한 단지만
      const ag = String(url.searchParams.get("agg") || "").split(",").filter(okC).slice(0, 120);
      if (ag.length) {
        const { results } = await env.DB.prepare(`SELECT cid, k, s, COUNT(*) n FROM schv WHERE y >= ? AND cid IN (${ag.map(() => "?").join(",")}) GROUP BY cid, k, s`).bind(y0, ...ag).all();
        const A = {}; for (const r of results || []) { const o = ((A[r.cid] = A[r.cid] || {})[r.k] = A[r.cid][r.k] || {}); o[r.s] = r.n; }
        for (const c of Object.keys(A)) for (const k of Object.keys(A[c])) if (Object.values(A[c][k]).reduce((x, y) => x + y, 0) < 3) delete A[c][k];
        return json({ A }, 200, { "cache-control": "public, max-age=600" });
      }
      const c = String(url.searchParams.get("c") || ""), vid = String(url.searchParams.get("vid") || "");
      if (!okC(c)) return json({ error: "c" }, 400);
      const { results } = await env.DB.prepare("SELECT k, s, COUNT(*) n FROM schv WHERE cid = ? AND y >= ? GROUP BY k, s").bind(c, y0).all();
      const S = {}; for (const r of results || []) (S[r.k] = S[r.k] || {})[r.s] = r.n;
      const M = {}; if (/^[a-z0-9]{8,24}$/.test(vid)) { const m = await env.DB.prepare("SELECT k, s FROM schv WHERE cid = ? AND vid = ?").bind(c, vid).all(); for (const r of m.results || []) M[r.k] = r.s; }
      return json({ S, M }, 200, { "cache-control": "no-store" });
    }
    return json({ error: "method" }, 405);
  }
  if (route === "lchk") {
    const QS = ["kid", "dquiet", "quiet", "park", "light", "mgmt", "neigh", "shop", "pet", "ksafe", "kwalk", "kacad", "kpeer", "kcare", "ppre", "pbus", "mnight", "mstudy", "gsch", "gacad", "gnoent"];
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS lchk (cid TEXT, q TEXT, vid TEXT, v INTEGER, at INTEGER, ip TEXT, PRIMARY KEY (cid, q, vid))").run();
    const KP = ["gsch", "gacad", "gnoent", "ksafe", "kwalk", "kacad", "kpeer", "kcare", "ppre", "pbus", "mnight", "mstudy"];
    // 구 안 동네끼리 분위기 비교: 동네마다 단지 목록을 받아 동네 문항을 합쳐요 (동네 30곳 · 동네마다 단지 90곳까지 · 10분 캐시)
    if (method === "GET" && url.searchParams.get("stat") === "1") {
      if (!(await isAdmin(env, request))) return json({ error: "admin" }, 403);
      try { await env.DB.prepare("ALTER TABLE lchk ADD COLUMN rs INTEGER").run(); } catch {}
      const DQ2 = ["kid", "light", "shop", "dquiet"];
      const { results } = await env.DB.prepare(`SELECT cid, COUNT(DISTINCT vid) n, COUNT(DISTINCT CASE WHEN rs = 1 THEN vid END) r, MAX(at) at FROM lchk WHERE q IN (${DQ2.map(x => "'" + x + "'").join(",")}) GROUP BY cid`).all();
      const t = await env.DB.prepare(`SELECT COUNT(*) a, COUNT(DISTINCT vid) u, COUNT(DISTINCT CASE WHEN rs = 1 THEN vid END) r FROM lchk WHERE at >= ?`).bind(Date.now() - 7 * 864e5).first();
      return json({ L: (results || []).map((x) => [x.cid, x.n, x.r || 0, x.at || 0]), wk: t || {} }, 200, { "cache-control": "no-store" });
    }
    if (method === "POST" && url.searchParams.get("gu") === "1") {
      let b = {}; try { b = await request.json(); } catch {}
      const D = b && typeof b.D === "object" ? b.D : {}, ks = Object.keys(D).slice(0, 30), DQ = ["kid", "light", "shop", "dquiet"];
      const ck = "https://daejang.app/__cache/lchkgu-" + [...new TextEncoder().encode(JSON.stringify(ks.map(k => [k, (D[k] || []).length])))].reduce((h, x) => ((h * 31) ^ x) >>> 0, 7).toString(36);
      const hit = await caches.default.match(ck); if (hit) return hit;
      const R = {};
      for (const k of ks) {
        const cs = (Array.isArray(D[k]) ? D[k] : []).filter(x => /^[A-Za-z0-9_-]{2,30}$/.test(x)).slice(0, 90); if (!cs.length) continue;
        const { results } = await env.DB.prepare(`SELECT cid, q, vid, v, at FROM lchk WHERE q IN (${DQ.map(x => "'" + x + "'").join(",")}) AND cid IN (${cs.map(() => "?").join(",")}) LIMIT 20000`).bind(...cs).all();
        const last = {}; for (const r of results || []) { const kk = r.vid + "|" + r.q; if (!last[kk] || r.at > last[kk].at) last[kk] = r; }
        const S = {}; for (const r of Object.values(last)) { const x = S[r.q] || (S[r.q] = [0, 0]); x[0] += r.v; x[1]++; }
        R[k] = S;
      }
      const res = json({ R }, 200, { "cache-control": "public, max-age=600" });
      try { await caches.default.put(ck, res.clone()); } catch {}
      return res;
    }
    if (method === "POST") {
      let b = {}; try { b = await request.json(); } catch {}
      const c = String(b.c || ""), q = String(b.q || ""), vid = String(b.vid || "");
      // wk: 정문에서 가까운 역까지 걸어서 몇 분(1~40분) · 나머지는 7단계(0, 1/6 … 1) · 예전 0/1도 그대로
      const v = q === "wk" || q === "ew" ? (Number.isInteger(b.v) && b.v >= 1 && b.v <= 40 ? b.v : null) : typeof b.v === "number" && b.v >= 0 && b.v <= 1 ? Math.round(b.v * 6) / 6 : null;
      if (!/^[A-Za-z0-9_-]{2,30}$/.test(c) || !(QS.includes(q) || q === "wk" || q === "ew" || q === "ex") || !/^[a-z0-9]{8,24}$/.test(vid)) return json({ ok: 0 }, 400);
      // 로그인한 사람은 누가 답했는지(uid)도 남겨요 → 같은 문항에 답이 쌓이면 먼저 답한 학부모에게 알려 줘요
      try { await env.DB.prepare("ALTER TABLE lchk ADD COLUMN uid TEXT").run(); } catch {}
      const ss = await session(env, request), uid = ss && ss.provider !== "guest" ? ss.uid : null;
      // 주민 인증: 로그인하고 우리 집으로 등록한 단지(또는 등록한 동네 열쇠)에 남긴 답 → 동네 분위기에 더 크게 반영
      try { await env.DB.prepare("ALTER TABLE lchk ADD COLUMN rs INTEGER").run(); } catch {}
      let rs = 0; if (uid && v != null) { try { const dc = await docOf(env, uid), hc = dc && dc.home && dc.home.cid, hd = dc && dc.dhome && dc.dhome.dong; const dk = (d) => { let h = 5381; for (const ch of String(d)) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0; return "dn" + h.toString(36); }; rs = hc === c || (hd && dk(hd) === c) ? 1 : 0; } catch {} }
      const had = v != null && KP.includes(q) ? await env.DB.prepare("SELECT 1 FROM lchk WHERE cid = ? AND q = ? AND vid = ?").bind(c, q, vid).first() : true;
      if (v == null) await env.DB.prepare("DELETE FROM lchk WHERE cid = ? AND q = ? AND vid = ?").bind(c, q, vid).run();
      else await env.DB.prepare("INSERT OR REPLACE INTO lchk (cid, q, vid, v, at, ip, uid, rs) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(c, q, vid, v, Date.now(), request.headers.get("cf-connecting-ip") || "", uid, rs).run();
      if (!had) { const job = lchkNotify(env, c, q, uid, new URL(request.url).origin).catch(() => 0); if (ctx && ctx.waitUntil) ctx.waitUntil(job); else await job; }
      return json({ ok: 1 });
    }
    if (method === "GET") {
      // 동네 분위기: 동네 문항만 여러 단지 답을 합쳐요 · 한 기기는 문항마다 가장 최근 답 하나만
      const cs = String(url.searchParams.get("cs") || "").split(",").filter(x => /^[A-Za-z0-9_-]{2,30}$/.test(x)).slice(0, 90);
      if (cs.length) {
        // p=1: 동네 학부모 문항(등하굣길·학원·또래 등) · 아니면 동네 분위기 문항
        const DQ = url.searchParams.get("p") === "1" ? KP : url.searchParams.get("a") === "1" ? QS : ["kid", "light", "shop", "dquiet"];
        try { await env.DB.prepare("ALTER TABLE lchk ADD COLUMN rs INTEGER").run(); } catch {}
        const { results } = await env.DB.prepare(`SELECT cid, q, vid, v, at, rs FROM lchk WHERE q IN (${DQ.map(x => "'" + x + "'").join(",")}) AND cid IN (${cs.map(() => "?").join(",")}) LIMIT 30000`).bind(...cs).all();
        const last = {}; for (const r of results || []) { const k = r.vid + "|" + r.q; if (!last[k] || r.at > last[k].at) last[k] = r; }
        // 인증 주민(rs) 답은 2배 무게: 비율은 가중 평균, 사람 수는 그대로 → [가중 평균×n, n, 인증 주민 수]
        const W = {}, S = {}, K = new Set(), U = new Set();
        for (const r of Object.values(last)) { if (!DQ.includes(r.q)) continue; const w = r.rs ? 2 : 1, x = W[r.q] || (W[r.q] = [0, 0, 0, 0]); x[0] += r.v * w; x[1] += w; x[2]++; if (r.rs) x[3]++; K.add(r.cid); U.add(r.vid); }
        for (const q in W) { const x = W[q]; S[q] = [x[1] ? Math.round(x[0] / x[1] * x[2] * 100) / 100 : 0, x[2], x[3]]; }
        return json({ S, k: K.size, u: U.size }, 200, { "cache-control": "public, max-age=300" });
      }
      // 대장전 '주민 체크' 문제용: 여러 단지의 문항별 합계 · 주민 3명 이상 답한 것만
      const ag = String(url.searchParams.get("agg") || "").split(",").filter(x => /^[A-Za-z0-9_-]{2,30}$/.test(x)).slice(0, 120);
      if (ag.length) {
        const { results } = await env.DB.prepare(`SELECT cid, q, SUM(v) y, COUNT(*) n FROM lchk WHERE cid IN (${ag.map(() => "?").join(",")}) GROUP BY cid, q HAVING COUNT(*) >= 3`).bind(...ag).all();
        const A = {}; for (const r of results || []) (A[r.cid] = A[r.cid] || {})[r.q] = [Math.round((r.y || 0) * 100) / 100, r.n];
        return json({ A }, 200, { "cache-control": "public, max-age=600" });
      }
      const c = String(url.searchParams.get("c") || ""), vid = String(url.searchParams.get("vid") || "");
      if (!/^[A-Za-z0-9_-]{2,30}$/.test(c)) return json({ error: "c" }, 400);
      const { results } = await env.DB.prepare("SELECT q, SUM(v) y, COUNT(*) n FROM lchk WHERE cid = ? GROUP BY q").bind(c).all();
      const S = {}; for (const r of results || []) S[r.q] = [r.y || 0, r.n];
      const M = {};
      const MA = {};
      if (/^[a-z0-9]{8,24}$/.test(vid)) { const m = await env.DB.prepare("SELECT q, v, at FROM lchk WHERE cid = ? AND vid = ?").bind(c, vid).all(); for (const r of m.results || []) { M[r.q] = r.v; MA[r.q] = r.at || 0; } }
      return json({ S, M, MA }, 200, { "cache-control": "no-store" });
    }
    return json({ error: "method" }, 405);
  }
  // 오늘의 대장전: 같은 동네·같은 날 같은 문제 · 기기마다 한 번만 점수를 남기고, 동네 평균과 분포를 돌려줘요
  // 오늘의 대장전 문제: 동네마다 그날 처음 만든 문제를 저장해 두고 모두 같은 문제를 풀어요
  if (route === "qdset") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS qdset (day TEXT, dong TEXT, qs TEXT, at INTEGER, PRIMARY KEY (day, dong))").run();
    const day = new Date(Date.now() + 9 * 36e5).toISOString().slice(0, 10);
    const get = async (d) => { const r = await env.DB.prepare("SELECT qs FROM qdset WHERE day = ? AND dong = ?").bind(day, d).first(); try { return r ? JSON.parse(r.qs) : null; } catch { return null; } };
    if (method === "GET") { const d = String(url.searchParams.get("d") || "").slice(0, 30); if (!d) return json({ error: "d" }, 400); return json({ day, qs: await get(d) }, 200, { "cache-control": "no-store" }); }
    if (method === "POST") {
      let b = {}; try { b = await request.json(); } catch {}
      const d = String(b.d || "").replace(/[<>]/g, "").slice(0, 30), L = b.qs, raw = JSON.stringify(L || null);
      const okQ = (q) => q && typeof q === "object" && /^[a-z]{2,5}$/.test(String(q.t || "")) && raw.length < 9000;
      if (!d || !Array.isArray(L) || L.length < 5 || L.length > 12 || !L.every(okQ)) return json({ error: "bad" }, 400);
      await env.DB.prepare("INSERT OR IGNORE INTO qdset (day, dong, qs, at) VALUES (?, ?, ?, ?)").bind(day, d, raw, Date.now()).run();
      if (Math.random() < 0.02) await env.DB.prepare("DELETE FROM qdset WHERE at < ?").bind(Date.now() - 10 * 864e5).run();
      return json({ day, qs: await get(d) });
    }
    return json({ error: "method" }, 405);
  }
  if (route === "qd5") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS qd5 (day TEXT, dong TEXT, vid TEXT, c INTEGER, at INTEGER, PRIMARY KEY (day, dong, vid))").run();
    // 구 단위 비교용 열 (예전 표에는 없어서 한 번만 더해요)
    try { await env.DB.prepare("ALTER TABLE qd5 ADD COLUMN gu TEXT").run(); } catch {}
    // 걸린 시간(ms) · 같은 점수면 빨리 푼 사람이 위
    try { await env.DB.prepare("ALTER TABLE qd5 ADD COLUMN ms INTEGER").run(); } catch {}
    const day = new Date(Date.now() + 9 * 36e5).toISOString().slice(0, 10);
    const agg = (results) => { const D = Array(11).fill(0); let n = 0, s = 0; for (const r of results || []) { const c = Math.max(0, Math.min(10, +r.c)); D[c] += +r.n; n += +r.n; s += c * +r.n; } return { n, avg: n ? Math.round(s / n * 10) / 10 : 0, D }; };
    const stat = async (d, g, me) => {
      const o = { day, ...agg((await env.DB.prepare("SELECT c, COUNT(*) n FROM qd5 WHERE day = ? AND dong = ? GROUP BY c").bind(day, d).all()).results) };
      const bt = async (col, v) => me ? +((await env.DB.prepare(`SELECT COUNT(*) n FROM qd5 WHERE day = ? AND ${col} = ? AND (c > ? OR (c = ? AND ms IS NOT NULL AND ms < ?))`).bind(day, v, me.c, me.c, me.ms).first()) || {}).n || 0 : undefined;
      if (me) o.bt = await bt("dong", d);
      // 동네 사람이 적을 때(10명 미만)는 같은 구 전체도 함께 보내요 · 가짜 숫자는 안 만들어요
      if (g && o.n < 10) { o.gu = { g, ...agg((await env.DB.prepare("SELECT c, COUNT(*) n FROM qd5 WHERE day = ? AND gu = ? GROUP BY c").bind(day, g).all()).results) }; if (me) o.gu.bt = await bt("gu", g); }
      return o;
    };
    const okG = (g) => /^[가-힣]{2,5}구$/.test(g) ? g : "";
    if (method === "POST") {
      let b = {}; try { b = await request.json(); } catch {}
      const d = String(b.d || "").slice(0, 30), g = okG(String(b.g || "")), vid = String(b.vid || ""), c = Math.floor(+b.c), ms = Number.isFinite(+b.ms) ? Math.max(0, Math.min(36e5, Math.floor(+b.ms))) : null;
      if (!d || !/^[a-z0-9]{8,24}$/.test(vid) || !(c >= 0 && c <= 10)) return json({ ok: 0 }, 400);
      await env.DB.prepare("INSERT OR IGNORE INTO qd5 (day, dong, vid, c, at, gu, ms) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(day, d, vid, c, Date.now(), g || null, ms).run();
      if (Math.random() < 0.02) await env.DB.prepare("DELETE FROM qd5 WHERE at < ?").bind(Date.now() - 40 * 864e5).run();
      return json({ ok: 1, ...(await stat(d, g, ms == null ? null : { c, ms })) });
    }
    if (method === "GET") {
      const d = String(url.searchParams.get("d") || "").slice(0, 30); if (!d) return json({ error: "d" }, 400);
      const mc = Math.floor(+url.searchParams.get("c")), mm = Math.floor(+url.searchParams.get("ms")), me = mc >= 0 && mc <= 10 && mm >= 0 && url.searchParams.has("ms") ? { c: mc, ms: Math.min(36e5, mm) } : null;
      return json(await stat(d, okG(String(url.searchParams.get("g") || "")), me), 200, { "cache-control": me ? "no-store" : "public, max-age=30" });
    }
    return json({ error: "method" }, 405);
  }
  // 오늘의 대장전 알림 설정: 켠 사람만 · 마지막으로 푼 날과 연속 일수를 함께 적어 두면 밤 알림을 골라 보내요
  if (route === "qdn") {
    const ss = await session(env, request); if (!ss || ss.provider === "guest") return json({ error: "login" }, 401);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS qdn (uid TEXT PRIMARY KEY, \"on\" INTEGER, dong TEXT, last TEXT, st INTEGER, at INTEGER)").run();
    if (method === "GET") { const r = await env.DB.prepare("SELECT \"on\" AS o, dong, last, st FROM qdn WHERE uid = ?").bind(ss.uid).first(); return json({ on: r ? +r.o : 0, dong: r && r.dong, last: r && r.last, st: r ? +r.st : 0 }, 200, { "cache-control": "no-store" }); }
    if (method === "POST") {
      let b = {}; try { b = await request.json(); } catch {}
      const on = b.on == null ? null : (b.on ? 1 : 0), dong = String(b.d || "").replace(/[<>]/g, "").slice(0, 30), last = /^\d{4}-\d{2}-\d{2}$/.test(b.last || "") ? b.last : null, st = Math.max(0, Math.min(9999, Math.floor(+b.st || 0)));
      const r = await env.DB.prepare("SELECT \"on\" AS o, dong, last, st FROM qdn WHERE uid = ?").bind(ss.uid).first();
      await env.DB.prepare("INSERT OR REPLACE INTO qdn (uid, \"on\", dong, last, st, at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(ss.uid, on != null ? on : (r ? +r.o : 0), dong || (r && r.dong) || "", last || (r && r.last) || "", last ? st : (r ? +r.st : 0), Date.now()).run();
      return json({ ok: 1 });
    }
    return json({ error: "method" }, 405);
  }
  // 동네 대항전: 이번 주(월요일 시작) 동네별 퀴즈 정답 수 · 기기마다 하루 300개까지만 더해요
  if (route === "qzteam") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS qzteam (wk TEXT, dong TEXT, gu TEXT, vid TEXT, day TEXT, n INTEGER, at INTEGER, PRIMARY KEY (wk, dong, vid, day))").run();
    const k = new Date(Date.now() + 9 * 36e5), day = k.toISOString().slice(0, 10), wk = new Date(k.getTime() - ((k.getUTCDay() + 6) % 7) * 864e5).toISOString().slice(0, 10);
    if (method === "POST") {
      let b = {}; try { b = await request.json(); } catch {}
      const d = String(b.d || "").slice(0, 30), g = String(b.g || ""), vid = String(b.vid || ""), n = Math.floor(+b.n || 0);
      if (!d || !/^[가-힣]{2,4}구$/.test(g) || !/^[a-z0-9]{8,24}$/.test(vid) || n < 1 || n > 60) return json({ ok: 0 }, 400);
      await env.DB.prepare("INSERT INTO qzteam (wk, dong, gu, vid, day, n, at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (wk, dong, vid, day) DO UPDATE SET n = MIN(300, n + excluded.n), at = excluded.at").bind(wk, d, g, vid, day, n, Date.now()).run();
      if (Math.random() < 0.02) await env.DB.prepare("DELETE FROM qzteam WHERE at < ?").bind(Date.now() - 70 * 864e5).run();
      return json({ ok: 1 });
    }
    if (method === "GET") {
      const g = String(url.searchParams.get("g") || ""); if (!/^[가-힣]{2,4}구$/.test(g)) return json({ error: "g" }, 400);
      const { results } = await env.DB.prepare("SELECT dong d, SUM(n) n, COUNT(DISTINCT vid) p FROM qzteam WHERE wk = ? AND gu = ? GROUP BY dong ORDER BY n DESC").bind(wk, g).all();
      return json({ wk, L: results || [] }, 200, { "cache-control": "public, max-age=60" });
    }
    return json({ error: "method" }, 405);
  }
  // 퀴즈 참여 기록: 날짜·이벤트별 횟수와 기기 수만 (개인 정보 없음) · 보기는 운영자만
  if (route === "qev") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS qev (day TEXT, e TEXT, vid TEXT, n INTEGER, PRIMARY KEY (day, e, vid))").run();
    const day = new Date(Date.now() + 9 * 36e5).toISOString().slice(0, 10);
    if (method === "POST") {
      let b = {}; try { b = await request.json(); } catch {}
      const vid = String(b.vid || ""), E = b.E && typeof b.E === "object" ? b.E : {};
      if (!/^[a-z0-9]{8,24}$/.test(vid)) return json({ ok: 0 }, 400);
      const OK = ["open", "q", "ok", "d5", "d5done", "share", "team", "map", "h2h", "more", "lrn", "learnopen", "trp", "qkprev", "goalset", "qdstart", "qdgo", "qdtk", "qdtkd", "qdbonus", "qdpr", "qdwarm", "nq", "vs", "vssend", "vsjoin", "vsmore", "vspopgo", "vspopdong", "helpask", "helpin", "helpre", "wcstart", "wcdone", "wcresume", "wcagain", "wchome", "wchomein", "wchomecmp", "lhome", "iosguide", "wcshare", "wcin", "wcindone", "dtip", "stip", "hlstart", "hlend", "hlshare", "hlin", "hlold", "fund", "wcre", "fitedit", "wcdeep","tkpick", "qlist","dfind", "fitall"];
      const st = [];
      for (const [e, v] of Object.entries(E)) { const n = Math.min(500, Math.floor(+v || 0)); if ((OK.includes(e) || /^lu_[a-z]{2}$/.test(e) || /^wt_(new|big|stn|sch|val|com|bal)$/.test(e)) && n > 0) st.push(env.DB.prepare("INSERT INTO qev (day, e, vid, n) VALUES (?, ?, ?, ?) ON CONFLICT (day, e, vid) DO UPDATE SET n = MIN(5000, n + excluded.n)").bind(day, e, vid, n)); }
      // 이상형 월드컵 우승 단지: 운영자 화면 집계용 (공개 순위·맞대결 집계에는 쓰지 않아요)
      const w = String(b.w || "");
      if (E.wcdone && /^[A-Za-z0-9_-]{2,20}$/.test(w)) {
        await env.DB.prepare("CREATE TABLE IF NOT EXISTS wcwin (day TEXT, id TEXT, vid TEXT, n INTEGER, PRIMARY KEY (day, id, vid))").run();
        st.push(env.DB.prepare("INSERT INTO wcwin (day, id, vid, n) VALUES (?, ?, ?, 1) ON CONFLICT (day, id, vid) DO UPDATE SET n = MIN(500, n + 1)").bind(day, w, vid));
      }
      if (st.length) await env.DB.batch(st.slice(0, 12));
      return json({ ok: 1 });
    }
    if (method === "GET") {
      if (!(await isAdmin(env, request))) return json({ error: "admin" }, 403);
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS exvid (vid TEXT PRIMARY KEY, at INTEGER)").run();
      const days = Math.min(60, Math.max(1, +url.searchParams.get("d") || 14));
      const since = new Date(Date.now() + 9 * 36e5 - days * 864e5).toISOString().slice(0, 10);
      const { results } = await env.DB.prepare("SELECT day, e, COUNT(*) u, SUM(n) n FROM qev WHERE day >= ? AND vid NOT IN (SELECT vid FROM exvid) GROUP BY day, e ORDER BY day DESC").bind(since).all();
      // 다음 날 재방문: 어제 퀴즈를 연 기기 중 오늘도 연 비율
      const { results: R2 } = await env.DB.prepare("SELECT a.day, COUNT(*) u, SUM(CASE WHEN b.vid IS NOT NULL THEN 1 ELSE 0 END) back FROM qev a LEFT JOIN qev b ON b.vid = a.vid AND b.e = 'open' AND b.day = date(a.day, '+1 day') WHERE a.e = 'open' AND a.day >= ? GROUP BY a.day ORDER BY a.day DESC").bind(since).all();
      return json({ L: results || [], D1: R2 || [] });
    }
    return json({ error: "method" }, 405);
  }
  // 오늘의 상식: 공개는 승인된 것만 · 아침 7시(한국) 전에는 전날 것 · 운영자는 초안 보기·고치기·승인·다시 만들기
  if (route === "nq") {
    await nqEnsure(env);
    const day = nqDay(), h = new Date(Date.now() + 9 * 36e5).getUTCHours();
    if (method === "GET" && url.searchParams.get("adm")) {
      if (!(await isAdmin(env, request))) return json({ error: "admin" }, 403);
      const r = await env.DB.prepare("SELECT day, data, st, at, err FROM nq WHERE day = ?").bind(day).first();
      return json({ day, st: r ? r.st : null, L: r ? JSON.parse(r.data || "[]") : [], err: r ? r.err : null, at: r ? r.at : 0 }, 200, { "cache-control": "no-store" });
    }
    if (method === "GET") {
      const upto = h >= 7 ? day : nqDay(Date.now() - 864e5);
      const r = await env.DB.prepare("SELECT day, data FROM nq WHERE st = 1 AND day <= ? ORDER BY day DESC LIMIT 1").bind(upto).first();
      return json(r ? { day: r.day, L: JSON.parse(r.data || "[]") } : { day: null, L: [] }, 200, { "cache-control": "public, max-age=300" });
    }
    if (method === "POST") {
      if (!(await isAdmin(env, request))) return json({ error: "admin" }, 403);
      let b = {}; try { b = await request.json(); } catch {}
      if (b.gen) return json(await nqGen(env, day));
      const L = (Array.isArray(b.L) ? b.L : []).filter((x) => x && typeof x.q === "string" && Array.isArray(x.o) && x.o.length === 4).slice(0, 12)
        .map((x) => ({ q: String(x.q).slice(0, 80), o: x.o.map((o) => String(o).slice(0, 40)), e: String(x.e || "").slice(0, 200), t: String(x.t || "").slice(0, 90), u: /^https?:\/\//.test(String(x.u || "")) ? String(x.u) : "", s: String(x.s || "").slice(0, 40) }));
      if (!L.length) return json({ ok: 0, error: "empty" }, 400);
      await env.DB.prepare("INSERT INTO nq (day, data, news, st, at) VALUES (?, ?, '[]', 1, ?) ON CONFLICT(day) DO UPDATE SET data = excluded.data, st = 1, at = excluded.at").bind(day, JSON.stringify(L), Date.now()).run();
      return json({ ok: 1, n: L.length });
    }
    return json({ error: "method" }, 405);
  }
  // 부동산 기초 BEST: 최근 14일 가장 많은 기기가 푼 단원 하나 (기기 20대 미만이면 없음) · 개인 정보 없음
  if (route === "lrbest" && method === "GET") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS qev (day TEXT, e TEXT, vid TEXT, n INTEGER, PRIMARY KEY (day, e, vid))").run();
    const since = new Date(Date.now() + 9 * 36e5 - 14 * 864e5).toISOString().slice(0, 10);
    const r = await env.DB.prepare("SELECT e, COUNT(DISTINCT vid) u FROM qev WHERE day >= ? AND e LIKE 'lu\\_%' ESCAPE '\\' GROUP BY e ORDER BY u DESC LIMIT 1").bind(since).first();
    const ok = r && r.u >= 20;
    return json({ u: ok ? String(r.e).slice(3) : null, n: ok ? r.u : 0 }, 200, { "cache-control": "public, max-age=3600" });
  }
  // 내 퀴즈 진행(정복 지도·부동산 기초·경험치): 로그인한 사람만 계정에 저장 · 본인만 읽어요
  if (route === "prog") {
    const ss = await session(env, request); if (!ss || ss.provider === "guest") return json({ error: "login" }, 401);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS prog (uid TEXT PRIMARY KEY, data TEXT, at INTEGER)").run();
    if (method === "GET") { const r = await env.DB.prepare("SELECT data FROM prog WHERE uid = ?").bind(ss.uid).first(); let d = {}; try { d = JSON.parse((r && r.data) || "{}"); } catch {} return json({ d }, 200, { "cache-control": "no-store" }); }
    if (method === "POST") { const t = await request.text(); if (t.length > 80000) return json({ ok: 0 }, 413); let b; try { b = JSON.parse(t); } catch { return json({ ok: 0 }, 400); } if (!b || typeof b.d !== "object") return json({ ok: 0 }, 400);
      await env.DB.prepare("INSERT OR REPLACE INTO prog (uid, data, at) VALUES (?, ?, ?)").bind(ss.uid, JSON.stringify(b.d), Date.now()).run(); return json({ ok: 1 }); }
    return json({ error: "method" }, 405);
  }
  // 동네 퀴즈 주간 순위: 로그인 사용자의 이번 주(월요일 시작, 한국 시간) 최고 연속 정답만 저장
  if (route === "qz") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS qzs (wk TEXT, dong TEXT, uid TEXT, best INTEGER, lv INTEGER, at INTEGER, PRIMARY KEY (wk, dong, uid))").run();
    const k = new Date(Date.now() + 9 * 36e5), wk = new Date(k.getTime() - ((k.getUTCDay() + 6) % 7) * 864e5).toISOString().slice(0, 10);
    if (method === "POST") {
      const s = await session(env, request); if (!s || s.provider === "guest") return json({ ok: 0 }, 401);
      let b = {}; try { b = await request.json(); } catch {}
      const d = String(b.d || "").slice(0, 30), best = Math.floor(+b.best || 0), lv = Math.floor(+b.lv || 0);
      if (!d || best < 1 || best > 300 || lv < 2 || lv > 99) return json({ ok: 0 }, 400);
      await env.DB.prepare("INSERT INTO qzs (wk, dong, uid, best, lv, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (wk, dong, uid) DO UPDATE SET best = MAX(best, excluded.best), lv = excluded.lv, at = CASE WHEN excluded.best > best THEN excluded.at ELSE at END").bind(wk, d, s.uid, best, lv, Date.now()).run();
      if (Math.random() < 0.02) await env.DB.prepare("DELETE FROM qzs WHERE at < ?").bind(Date.now() - 70 * 864e5).run();
      return json({ ok: 1 });
    }
    if (method === "GET") {
      // 구 순위: ds=동1,동2,… (같은 구의 동 목록) · 한 사람은 가장 높은 기록 하나만
      // 서울 전체: 이번 주 한 사람당 가장 높은 연속 기록
      if (url.searchParams.get("all")) {
        const { results } = await env.DB.prepare("SELECT uid u, MAX(best) b, MAX(lv) lv, dong d FROM qzs WHERE wk = ? GROUP BY uid ORDER BY b DESC, MIN(at) ASC LIMIT 30").bind(wk).all();
        return json({ wk, L: results || [] }, 200, { "cache-control": "no-store" });
      }
      const ds = String(url.searchParams.get("ds") || "").split(",").map((x) => x.trim().slice(0, 30)).filter(Boolean).slice(0, 60);
      if (ds.length) {
        const { results } = await env.DB.prepare(`SELECT uid u, MAX(best) b, MAX(lv) lv, dong d FROM qzs WHERE wk = ? AND dong IN (${ds.map(() => "?").join(",")}) GROUP BY uid ORDER BY b DESC, MIN(at) ASC LIMIT 20`).bind(wk, ...ds).all();
        return json({ wk, L: results || [] }, 200, { "cache-control": "no-store" });
      }
      const d = String(url.searchParams.get("d") || "").slice(0, 30); if (!d) return json({ error: "d" }, 400);
      const { results } = await env.DB.prepare("SELECT uid u, best b, lv FROM qzs WHERE wk = ? AND dong = ? ORDER BY best DESC, at ASC LIMIT 10").bind(wk, d).all();
      return json({ wk, L: results || [] }, 200, { "cache-control": "no-store" });
    }
    return json({ error: "method" }, 405);
  }
  // 1:1 대결: 도전장(같은 10문제)을 먼저 만들어 보내고, 두 사람이 각자 풀어요 · 둘 다 끝나야 점수를 공개해요 · 로그인 없이 기기 id(vid)로
  if (route === "vs") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS vs (id TEXT PRIMARY KEY, d TEXT, qs TEXT, a_vid TEXT, a_uid TEXT, a_nick TEXT, a_sc INTEGER, a_ms INTEGER, a_res TEXT, b_vid TEXT, b_uid TEXT, b_nick TEXT, b_sc INTEGER, b_ms INTEGER, b_res TEXT, at INTEGER, bt INTEGER, ip TEXT)").run();
    try { await env.DB.prepare("ALTER TABLE vs ADD COLUMN p TEXT").run(); } catch {}
    const side = (r, k, show) => { const done = r[k + "_sc"] != null; return { nick: r[k + "_nick"] || "", done, ...(done && show ? { sc: r[k + "_sc"], ms: r[k + "_ms"], res: JSON.parse(r[k + "_res"] || "[]") } : {}) }; };
    const pub = (r, vid) => { if (!r) return r; const mine = vid && vid === r.a_vid ? "a" : vid && vid === r.b_vid ? "b" : "", open = r.a_sc != null && r.b_sc != null; return { id: r.id, d: r.d, qs: JSON.parse(r.qs || "[]"), mine, open, a: side(r, "a", open || mine === "a"), b: r.b_vid ? side(r, "b", open || mine === "b") : null, at: r.at }; };
    const okRes = (res, sc) => Array.isArray(res) && res.length === 10 && res.every((x) => x === 0 || x === 1) && res.reduce((a, x) => a + x, 0) === sc;
    const get = (id) => env.DB.prepare("SELECT * FROM vs WHERE id = ?").bind(id).first();
    // 다른 브라우저(카톡 안 브라우저 등)에서 열어도 같은 계정이면 내 쪽으로 봐요
    const eff = (r, vid, uid) => (!r || !uid || vid === r.a_vid || vid === r.b_vid) ? vid : uid === r.a_uid ? r.a_vid : uid === r.b_uid && r.b_vid ? r.b_vid : vid;
    if (method === "GET") {
      const vid = String(url.searchParams.get("vid") || "").slice(0, 40), id = String(url.searchParams.get("id") || ""), ids = String(url.searchParams.get("ids") || "");
      if (id) { if (!/^[a-f0-9]{8}$/.test(id)) return json({ error: "id" }, 400); const r = await get(id); if (!r) return json({ error: "none" }, 404);
        // 나중에 로그인했다면 내 쪽에 계정을 이어 둬요(알림을 받을 수 있게)
        if (vid && (vid === r.a_vid && !r.a_uid || vid === r.b_vid && !r.b_uid)) { const s2 = await session(env, request); if (s2 && s2.provider !== "guest") { const k = vid === r.a_vid ? "a" : "b"; await env.DB.prepare(`UPDATE vs SET ${k}_uid = ? WHERE id = ? AND ${k}_uid IS NULL`).bind(s2.uid, id).run(); } }
        let ev = vid; if (vid !== r.a_vid && vid !== r.b_vid && (r.a_uid || r.b_uid)) { const s3 = await session(env, request); if (s3 && s3.provider !== "guest") ev = eff(r, vid, s3.uid); }
        return json(pub(r, ev), 200, { "cache-control": "no-store" }); }
      const L = ids.split(",").filter((x) => /^[a-f0-9]{8}$/.test(x)).slice(0, 10); if (!L.length || !vid) return json({ L: [] });
      // 처음엔 로그인 없이 풀었다가 나중에 가입했다면, 비어 있던 내 이름을 채워 둬요 (상대 화면에 '친구' 대신 이름이 보이게)
      { const nk = String(url.searchParams.get("nk") || "").trim().slice(0, 20); if (nk) { const q = L.map(() => "?").join(","); for (const k of ["a", "b"]) await env.DB.prepare(`UPDATE vs SET ${k}_nick = ? WHERE ${k}_vid = ? AND (${k}_nick IS NULL OR ${k}_nick = '') AND id IN (${q})`).bind(nk, vid, ...L).run(); } }
      const { results } = await env.DB.prepare(`SELECT id, d, a_vid, b_vid, a_nick, a_sc, b_nick, b_sc, at, bt FROM vs WHERE (a_vid = ? OR b_vid = ?) AND id IN (${L.map(() => "?").join(",")})`).bind(vid, vid, ...L).all();
      return json({ L: (results || []).map((x) => { const m = x.a_vid === vid ? "a" : "b", open = x.a_sc != null && x.b_sc != null; return { id: x.id, d: x.d, mine: m, open, myd: (m === "a" ? x.a_sc : x.b_sc) != null, opd: (m === "a" ? x.b_sc : x.a_sc) != null, op: m === "a" ? x.b_nick || "" : x.a_nick || "", my: open ? (m === "a" ? x.a_sc : x.b_sc) : null, ops: open ? (m === "a" ? x.b_sc : x.a_sc) : null, t: +x.bt || +x.at || 0, j: !!x.b_vid }; }) }, 200, { "cache-control": "no-store" });
    }
    if (method === "POST") {
      let b = {}; try { b = await request.json(); } catch {}
      let vid = String(b.vid || "").slice(0, 40); const nick = String(b.nick || "").replace(/[<>"&]/g, "").slice(0, 16), ip = request.headers.get("cf-connecting-ip") || "";
      if (!vid) return json({ error: "bad" }, 400);
      const s = await session(env, request), uid = s ? s.uid : null, ruid = s && s.provider !== "guest" ? s.uid : null;
      // 같은 문제로 다른 친구에게도: 내 쪽 기록(있으면)을 그대로 쓰는 새 1:1 도전장 · 묶음은 처음 도전장(p)으로 이어요
      if (b.from) {
        const f = String(b.from); if (!/^[a-f0-9]{8}$/.test(f)) return json({ error: "id" }, 400);
        const r = await get(f); if (!r) return json({ error: "none" }, 404); vid = eff(r, vid, ruid);
        const k = r.a_vid === vid ? "a" : r.b_vid === vid ? "b" : ""; if (!k) return json({ error: "taken" }, 409);
        const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM vs WHERE (ip = ? OR a_vid = ?) AND at > ?").bind(ip, vid, Date.now() - 864e5).first();
        if (n && n.n >= 40) return json({ error: "daily limit" }, 429);
        const id = rid(4);
        await env.DB.prepare("INSERT INTO vs (id, d, qs, a_vid, a_uid, a_nick, a_sc, a_ms, a_res, at, ip, p) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(id, r.d, r.qs, vid, uid || r[k + "_uid"], nick || r[k + "_nick"] || "", r[k + "_sc"], r[k + "_ms"], r[k + "_res"], Date.now(), ip, r.p || r.id).run();
        return json({ ok: 1, id });
      }
      // 도전장 만들기(문제만)
      if (!b.id) {
        const d = String(b.d || "").slice(0, 30), qs = JSON.stringify(b.qs || []);
        if (!d || !Array.isArray(b.qs) || b.qs.length !== 10 || qs.length > 30000) return json({ error: "bad" }, 400);
        const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM vs WHERE (ip = ? OR a_vid = ?) AND at > ?").bind(ip, vid, Date.now() - 864e5).first();
        if (n && n.n >= 40) return json({ error: "daily limit" }, 429);
        const id = rid(4);
        await env.DB.prepare("INSERT INTO vs (id, d, qs, a_vid, a_uid, a_nick, at, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, d, qs, vid, uid, nick, Date.now(), ip).run();
        return json({ ok: 1, id });
      }
      const id = String(b.id); if (!/^[a-f0-9]{8}$/.test(id)) return json({ error: "id" }, 400);
      let r = await get(id); if (!r) return json({ error: "none" }, 404); vid = eff(r, vid, ruid);
      // 도전 받기: 먼저 받은 한 사람만(1:1)
      if (b.join) {
        if (r.a_vid !== vid && !r.b_vid) { await env.DB.prepare("UPDATE vs SET b_vid = ?, b_uid = ?, b_nick = ?, bt = ? WHERE id = ? AND b_vid IS NULL").bind(vid, uid, nick, Date.now(), id).run(); r = await get(id); }
        // 도전을 받으면 보낸 사람에게 한 번 알려요
        if (r.b_vid === vid && r.bt && Date.now() - r.bt < 5000 && r.a_uid) { const job = sendTo(env, r.a_uid, { t: `${nick || "친구"}님이 도전을 받았어요`, b: `${String(r.d || "").replace(/\(.*\)/, "")} 문제 10개 · 둘 다 풀면 점수가 공개돼요`, u: `/#vs-${id}` }, url.origin).catch(() => 0); if (ctx && ctx.waitUntil) ctx.waitUntil(job); }
        if (r.a_vid !== vid && r.b_vid !== vid) return json({ error: "taken" }, 409);
        return json(pub(r, vid));
      }
      // 점수 내기(한 번만)
      const sc = Math.floor(+b.sc), ms = Math.floor(+b.ms || 0);
      if (!(sc >= 0 && sc <= 10) || !(ms >= 0 && ms < 36e5) || !okRes(b.res, sc)) return json({ error: "bad" }, 400);
      const k = r.a_vid === vid ? "a" : r.b_vid === vid ? "b" : "";
      if (!k) return json({ error: "taken" }, 409);
      const first = r[k + "_sc"] == null;
      if (first) await env.DB.prepare(`UPDATE vs SET ${k}_sc = ?, ${k}_ms = ?, ${k}_res = ?, ${k}_uid = COALESCE(${k}_uid, ?)${k === "b" ? ", b_nick = ?" : ""} WHERE id = ? AND ${k}_sc IS NULL`).bind(...(k === "b" ? [sc, ms, JSON.stringify(b.res), uid, nick, id] : [sc, ms, JSON.stringify(b.res), uid, id])).run();
      // 같은 묶음에서 내가 보낸 다른 도전장에도 이 기록을 채워요(다시 풀 필요 없게)
      const extra = [];
      if (first) { const root = r.p || r.id; const { results: SIB } = await env.DB.prepare("SELECT id, b_uid, b_sc, b_vid FROM vs WHERE (id = ? OR p = ?) AND id <> ? AND a_vid = ? AND a_sc IS NULL").bind(root, root, id, vid).all();
        for (const x of SIB || []) { await env.DB.prepare("UPDATE vs SET a_sc = ?, a_ms = ?, a_res = ? WHERE id = ? AND a_sc IS NULL").bind(sc, ms, JSON.stringify(b.res), x.id).run(); if (x.b_uid && x.b_vid) extra.push([x.id, x.b_uid, x.b_sc != null]); } }
      for (const [xid, xu, dn2] of extra) { const nk = (k === "a" ? r.a_nick : r.b_nick) || nick || "친구", job = sendTo(env, xu, dn2 ? { t: "1:1 대결 결과가 나왔어요", b: `${nk}님과의 대결 · 누가 이겼을까요?`, u: `/#vs-${xid}` } : { t: `${nk}님이 대결 문제를 다 풀었어요`, b: "문제 10개 · 이제 내 차례예요", u: `/#vs-${xid}` }, url.origin).catch(() => 0); if (ctx && ctx.waitUntil) ctx.waitUntil(job); }
      const r2 = await get(id);
      // 상대에게 알림(알림을 켠 로그인 사용자만): 상대도 끝냈으면 결과 공개, 아니면 '내 차례'
      const o = k === "a" ? "b" : "a", ou = r2[o + "_uid"];
      if (first && ou && r2[o + "_vid"]) {
        const nk = (k === "a" ? r2.a_nick : r2.b_nick) || "친구", dn = String(r2.d || "").replace(/\(.*\)/, ""), done = r2[o + "_sc"] != null;
        const msg = done ? { t: "1:1 대결 결과가 나왔어요", b: `${nk}님과 ${dn} 대결 · 누가 이겼을까요?`, u: `/#vs-${id}` } : { t: `${nk}님이 대결 문제를 다 풀었어요`, b: `${dn} 문제 10개 · 이제 내 차례예요`, u: `/#vs-${id}` };
        const job = sendTo(env, ou, msg, url.origin).catch(() => 0);
        if (ctx && ctx.waitUntil) ctx.waitUntil(job); else await job;
      }
      return json(pub(r2, vid));
    }
    return json({ error: "method" }, 405);
  }
  // 정복 순위: 정복한 동 수 (누적) · 로그인 · Lv.3 이상
  if (route === "qcr") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS qcr2 (uid TEXT PRIMARY KEY, n INTEGER, lv INTEGER, d TEXT, at INTEGER)").run();
    if (method === "POST") {
      const s = await session(env, request); if (!s || s.provider === "guest") return json({ ok: 0 }, 401);
      let b = {}; try { b = await request.json(); } catch {}
      const n = Math.floor(+b.n || 0), lv = Math.floor(+b.lv || 0), d = String(b.d || "").slice(0, 30);
      if (n < 0 || n > 400 || lv < 2 || lv > 99) return json({ ok: 0 }, 400);
      await env.DB.prepare("INSERT INTO qcr2 (uid, n, lv, d, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (uid) DO UPDATE SET at = CASE WHEN excluded.n > n THEN excluded.at ELSE at END, n = MAX(n, excluded.n), lv = excluded.lv, d = excluded.d").bind(s.uid, n, lv, d, Date.now()).run();
      return json({ ok: 1 });
    }
    if (method === "GET") {
      const { results } = await env.DB.prepare("SELECT uid u, n b, lv, d FROM qcr2 WHERE n > 0 ORDER BY n DESC, at ASC LIMIT 30").all();
      return json({ L: results || [] }, 200, { "cache-control": "no-store" });
    }
    return json({ error: "method" }, 405);
  }
  if (route === "tap") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS tap (k TEXT, vid TEXT, a TEXT, at INTEGER, ip TEXT, PRIMARY KEY (k, vid))").run();
    try { await env.DB.prepare("ALTER TABLE tap ADD COLUMN r INTEGER DEFAULT 0").run(); } catch {}
    const okK = (k) => /^(tq|ch|mr|bg|st):[A-Za-z0-9_|:.-]{3,100}$/.test(k || "");
    const okA = (a) => /^[a-z0-9]{1,4}$/.test(a || "");
    const tally = async (ks, vid) => {
      const out = {};
      for (const k of ks) out[k] = { n: 0, v: {}, mine: null };
      if (!ks.length) return out;
      const qs = ks.map(() => "?").join(",");
      const { results } = await env.DB.prepare(`SELECT k, a, COUNT(*) AS n FROM tap WHERE k IN (${qs}) GROUP BY k, a`).bind(...ks).all();
      for (const r of results) { const o = out[r.k]; if (o) { o.v[r.a] = r.n; o.n += r.n; } }
      const { results: rr } = await env.DB.prepare(`SELECT k, COUNT(*) AS n FROM tap WHERE r = 1 AND k IN (${qs}) GROUP BY k`).bind(...ks).all();
      for (const r of rr) if (out[r.k]) out[r.k].nr = r.n;
      if (vid) { const { results: m } = await env.DB.prepare(`SELECT k, a FROM tap WHERE vid = ? AND k IN (${qs})`).bind(vid, ...ks).all(); for (const r of m) if (out[r.k]) out[r.k].mine = r.a; }
      return out;
    };
    if (method === "GET") {
      const ks = [...new Set((url.searchParams.get("ks") || "").split(",").filter(okK))].slice(0, 60), vid = (url.searchParams.get("vid") || "").slice(0, 24);
      return json(await tally(ks, /^[a-z0-9]{8,24}$/.test(vid) ? vid : ""), 200, { "cache-control": "no-store" });
    }
    if (method === "POST") {
      const b = await request.json().catch(() => ({}));
      const k = b.k, vid = String(b.vid || "").slice(0, 24), a = b.a == null ? null : String(b.a);
      if (!okK(k) || !/^[a-z0-9]{8,24}$/.test(vid) || (a !== null && !okA(a))) return json({ error: "bad" }, 400);
      if (a === null) { await env.DB.prepare("DELETE FROM tap WHERE k = ? AND vid = ?").bind(k, vid).run(); return json((await tally([k], vid))[k]); }
      const ipRaw = request.headers.get("cf-connecting-ip") || "";
      const ip = ipRaw ? [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ipRaw + (env.ADMIN_KEY || ""))))].slice(0, 8).map((z) => z.toString(16).padStart(2, "0")).join("") : "";
      if (ip) { const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM tap WHERE ip = ? AND at > ?").bind(ip, Date.now() - 864e5).first(); if (r && r.n >= 300) return json({ error: "limit" }, 429); }
      // 주민 표: 로그인했고 이 단지를 '내 단지'로 등록한 사람만 (주민 한 줄 투표 tq: · 응원 ch:)
      let res = 0;
      if (k.startsWith("tq:") || k.startsWith("ch:")) {
        const cid = k.split(":")[1], u = await session(env, request);
        if (u) { const row = await env.DB.prepare("SELECT data FROM ratings WHERE uid = ?").bind(u.uid).first(); try { const d = row && JSON.parse(row.data); if (d && d.home && d.home.cid === cid) res = 1; } catch {} }
      }
      // 우리 단지 응원(ch:)은 주민만
      if (k.startsWith("ch:") && !res) return json({ error: "res" }, 403);
      const wasT = k.startsWith("mr:") || k.startsWith("st:") ? await env.DB.prepare("SELECT 1 AS x FROM tap WHERE k = ? AND vid = ?").bind(k, vid).first() : null;
      await env.DB.prepare("INSERT INTO tap (k, vid, a, at, ip, r) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(k, vid) DO UPDATE SET a = excluded.a, at = excluded.at, r = excluded.r").bind(k, vid, a, Date.now(), ip, res).run();
      // 내 한마디에 공감이 달리면 쓴 사람에게 알림 (한마디 하나당 3시간에 한 번까지 · 실제로 그 한마디를 쓴 사람만)
      if (k.startsWith("mr:") && !wasT) {
        const job = (async () => {
          const i = k.lastIndexOf(":"), dk = k.slice(3, i), au = k.slice(i + 1), [da, db, dt] = dk.split("|");
          if (!au || !da || !db) return;
          const u = await session(env, request); if (u && u.uid === au) return;
          const row = await env.DB.prepare("SELECT data FROM ratings WHERE uid = ?").bind(au).first(); let d = {}; try { d = row ? JSON.parse(row.data) : {}; } catch {}
          const v = d.duel && d.duel[dk]; if (!v || !v.m) return;
          await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_log (k TEXT PRIMARY KEY, at INTEGER)").run();
          const ins = await env.DB.prepare("INSERT OR IGNORE INTO push_log (k, at) VALUES (?, ?)").bind(`mr|${dk}|${au}|${Math.floor(Date.now() / 108e5)}`, Date.now()).run();
          if (!ins.meta || !ins.meta.changes) return;
          const r2 = await env.DB.prepare("SELECT COUNT(*) AS n FROM tap WHERE k = ? AND a IS NOT NULL").bind(k).first(), cnt = r2 ? r2.n : 1;
          const memo = String(v.m).slice(0, 24);
          await sendTo(env, au, { t: `내 한마디에 공감 ${cnt}개`, b: `"${memo}${String(v.m).length > 24 ? "…" : ""}" · 다른 사람들 반응 보러 가기`, u: "/#duel-" + da + "-" + db + (dt ? "-" + dt : "") }, new URL(request.url).origin);
        })().catch(() => {});
        if (ctx && ctx.waitUntil) ctx.waitUntil(job); else await job;
      }
      // 내 이야기에 공감이 달리면 쓴 사람에게 (이야기 하나당 3시간에 한 번까지)
      if (k.startsWith("st:") && !wasT && a) {
        const job = (async () => {
          const [, uk, sid] = k.split(":"), au = await uidOfKey(env, uk); if (!au) return;
          const u = await session(env, request); if (u && u.uid === au) return;
          const row = await env.DB.prepare("SELECT data FROM ratings WHERE uid = ?").bind(au).first(); let d = {}; try { d = row ? JSON.parse(row.data) : {}; } catch {}
          const v = d.story && d.story[sid]; if (!v || typeof v.t !== "string") return;
          if (!(await pushOnce(env, `stl|${k}|${Math.floor(Date.now() / 108e5)}`))) return;
          const r2 = await env.DB.prepare("SELECT COUNT(*) AS n FROM tap WHERE k = ? AND a IS NOT NULL").bind(k).first();
          await sendTo(env, au, { t: `내 이야기에 공감 ${r2 ? r2.n : 1}개`, b: `"${snip(v.t)}"`, u: v.cid ? "/#score-" + v.cid : "/#talk-" + encodeURIComponent(v.g || "") }, new URL(request.url).origin);
        })().catch(() => {});
        if (ctx && ctx.waitUntil) ctx.waitUntil(job); else await job;
      }
      return json((await tally([k], vid))[k]);
    }
  }
  // 민심 순위용: 로그인 없이 누른 맞대결 표를 단지별로 모아 5분 캐시 (주제 맞대결은 빼요)
  if (route === "dvsum" && method === "GET") {
    const body = await cached(env, "dvsum", 300e3, async () => {
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS dv (k TEXT, vid TEXT, p TEXT, at INTEGER, ip TEXT, PRIMARY KEY (k, vid))").run();
      const { results } = await env.DB.prepare("SELECT k, p, COUNT(*) AS n FROM dv WHERE k NOT LIKE '%|%|%' GROUP BY k, p LIMIT 20000").all();
      const S = {};
      for (const r of results || []) (S[r.k] = S[r.k] || {})[r.p] = r.n;
      return JSON.stringify({ S });
    });
    return new Response(body, { headers: { "content-type": "application/json", "cache-control": "public, max-age=120" } });
  }

  // 이번 주 움직인 맞대결의 익명 표 (접전·이변 카드용) · 5분 캐시
  if (route === "dvhot" && method === "GET") {
    try {
      const wk = Date.now() - 7 * 864e5;
      const { results } = await env.DB.prepare("SELECT k, p, COUNT(*) AS n FROM dv WHERE k IN (SELECT DISTINCT k FROM dv WHERE at > ? LIMIT 300) AND p IS NOT NULL GROUP BY k, p").bind(wk).all();
      const o = {};
      for (const r of results || []) (o[r.k] = o[r.k] || {})[r.p] = r.n;
      return json(o, 200, { "cache-control": "public, max-age=300" });
    } catch { return json({}, 200); }
  }
  if (route === "dv") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS dv (k TEXT, vid TEXT, p TEXT, at INTEGER, ip TEXT, PRIMARY KEY (k, vid))").run();
    const okK = (k) => /^[A-Za-z0-9]{4,20}\|[A-Za-z0-9]{4,20}(\|[a-z0-9]{1,8})?$/.test(k || "");
    const tally = async (k, vid) => {
      const { results } = await env.DB.prepare("SELECT p, COUNT(*) AS n FROM dv WHERE k = ? GROUP BY p").bind(k).all();
      const v = {}; let n = 0;
      for (const r of results) { v[r.p] = r.n; n += r.n; }
      const me = vid ? await env.DB.prepare("SELECT p FROM dv WHERE k = ? AND vid = ?").bind(k, vid).first() : null;
      return { n, v, mine: me ? me.p : null };
    };
    if (method === "GET") {
      const k = url.searchParams.get("k"), vid = (url.searchParams.get("vid") || "").slice(0, 24);
      if (!okK(k)) return json({ error: "bad" }, 400);
      return json(await tally(k, vid), 200, { "cache-control": "no-store" });
    }
    if (method === "POST") {
      const b = await request.json().catch(() => ({}));
      const k = b.k, vid = String(b.vid || "").slice(0, 24), p = b.p == null ? null : String(b.p);
      if (!okK(k) || !/^[a-z0-9]{8,24}$/.test(vid)) return json({ error: "bad" }, 400);
      const [x, y] = k.split("|");
      if (p !== null && p !== x && p !== y) return json({ error: "bad" }, 400);
      if (p === null) { await env.DB.prepare("DELETE FROM dv WHERE k = ? AND vid = ?").bind(k, vid).run(); return json(await tally(k, vid)); }
      const ipRaw = request.headers.get("cf-connecting-ip") || "", ip = ipRaw ? [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ipRaw + (env.ADMIN_KEY || ""))))].slice(0, 8).map((z) => z.toString(16).padStart(2, "0")).join("") : "";
      const had = await env.DB.prepare("SELECT p FROM dv WHERE k = ? AND vid = ?").bind(k, vid).first();
      if (!had && ip) {
        const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM dv WHERE k = ? AND ip = ? AND at > ?").bind(k, ip, Date.now() - 864e5).first();
        if (r && r.n >= 5) return json({ error: "limit" }, 429);
      }
      await env.DB.prepare("INSERT INTO dv (k, vid, p, at, ip) VALUES (?, ?, ?, ?, ?) ON CONFLICT(k, vid) DO UPDATE SET p = excluded.p, at = excluded.at").bind(k, vid, p, Date.now(), ip).run();
      return json(await tally(k, vid));
    }
  }

  // 분양·청약 (청약홈)
  if (route === "presale" && method === "GET") {
    return new Response(await cached(env, "presale", 3600e3, presaleJson), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=600" } });
  }
  // 입주 예정 단지 (청약홈 분양 공고 · 순위에는 안 들어가요)
  if (route === "plans" && method === "GET") {
    return new Response(await cached(env, "plans", 3600e3, plansJson), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=600" } });
  }
  // 우리 집 알림 지금 한 번 돌리기 (운영자): /api/admin/homenote?run=1 · 주간 요약은 &digest=1
  // 운영자: 우리 집으로 등록된 단지 (대표 사진 대기열 1단계)
  if (route === "admin/homecids" && method === "GET") {
    if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
    const { results } = await env.DB.prepare("SELECT data FROM ratings WHERE data LIKE '%\"home\"%'").all();
    const H = {};
    for (const r of results || []) { try { const h = JSON.parse(r.data).home; if (h && h.cid) H[h.cid] = (H[h.cid] || 0) + 1; } catch { /* 깨진 문서 */ } }
    return json(Object.keys(H).sort((a, b) => H[b] - H[a]), 200, { "cache-control": "no-store" });
  }
  if (route === "admin/homenote" && method === "GET") {
    if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
    const o = new URL(request.url).origin;
    return json(url.searchParams.get("digest") ? await weeklyDigest(env, o) : await homeNotify(env, o), 200, { "cache-control": "no-store" });
  }
  // 주변 개발 계획 (서울시 정비사업 현황 · 순위와 무관한 참고 정보)
  if (route === "rebuild" && method === "GET") {
    return new Response(await cached(env, "rebuild", 3600e3, rebuildJson), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=1800" } });
  }
  // 운영자: /api/admin/rebuild (상태) · ?run=1 (좌표 더 채우기) · &force=1 (목록 새로 받기)
  if (route === "admin/rebuild" && method === "GET") {
    if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
    if (url.searchParams.get("run")) { const r = await runRebuild(env, 40, !!url.searchParams.get("force")); await bust(env, "rebuild"); return json(r, 200, { "cache-control": "no-store" }); }
    return json(await rebuildStatus(env), 200, { "cache-control": "no-store" });
  }
  if (route === "admin/plans") {
    if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
    // 주소창에서 바로: /api/admin/plans?run=1 (목록 새로 받기는 &force=1)
    if (method === "GET" && url.searchParams.get("run")) { const r = await runPlans(env, 40, !!url.searchParams.get("force")); await bust(env, "plans"); return json(r, 200, { "cache-control": "no-store" }); }
    if (method === "GET") return json(await plansStatus(env), 200, { "cache-control": "no-store" });
  }
  // 검색 페이지 데이터: 운영자 앱이 계산한 점수·순위 스냅샷을 올려요
  if (route === "admin/seo" && method === "POST") {
    if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
    const b = await request.text();
    if (b.length > 3e6) return json({ error: "too large" }, 413);
    return json(await seoSave(env, b));
  }
  if (route === "admin/presale") {
    if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
    if (method === "GET" && url.searchParams.get("ping")) return json(await presalePing(env), 200, { "cache-control": "no-store" });
    // 주소창에서 바로 한 번 돌리기: /api/admin/presale?run=1
    if (method === "GET" && url.searchParams.get("run")) { const r = await runPresale(env); await bust(env, "presale"); return json(r, 200, { "cache-control": "no-store" }); }
    if (method === "GET") return json(await presaleStatus(env), 200, { "cache-control": "no-store" });
    if (method === "POST") {
      const r = await runPresale(env);
      await bust(env, "presale");
      return json(r);
    }
  }

  if (route === "admin/sync") {
    if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
    const pg = url.searchParams.get("ping");
    if (method === "GET" && (pg === "rent" || pg === "silv")) return json(await molitPing2(env, pg), 200, { "cache-control": "no-store" });
    if (method === "GET" && pg) return json(await molitPing(env), 200, { "cache-control": "no-store" });
    if (method === "GET") return json(await syncStatus(env, !!url.searchParams.get("lite")), 200, { "cache-control": "no-store" });
    if (method === "POST" && url.searchParams.get("tmap")) {
      const b = await request.json().catch(() => ({}));
      return json(await tmapSet(env, b.key, b.k || ""));
    }
    if (method === "POST") {
      const n = Math.max(1, Math.min(3, +url.searchParams.get("n") || 1));
      return json(await runSync(env, n));
    }
  }

  // 단지 대표 로드뷰 각도 (운영자가 지정)
  // 짧은 공유 링크: 맞춤 대장 결과(#fs-·#qs-)를 /m/아이디로. 카톡 미리보기에 Top 3가 보이게
  // 릴스 유입 집계: 기기(무작위 id)마다 같은 이벤트는 한 번만 세요
  if (route === "ref" && method === "POST") {
    let b = {}; try { b = await request.json(); } catch { /* 빈 요청 */ }
    const r = String(b.r || ""), a = String(b.a || ""), ev = String(b.ev || "");
    if (!/^[A-Za-z0-9_-]{1,24}$/.test(r) || !/^[a-z0-9]{4,16}$/.test(a) || !["visit", "quick", "vote", "login", "play", "home"].includes(ev)) return json({ error: "bad" }, 400);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS refev (r TEXT, ev TEXT, aid TEXT, at INTEGER, PRIMARY KEY (r, ev, aid))").run();
    await env.DB.prepare("INSERT OR IGNORE INTO refev (r, ev, aid, at) VALUES (?, ?, ?, ?)").bind(r, ev, a, Date.now()).run();
    return json({ ok: 1 });
  }
  // 운영자 기기 등록: 이 기기의 방문·참여는 운영 현황 숫자에서 빠져요 (운영자만)
  if (route === "exme" && method === "POST") {
    if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
    let b = {}; try { b = await request.json(); } catch {}
    const vid = String(b.vid || "");
    if (!/^[a-z0-9]{8,24}$/.test(vid)) return json({ ok: 0 }, 400);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS exvid (vid TEXT PRIMARY KEY, at INTEGER)").run();
    await env.DB.prepare("INSERT OR IGNORE INTO exvid (vid, at) VALUES (?, ?)").bind(vid, Date.now()).run();
    return json({ ok: 1 });
  }
  if (route === "admin/refs" && method === "GET") {
    if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS refev (r TEXT, ev TEXT, aid TEXT, at INTEGER, PRIMARY KEY (r, ev, aid))").run();
    const { results } = await env.DB.prepare("SELECT r, ev, COUNT(*) n, MAX(at) last FROM refev WHERE at > ? GROUP BY r, ev").bind(Date.now() - 90 * 864e5).all();
    const M = {};
    for (const x of results || []) { const o = (M[x.r] = M[x.r] || { r: x.r, last: 0 }); o[x.ev] = x.n; o.last = Math.max(o.last, x.last); }
    return json(Object.values(M).sort((p, q) => q.last - p.last).slice(0, 50), 200, { "cache-control": "no-store" });
  }
  // 월드컵 공유 짧은 주소: 긴 ?w=&f=&c= 묶음을 8자리 id로 (id는 앱이 정하고, 공유 창을 바로 띄우려고 저장은 뒤에서 해요)
  if (route === "qsl" && method === "POST") {
    let b = {}; try { b = await request.json(); } catch { /* 빈 요청 */ }
    const id = String(b.id || ""), q = String(b.q || "");
    if (!/^[a-f0-9]{8}$/.test(id) || !/^[A-Za-z0-9_=&,-]{3,700}$/.test(q)) return json({ error: "bad" }, 400);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS qsl (id TEXT PRIMARY KEY, q TEXT, at INTEGER)").run();
    await env.DB.prepare("INSERT OR IGNORE INTO qsl (id, q, at) VALUES (?, ?, ?)").bind(id, q, Date.now()).run();
    return json({ id });
  }
  if (route === "shl" && method === "POST") {
    let b = {}; try { b = await request.json(); } catch { /* 빈 요청 */ }
    const h = String(b.h || ""), t = String(b.t || "").slice(0, 80), d = String(b.d || "").slice(0, 160);
    if (!/^(fs|qs)-[A-Za-z0-9_.~-]{1,1800}$/.test(h)) return json({ error: "bad" }, 400);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS shl (id TEXT PRIMARY KEY, h TEXT, t TEXT, d TEXT, at INTEGER)").run();
    const old = await env.DB.prepare("SELECT id FROM shl WHERE h = ? AND t = ? LIMIT 1").bind(h, t).first();
    if (old) return json({ id: old.id });
    const id = rid(4);
    await env.DB.prepare("INSERT INTO shl (id, h, t, d, at) VALUES (?, ?, ?, ?, ?)").bind(id, h, t, d, Date.now()).run();
    return json({ id });
  }
  if (route === "gates" && method === "GET") {
    const cid = url.searchParams.get("cid") || "";
    if (!/^[A-Za-z0-9]{4,20}$/.test(cid)) return json([]);
    try {
      const { results } = await env.DB.prepare("SELECT id, at FROM gate WHERE cid = ? ORDER BY at DESC LIMIT 6").bind(cid).all();
      return json(results || []);
    } catch { return json([]); }
  }
  if (route === "views" || route.startsWith("views/")) {
    if (!globalThis.__viewsCol) { try { await env.DB.prepare("CREATE TABLE IF NOT EXISTS views (cid TEXT PRIMARY KEY, pano INTEGER, pan REAL, tilt REAL, zoom REAL, updated INTEGER)").run(); await env.DB.prepare("ALTER TABLE views ADD COLUMN photo TEXT").run(); } catch {} globalThis.__viewsCol = 1; }
    if (route === "views" && method === "GET") {
      const v = await cached(env, "views", 3600e3, async () => {
        await env.DB.prepare("CREATE TABLE IF NOT EXISTS views (cid TEXT PRIMARY KEY, pano INTEGER, pan REAL, tilt REAL, zoom REAL, updated INTEGER)").run();
        const { results } = await env.DB.prepare("SELECT * FROM views").all();
        const o = {};
        const L = {}, N = {}, P = {}, V = {};
        for (const r of results) { o[r.cid] = r.photo ? [r.pano, r.pan, r.tilt, r.zoom, r.photo] : [r.pano, r.pan, r.tilt, r.zoom]; if (r.la && r.ln) L[r.cid] = [r.la, r.ln]; if (r.nm) N[r.cid] = r.nm; if (r.pla && r.pln) P[r.cid] = [r.pla, r.pln]; if (r.nv === 1 || r.nv === 0) V[r.cid] = r.nv; }
        // 운영자가 고친 단지 위치 (원본 좌표가 다른 단지를 가리킬 때)
        o._loc = L; o._nm = N; o._pp = P;
        // 여기 어디 문제용: 대표 사진에 단지 이름이 보이는지 (1 보임 → 문제에서 빼요, 0 안 보임)
        o._nv = V;
        // 로드뷰 바로 열기용 지점 번호(사진이 아니라 번호만) · 운영자 기기가 미리 찾아 둬요
        const A = {}; for (const r of results) if (r.ap) A[r.cid] = r.ap; o._ap = A;
        return o;
      });
      return new Response(v, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=60" } });
    }
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS views (cid TEXT PRIMARY KEY, pano INTEGER, pan REAL, tilt REAL, zoom REAL, updated INTEGER)").run();
    const cid = route.slice(6);
    // 여러 단지의 로드뷰 지점 번호를 한 번에 저장 (운영자만) · 대표로 고른 사진은 건드리지 않아요
    if (cid === "_ap" && method === "POST") {
      if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
      let d; try { d = await request.json(); } catch { return json({ error: "bad json" }, 400); }
      try { await env.DB.prepare("ALTER TABLE views ADD COLUMN ap INTEGER").run(); } catch {}
      const E = Object.entries((d && d.m) || {}).filter(([k, v]) => /^[A-Za-z0-9]{4,20}$/.test(k) && Number.isInteger(v) && v > 0).slice(0, 300);
      if (E.length) await env.DB.batch(E.map(([k, v]) => env.DB.prepare("INSERT INTO views (cid, pano, pan, tilt, zoom, updated, ap) VALUES (?, 0, 0, 0, 0, ?, ?) ON CONFLICT(cid) DO UPDATE SET ap=excluded.ap").bind(k, Date.now(), v)));
      await bust(env, "views");
      return json({ ok: true, n: E.length });
    }
    if (!/^[A-Za-z0-9]{4,20}$/.test(cid)) return json({ error: "bad id" }, 400);
    if (!(await isAdmin(env, request))) return json({ error: "admin only" }, 403);
    if (method === "DELETE") {
      await env.DB.prepare("DELETE FROM views WHERE cid = ?").bind(cid).run(); await bust(env, "views");
      return json({ ok: true });
    }
    if (method === "PUT") {
      let d;
      try { d = await request.json(); } catch { return json({ error: "bad json" }, 400); }
      const n = (v) => (typeof v === "number" && isFinite(v) ? v : 0);
      // 단지 위치 고치기: 서울 범위 안의 좌표만 · 골라 둔 대표 로드뷰는 그대로 둬요
      if (typeof d.la === "number" && typeof d.ln === "number") {
        try { await env.DB.prepare("ALTER TABLE views ADD COLUMN la REAL").run(); } catch {}
        try { await env.DB.prepare("ALTER TABLE views ADD COLUMN ln REAL").run(); } catch {}
        if (!(d.la > 37.3 && d.la < 37.8 && d.ln > 126.7 && d.ln < 127.3)) return json({ error: "range" }, 400);
        await env.DB.prepare("INSERT INTO views (cid, pano, pan, tilt, zoom, updated, la, ln) VALUES (?, 0, 0, 0, 0, ?, ?, ?) ON CONFLICT(cid) DO UPDATE SET la=excluded.la, ln=excluded.ln, updated=excluded.updated")
          .bind(cid, Date.now(), d.la, d.ln).run();
        // 흔히 부르는 단지 이름으로 바꾸기 (옛 이름은 검색용으로 남아요)
        if (typeof d.nm === "string") {
          try { await env.DB.prepare("ALTER TABLE views ADD COLUMN nm TEXT").run(); } catch {}
          const nm = d.nm.replace(/[<>"]/g, "").trim().slice(0, 30);
          await env.DB.prepare("UPDATE views SET nm = ? WHERE cid = ?").bind(nm || null, cid).run();
        }
        await bust(env, "views");
        return json({ ok: true });
      }
      // 대표 사진에 단지 이름(문주·간판)이 보이는지 표시
      if (d.nv === 0 || d.nv === 1 || d.nv === null) {
        try { await env.DB.prepare("ALTER TABLE views ADD COLUMN nv INTEGER").run(); } catch {}
        await env.DB.prepare("UPDATE views SET nv = ? WHERE cid = ?").bind(d.nv, cid).run(); await bust(env, "views");
        return json({ ok: true });
      }
      if (typeof d.photo === "string") {
        const ph = /^[a-z0-9]{8,24}$/.test(d.photo) ? d.photo : null;
        await env.DB.prepare("INSERT INTO views (cid, pano, pan, tilt, zoom, updated, photo) VALUES (?, 0, 0, 0, 0, ?, ?) ON CONFLICT(cid) DO UPDATE SET photo=excluded.photo, updated=excluded.updated")
          .bind(cid, Date.now(), ph).run(); await bust(env, "views");
        return json({ ok: true });
      }
      if (!d.pano) return json({ error: "pano" }, 400);
      // 로드뷰 지점의 좌표도 같이 저장: 카카오가 사진을 새로 찍어 지점 번호가 바뀌어도 같은 자리·같은 방향으로 다시 찾아요
      try { await env.DB.prepare("ALTER TABLE views ADD COLUMN pla REAL").run(); } catch {}
      try { await env.DB.prepare("ALTER TABLE views ADD COLUMN pln REAL").run(); } catch {}
      try { await env.DB.prepare("ALTER TABLE views ADD COLUMN nv INTEGER").run(); } catch {}
      const pla = n(d.pla), pln = n(d.pln), okp = pla > 37 && pla < 38 && pln > 126.5 && pln < 127.5;
      // 바꾸기 전 대표는 기록으로 남겨요 (잘못 바뀌어도 되돌릴 수 있게)
      try {
        await env.DB.prepare("CREATE TABLE IF NOT EXISTS views_hist (cid TEXT, pano INTEGER, pan REAL, tilt REAL, zoom REAL, pla REAL, pln REAL, at INTEGER)").run();
        await env.DB.prepare("INSERT INTO views_hist (cid, pano, pan, tilt, zoom, pla, pln, at) SELECT cid, pano, pan, tilt, zoom, pla, pln, ? FROM views WHERE cid = ? AND pano > 0 AND pano != ?").bind(Date.now(), cid, Math.round(n(d.pano))).run();
      } catch {}
      await env.DB.prepare("INSERT INTO views (cid, pano, pan, tilt, zoom, updated, pla, pln) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(cid) DO UPDATE SET pano=excluded.pano, pan=excluded.pan, tilt=excluded.tilt, zoom=excluded.zoom, updated=excluded.updated, pla=excluded.pla, pln=excluded.pln, nv=CASE WHEN views.pano=excluded.pano THEN views.nv ELSE NULL END")
        .bind(cid, Math.round(n(d.pano)), n(d.pan), n(d.tilt), n(d.zoom), Date.now(), okp ? pla : null, okp ? pln : null).run(); await bust(env, "views");
      return json({ ok: true });
    }
  }

  // 단지 정문 좌표: 카카오맵에 '○○아파트 정문'(입출구) 장소가 있으면 그 지점. 단지에서 400m 안, 결과 30일 캐시
  if (route === "gatept" && method === "GET") {
    const q = (url.searchParams.get("q") || "").replace(/\(.*?\)/g, "").trim().slice(0, 60);
    const x = +url.searchParams.get("x"), y = +url.searchParams.get("y");
    if (!q || !isFinite(x) || !isFinite(y) || !env.KAKAO_REST_KEY) return json({});
    const cache = caches.default, ck = new Request(`${url.origin}/api/gatept?v=2&q=${encodeURIComponent(q)}&x=${x.toFixed(4)}&y=${y.toFixed(4)}`);
    const hit = await cache.match(ck);
    if (hit) return hit;
    const find = async (kw) => {
      const r = await fetch(`https://dapi.kakao.com/v2/local/search/keyword.json?query=${encodeURIComponent(kw)}&x=${x}&y=${y}&radius=400&sort=distance&size=15`, { headers: { authorization: `KakaoAK ${env.KAKAO_REST_KEY}` } });
      if (!r.ok) return null;
      const d = await r.json();
      return (d.documents || []).filter((p) => /정문|주출입구/.test(p.place_name) || (/입출구|출입구/.test(p.category_name || "") && !/후문|쪽문|지하|주차/.test(p.place_name)));
    };
    let L = (await find(q + " 정문")) || [];
    if (!L.length) L = (await find(q + "아파트 정문")) || [];
    // 이름이 같은 단지인지: 단지명의 두 글자 조각이 장소 이름에 2개 이상(짧은 이름은 1개) 들어 있으면
    const qq = q.replace(/\s|아파트/g, ""), bg = [...new Set([...Array(Math.max(0, qq.length - 1))].map((_, i) => qq.slice(i, i + 2)))];
    const qn = (q.match(/\d+/g) || []).join(","), nm = (p) => { const t = p.place_name.replace(/\s/g, ""); if (/점$/.test(t)) return false; const tn = (t.match(/\d+/g) || []).join(","); if (qn && tn && qn !== tn) return false; const m = bg.filter((b) => t.includes(b)).length; return m >= (qq.length <= 4 ? 1 : 2); };
    const sc = (p) => bg.filter((b) => p.place_name.replace(/\s/g, "").includes(b)).length;
    const best = (A) => A.filter(nm).sort((a, b) => sc(b) - sc(a) || +a.distance - +b.distance)[0];
    const near = (p) => +p.distance <= 200;
    let p = best(L.filter((p) => /정문/.test(p.place_name))) || best(L) || L.find((p) => near(p) && /정문/.test(p.place_name)), k = "gate";
    // 정문이 없으면 단지 상가(대개 정문·큰길 쪽에 있어요)
    if (!p) {
      const r = await fetch(`https://dapi.kakao.com/v2/local/search/keyword.json?query=${encodeURIComponent(q + " 상가")}&x=${x}&y=${y}&radius=400&sort=distance&size=15`, { headers: { authorization: `KakaoAK ${env.KAKAO_REST_KEY}` } });
      const d = r.ok ? await r.json() : {};
      const S = (d.documents || []).filter((p) => /상가|근린/.test(p.place_name) && !/지하|화장실|주차|점$|종합상가/.test(p.place_name));
      p = best(S) || S.find(near); k = "mall";
    }
    const res = json(p ? { x: +p.x, y: +p.y, n: p.place_name, k } : {}, 200, { "cache-control": "public, max-age=2592000" });
    await cache.put(ck, res.clone());
    return res;
  }

  // 주소 → 좌표 (카카오 로컬 API, 도로명주소 좌표는 보통 건물 주출입구 기준). 결과는 30일 캐시
  if (route === "geo" && method === "GET") {
    const q = (url.searchParams.get("q") || "").slice(0, 120);
    if (!q || !env.KAKAO_REST_KEY) return json({ error: "unavailable" }, 503);
    const cache = caches.default, ck = new Request(`${url.origin}/api/geo?q=${encodeURIComponent(q)}`);
    const hit = await cache.match(ck);
    if (hit) return hit;
    const r = await fetch(`https://dapi.kakao.com/v2/local/search/address.json?query=${encodeURIComponent(q)}`, {
      headers: { authorization: `KakaoAK ${env.KAKAO_REST_KEY}` },
    });
    if (!r.ok) return json({ error: "kakao", status: r.status }, 502);
    const d = await r.json(), doc = d.documents && d.documents[0];
    const p = doc && (doc.road_address || doc);
    const res = json(p ? { x: +p.x, y: +p.y } : {}, 200, { "cache-control": "public, max-age=2592000" });
    await cache.put(ck, res.clone());
    return res;
  }

  // 소셜 로그인
  // 로그인 버튼에 보여 줄 수 있는(키가 설정된) 제공자
  if (route === "auth/providers" && method === "GET") {
    const o = {};
    for (const k of Object.keys(PROVIDERS)) o[k] = !!(env[PROVIDERS[k].idKey] && env[PROVIDERS[k].secretKey]);
    return json(o, 200, { "cache-control": "public, max-age=300" });
  }
  const m = route.match(/^auth\/(kakao|naver|google)(\/callback)?$/);
  if (m) {
    const name = m[1], P = PROVIDERS[name], cb = !!m[2];
    const clientId = env[P.idKey], secret = env[P.secretKey];
    const redirect = `${url.origin}/api/auth/${name}/callback`;

    // 키가 아직 없으면 테스트용 임시 계정으로 로그인 (배포 전 확인용)
    if (!clientId) {
      if (env.ALLOW_GUEST !== "1") return json({ error: `${name} 로그인 키가 설정되지 않았어요` }, 503);
      return login(env, "guest", rid(8), url.searchParams.get("next"));
    }

    if (!cb) {
      const state = rid(12);
      const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirect, state });
      if (P.scope) q.set("scope", P.scope);
      return new Response(null, {
        status: 302,
        headers: [
          ["location", `${P.auth}?${q}`],
          ["set-cookie", setCookie("oauth_state", state, 600)],
          ["set-cookie", setCookie("oauth_next", url.searchParams.get("next") || "#home", 600)],
        ],
      });
    }

    const code = url.searchParams.get("code"), state = url.searchParams.get("state");
    if (!code || !state || state !== cookie(request, "oauth_state")) return json({ error: "state" }, 400);
    const form = new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, redirect_uri: redirect, code, state });
    if (secret) form.set("client_secret", secret);
    const tok = await (await fetch(P.token, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form })).json();
    if (!tok.access_token) return json({ error: "token", detail: tok }, 400);
    const prof = await (await fetch(P.profile, { headers: { authorization: `Bearer ${tok.access_token}` } })).json();
    const pid = P.id(prof);
    if (!pid) return json({ error: "profile" }, 400);
    return login(env, name, pid, cookie(request, "oauth_next"));
  }

  return json({ error: "not found" }, 404);
}

// ---- 커뮤니티 알림 ----
const snip = (t, n = 24) => { const x = String(t || "").replace(/\s+/g, " ").trim(); return x.length > n ? x.slice(0, n) + "…" : x; };
const ukey = (u) => String(u || "").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 40);
// 학부모 문항에 답이 3·10·30명 쌓이면, 먼저 답한 학부모(로그인 · 알림 켠 사람)에게 결과를 알려 줘요 · 같은 알림은 한 번만
const KPL = { gsch: "초등학교가 걸어서 10분 안", gacad: "걸어서 다닐 학원이 많다", gnoent: "유흥시설이 없어 안심된다", ksafe: "등하굣길이 안전하다", kwalk: "등하굣길 보도가 안전하다", kacad: "학원 혼자 다니기 편하다", kpeer: "또래 친구가 많다", kcare: "아이 맡길 곳이 가깝다", ppre: "어린이집·유치원이 가깝다", pbus: "등원 차량이 단지 앞에 온다", mnight: "학원 귀갓길이 안심된다", mstudy: "독서실·스터디카페가 가깝다" };
let LNAMES = null;
async function cidName(env, cid) {
  if (!LNAMES) { try { const t = await (await env.ASSETS.fetch(new Request("https://assets.local/data/core.js"))).text(); const i = t.indexOf("RAW=") + 4, R = JSON.parse(t.slice(i, t.indexOf(";", i))); LNAMES = Object.fromEntries(R.map((r) => [r[0], String(r[1]).replace(/\s*\(분양\)$/, "")])); } catch { LNAMES = {}; } }
  return LNAMES[cid] || "";
}
export async function lchkNotify(env, cid, q, me, origin) {
  if (!KPL[q]) return 0;
  const r = await env.DB.prepare("SELECT COUNT(*) n, SUM(v) y FROM lchk WHERE cid = ? AND q = ?").bind(cid, q).first();
  const n = +(r && r.n) || 0; if (![3, 10, 30].includes(n)) return 0;
  const pc = Math.round((+r.y || 0) / n * 100), nm = await cidName(env, cid);
  const { results } = await env.DB.prepare("SELECT DISTINCT uid FROM lchk WHERE cid = ? AND q = ? AND uid IS NOT NULL").bind(cid, q).all();
  const msg = { t: `${nm || "우리 단지"} ${["gsch", "gacad", "gnoent", "ksafe", "kpeer"].includes(q) ? "주민" : "학부모"} ${n}명이 답했어요`, b: `‘${KPL[q]}’ 맞아요 ${pc}% · 다른 질문도 보러 가기`, u: "/#score-" + cid };
  let sent = 0;
  for (const x of results || []) { if (!x.uid || x.uid === me) continue; if (await pushOnce(env, `lk|${cid}|${q}|${n}|${x.uid}`)) sent += await sendTo(env, x.uid, msg, origin).catch(() => 0) ? 1 : 0; }
  return sent;
}
async function pushOnce(env, key) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_log (k TEXT PRIMARY KEY, at INTEGER)").run();
  const r = await env.DB.prepare("INSERT OR IGNORE INTO push_log (k, at) VALUES (?, ?)").bind(key.slice(0, 300), Date.now()).run();
  return !!(r.meta && r.meta.changes);
}
// 이야기 키(st:<uKey>:<sid>)의 uKey → 실제 uid
async function uidOfKey(env, uk) {
  if (!uk) return null;
  const a = await env.DB.prepare("SELECT uid FROM ratings WHERE uid = ?").bind(uk).first();
  if (a) return a.uid;
  const { results } = await env.DB.prepare("SELECT uid FROM ratings").all();
  const f = (results || []).find((r) => ukey(r.uid) === uk);
  return f ? f.uid : null;
}
async function docOf(env, uid) { const r = await env.DB.prepare("SELECT data FROM ratings WHERE uid = ?").bind(uid).first(); try { return r ? JSON.parse(r.data) || {} : {}; } catch { return {}; } }
export async function commNotify(env, me, od, nd, origin) {
  const O = (x) => (x && typeof x === "object" ? x : {});
  // 1) 새 댓글 → 이야기 쓴 사람 (이야기 하나당 3시간에 한 번)
  const oc = O(od.stc), nc = O(nd.stc);
  for (const k of Object.keys(nc).filter((k) => !(k in oc)).slice(0, 5)) {
    const sk = k.split("|")[0], [, uk, sid] = sk.split(":"), au = await uidOfKey(env, uk);
    if (!au || au === me) continue;
    const v = O(O((await docOf(env, au)).story)[sid]); if (typeof v.t !== "string") continue;
    if (!(await pushOnce(env, `stc|${sk}|${Math.floor(Date.now() / 108e5)}`))) continue;
    await sendTo(env, au, { t: "내 이야기에 댓글이 달렸어요", b: `"${snip(O(nc[k]).t)}"`, u: v.cid ? "/#score-" + v.cid : "/#talk-" + encodeURIComponent(v.g || "") }, origin).catch(() => 0);
  }
  // 1-2) 맞대결 한마디에 새 답글 → 한마디 쓴 사람 (한마디 하나당 3시간에 한 번)
  const odc = O(od.dmc), ndc = O(nd.dmc);
  for (const k of Object.keys(ndc).filter((k) => !(k in odc)).slice(0, 5)) {
    const pk = k.split("#")[0], m = pk.match(/^mr:([^:]+):([^:]+)$/); if (!m) continue;
    const au = await uidOfKey(env, m[2]); if (!au || au === me) continue;
    const [a, b] = m[1].split("|"); if (!a || !b) continue;
    if (!(await pushOnce(env, `dmc|${pk}|${Math.floor(Date.now() / 108e5)}`))) continue;
    await sendTo(env, au, { t: "내 한마디에 답글이 달렸어요", b: `"${snip(O(ndc[k]).t)}"`, u: `/#duel-${a}-${b}` }, origin).catch(() => 0);
  }
  // 2) 새 답 → 질문한 사람 (답 하나당 한 번)
  const oa = O(od.qa), na = O(nd.qa);
  for (const k of Object.keys(na).filter((k) => !(k in oa)).slice(0, 5)) {
    const [cid, asker] = k.split("|"); if (!cid || !asker || asker === me) continue;
    const q = O(O((await docOf(env, asker)).qs)[cid]); if (typeof q.t !== "string") continue;
    if (!(await pushOnce(env, `qa|${k}|${me}`))) continue;
    await sendTo(env, asker, { t: "내 질문에 답이 달렸어요", b: `"${snip(O(na[k]).t)}"`, u: "/#score-" + cid }, origin).catch(() => 0);
  }
  // 3) 새 질문 → 그 단지에 '우리 집'으로 등록한 주민 (최대 30명 · 질문 하나당 한 번)
  const oq = O(od.qs), nq = O(nd.qs);
  for (const cid of Object.keys(nq).filter((c) => O(nq[c]).at && O(oq[c]).at !== O(nq[c]).at).slice(0, 2)) {
    const q = O(nq[cid]); if (typeof q.t !== "string") continue;
    if (!(await pushOnce(env, `qs|${cid}|${me}|${q.at}`))) continue;
    const { results } = await env.DB.prepare("SELECT uid, data FROM ratings WHERE data LIKE ? LIMIT 200").bind(`%"home":{"cid":"${String(cid).replace(/[%_"]/g, "")}"%`).all();
    let n = 0;
    for (const r of results || []) {
      if (r.uid === me || n >= 30) continue;
      try { const h = JSON.parse(r.data).home; if (!h || h.cid !== cid) continue; } catch { continue; }
      n++;
      await sendTo(env, r.uid, { t: "우리 단지에 질문이 왔어요", b: `"${snip(q.t, 30)}" · 답하면 +10P`, u: "/#score-" + cid }, origin).catch(() => 0);
    }
  }
}

// 오늘의 대장전 알림 (크론에서 하루 두 번)
// - open: 낮 12시(한국) · 알림을 켠 사람 중 오늘 아직 안 푼 사람에게 "오늘의 대장전 10문제" (판은 자정에 바뀌어요)
// - eve:  밤 9시(한국) · 어제까지 2일 이상 이어 왔는데 오늘 아직 안 푼 사람에게만 "오늘 안 풀면 끊겨요"
// 같은 사람에게 하루 한 번만 (push_log), 한 번에 400명까지
export async function qdNotify(env, origin, kind) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS qdn (uid TEXT PRIMARY KEY, \"on\" INTEGER, dong TEXT, last TEXT, st INTEGER, at INTEGER)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_log (k TEXT PRIMARY KEY, at INTEGER)").run();
  const k = new Date(Date.now() + 9 * 36e5), day = k.toISOString().slice(0, 10), yd = new Date(k.getTime() - 864e5).toISOString().slice(0, 10);
  const q = kind === "eve"
    ? env.DB.prepare("SELECT uid, dong, last, st FROM qdn WHERE \"on\" = 1 AND last = ? AND st >= 2 LIMIT 400").bind(yd)
    : env.DB.prepare("SELECT uid, dong, last, st FROM qdn WHERE \"on\" = 1 AND (last IS NULL OR last <> ?) LIMIT 400").bind(day);
  const { results } = await q.all();
  let sent = 0;
  for (const r of results || []) {
    const ins = await env.DB.prepare("INSERT OR IGNORE INTO push_log (k, at) VALUES (?, ?)").bind(`qd|${kind}|${r.uid}|${day}`, Date.now()).run();
    if (!ins.meta || !ins.meta.changes) continue;
    const dn = String(r.dong || "").replace(/\(.*\)/, ""), u = r.dong ? "/#qd-" + encodeURIComponent(r.dong) : "/#quiz", alive = r.last === yd && +r.st >= 1;
    const msg = kind === "eve"
      ? { t: `${+r.st}일 연속 기록이 끊기기 전에`, b: `${dn ? dn + " " : ""}대장전 · 한 문제만 풀어도 ${+r.st + 1}일째예요`, u }
      : { t: "오늘의 대장전 10문제", b: alive ? `${dn ? dn + " · " : ""}풀면 ${+r.st + 1}일째 연속이에요` : `${dn ? dn + " · " : ""}아직 오늘 판을 안 풀었어요`, u };
    sent += (await sendTo(env, r.uid, msg, origin).catch(() => 0)) ? 1 : 0;
  }
  if (Math.random() < 0.1) await env.DB.prepare("DELETE FROM push_log WHERE k LIKE 'qd|%' AND at < ?").bind(Date.now() - 7 * 864e5).run();
  return { n: (results || []).length, sent };
}


// JPEG 가로·세로 (SOF 마커에서 읽어요)
function jpgSize(buf) {
  const u = new Uint8Array(buf);
  if (u[0] !== 0xff || u[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < u.length) {
    if (u[i] !== 0xff) { i++; continue; }
    const m = u[i + 1];
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    const len = (u[i + 2] << 8) | u[i + 3];
    if ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)) return { h: (u[i + 5] << 8) | u[i + 6], w: (u[i + 7] << 8) | u[i + 8] };
    i += 2 + len;
  }
  return null;
}
// 사람 찾기: 가장 큰 '사람' 칸이 사진의 15% 이상(확신 0.85↑)이면 막기, 6% 이상(확신 0.7↑)이면 확인 목록
async function personCheck(env, buf) {
  if (!env.AI) return "ok";
  try {
    const sz = jpgSize(buf);
    const out = await env.AI.run("@cf/facebook/detr-resnet-50", { image: [...new Uint8Array(buf)] });
    const L = Array.isArray(out) ? out : (out && (out.result || out.response)) || [];
    const W = (sz && sz.w) || 1, H = (sz && sz.h) || 1;
    let top = "ok";
    for (const o of L) {
      if (!o || o.label !== "person" || !o.box) continue;
      const b = o.box, bw = Math.max(0, (b.xmax - b.xmin)), bh = Math.max(0, (b.ymax - b.ymin));
      // 상자 좌표가 0~1 비율로 올 때도 맞춰요
      const fr = b.xmax <= 1.01 && b.ymax <= 1.01 ? bw * bh : (bw * bh) / (W * H);
      if (o.score >= 0.85 && fr >= 0.15) return "block";
      if (o.score >= 0.7 && fr >= 0.06) top = "review";
    }
    return top;
  } catch (e) { return "ok"; }
}

// 크론에서 부르는 자동 수집: 한 번에 한 종류만 조금씩 (서버 요청 수 제한 안에서) · 운영자 키로 기존 수집 API를 그대로 불러요
export async function runJobs(env, ctx, mi) {
  if (!env.ADMIN_KEY) return;
  try { await env.DB.prepare("CREATE TABLE IF NOT EXISTS jobq (t TEXT PRIMARY KEY, list TEXT, i INTEGER, at INTEGER, err TEXT, pause TEXT, done INTEGER)").run(); } catch { return; }
  const T = ["life", "bld", "sch", "ods"], t = T[Math.floor(mi / 5) % T.length];
  const row = await env.DB.prepare("SELECT list, i, pause FROM jobq WHERE t = ?").bind(t).first().catch(() => null);
  if (!row) return;
  const kday = new Date(Date.now() + 9 * 36e5).toISOString().slice(0, 10);
  if (row.pause && row.pause >= kday) return;
  let L = []; try { L = JSON.parse(row.list || "[]"); } catch {}
  const i = row.i || 0; if (i >= L.length) return;
  const call = async (path, body) => { const r = await handleApi({ request: new Request("https://daejang.app/api/" + path, { method: "POST", headers: { "content-type": "application/json", "x-admin-key": env.ADMIN_KEY }, body: JSON.stringify(body) }), env, params: { route: path.split("/") }, ctx }); return r.json().catch(() => ({})); };
  let n = 0, err = "", pause = "";
  try {
    if (t === "life") { const chunk = L.slice(i, i + 4); const j = await call("life", { list: chunk }); n = chunk.length; if (j.error) { err = String(j.error); n = 0; } else if ((j.errs || []).length) err = j.errs[0]; }
    else if (t === "bld") { const chunk = L.slice(i, i + 8); const j = await call("bld", { ids: chunk }); n = chunk.length; if (j.error) { err = String(j.error); n = 0; } else if ((j.errs || []).length) err = j.errs[0]; }
    else if (t === "sch") { const j = await call("school", { sgg: L[i] }); n = 1; if (j.error) err = String(j.error); }
    else if (t === "ods") {
      // [역 이름, [위도, 경도], 업무지구 번호, [위도, 경도]] · 무료 키 하루 30건 → 다 쓰면 그날은 멈춰요
      const rows = [];
      for (const it of L.slice(i, i + 2)) {
        const [k, ll, hub, hl, same] = it; let tm = null;
        if (same) tm = 0;
        else {
          const r = await fetch(`https://api.odsay.com/v1/api/searchPubTransPathT?SX=${ll[1]}&SY=${ll[0]}&EX=${hl[1]}&EY=${hl[0]}&apiKey=${encodeURIComponent(env.ODSAY_KEY || "")}`, { headers: { referer: "https://daejang.app/", origin: "https://daejang.app" } });
          const j = await r.json().catch(() => null);
          if (!j) { err = "ODsay 응답 없음"; break; }
          if (j.error) { const e = Array.isArray(j.error) ? j.error[0] : j.error, code = String(e.code || ""), msg = e.message || e.msg || ""; if (code === "-98") tm = 3; else { err = code + " " + msg; if (code === "429" || /quota|초과|한도/i.test(msg)) pause = kday; break; } }
          else { const P = (j.result && j.result.path) || [], sub = P.filter((p) => p.pathType === 1 || p.pathType === 3), T2 = (sub.length ? sub : P).map((p) => p.info && p.info.totalTime).filter(Number.isFinite); tm = T2.length ? Math.min(...T2) : 240; }
        }
        if (tm != null && tm < 240) rows.push([k, hub, tm]);
        n++;
      }
      if (rows.length) await call("odsay", { rows });
    }
  } catch (e) { err = String(e && e.message || e).slice(0, 120); }
  await env.DB.prepare("UPDATE jobq SET i = ?, at = ?, err = ?, pause = ?, done = done + ? WHERE t = ?").bind(i + n, Date.now(), err.slice(0, 160), pause, n, t).run().catch(() => {});
}
