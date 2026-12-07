// 대장 아파트 API — Cloudflare Pages Functions + D1
// 경로: /api/me, /api/ratings (GET·PUT), /api/logout, /api/poll(s), /api/auth/:provider, /api/auth/:provider/callback

import { runSync, syncStatus, trJson, molitPing, tmapSet } from "./sync.js";
import { runKapt, kaptJson, kaptStatus, kaptPing, kaptPick } from "./kapt.js";
import { runPresale, presaleJson, presaleStatus, presalePing } from "./presale.js";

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

export async function handleApi({ request, env, params }) {
  const url = new URL(request.url);
  const route = (params.route || []).join("/");
  const method = request.method;

  // 내 정보
  if (route === "me") {
    const s = await session(env, request);
    return json(s ? { uid: s.uid, provider: s.provider } : {});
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
      const { results } = await env.DB.prepare("SELECT uid, data FROM ratings ORDER BY updated DESC LIMIT 5000").all();
      return json({ docs: results.map((r) => ({ id: r.uid, data: JSON.parse(r.data) })) }, 200, { "cache-control": "no-store" });
    }
    if (method === "PUT") {
      const s = await session(env, request);
      if (!s) return json({ error: "login" }, 401);
      const body = await request.text();
      if (body.length > 120000) return json({ error: "too large" }, 413);
      let d;
      try { d = JSON.parse(body); } catch { return json({ error: "bad json" }, 400); }
      if (typeof d !== "object" || Array.isArray(d)) return json({ error: "bad shape" }, 400);
      await env.DB.prepare(
        "INSERT INTO ratings (uid, data, updated) VALUES (?, ?, ?) ON CONFLICT(uid) DO UPDATE SET data = excluded.data, updated = excluded.updated"
      ).bind(s.uid, JSON.stringify(d), Date.now()).run();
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
      const id = rid(5);
      await env.DB.prepare("INSERT INTO polls (id, uid, data, at) VALUES (?, ?, ?, ?)").bind(id, s.uid, JSON.stringify(p), Date.now()).run();
      return json({ id });
    }
    if (route === "polls" && method === "GET") {
      const s = await session(env, request);
      if (!s) return json({ polls: [] });
      const { results } = await env.DB.prepare(
        "SELECT p.id, p.data, p.at, (SELECT COUNT(*) FROM poll_votes v WHERE v.pid = p.id) AS n FROM polls p WHERE p.uid = ? ORDER BY p.at DESC LIMIT 30"
      ).bind(s.uid).all();
      return json({ polls: results.map((r) => ({ id: r.id, at: r.at, n: r.n, ...JSON.parse(r.data) })) }, 200, { "cache-control": "no-store" });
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
      return json({ ok: true }, 200, hdr);
    }
    return json({ error: "not found" }, 404);
  }


  // 실거래 자동 수집 결과 (앱이 받아 감) · 30분 캐시
  if (route === "tr" && method === "GET") {
    const cache = caches.default, ck = new Request(`${url.origin}/api/tr?v=1`);
    const hit = await cache.match(ck);
    if (hit) return hit;
    const res = new Response(await trJson(env), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=1800" } });
    await cache.put(ck, res.clone());
    return res;
  }
  // 운영자: 수집 상태 보기 / 지금 한 번 돌리기
  // 단지 기본정보 (K-apt) — 앱이 받아 가는 숫자 묶음
  if (route === "kapt" && method === "GET") {
    const ck = new Request(`${url.origin}/api/kapt?v=1`), hit = await caches.default.match(ck);
    if (hit) return hit;
    const res = json(await kaptJson(env), 200, { "cache-control": "public, max-age=1800" });
    await caches.default.put(ck, res.clone());
    return res;
  }
  if (route === "admin/kapt") {
    if (!env.ADMIN_KEY || request.headers.get("x-admin-key") !== env.ADMIN_KEY) return json({ error: "admin only" }, 403);
    const pid = url.searchParams.get("ping");
    if (method === "GET" && pid) return json(await kaptPing(env, /^A\d{6,12}$/.test(pid) ? pid : "A13880105"), 200, { "cache-control": "no-store" });
    if (method === "GET") return json(await kaptStatus(env), 200, { "cache-control": "no-store" });
    if (method === "POST" && url.searchParams.get("pick")) {
      const b = await request.json().catch(() => ({}));
      const r = await kaptPick(env, b.id, b.pick || "");
      await caches.default.delete(new Request(`${url.origin}/api/kapt?v=1`));
      return json(r);
    }
    if (method === "POST") {
      const r = await runKapt(env, Math.max(1, Math.min(20, +url.searchParams.get("n") || 10)));
      await caches.default.delete(new Request(`${url.origin}/api/kapt?v=1`));
      return json(r);
    }
  }

  // 분양·청약 (청약홈)
  if (route === "presale" && method === "GET") {
    const ck = new Request(`${url.origin}/api/presale?v=1`), hit = await caches.default.match(ck);
    if (hit) return hit;
    const res = json(await presaleJson(env), 200, { "cache-control": "public, max-age=1800" });
    await caches.default.put(ck, res.clone());
    return res;
  }
  if (route === "admin/presale") {
    if (!env.ADMIN_KEY || request.headers.get("x-admin-key") !== env.ADMIN_KEY) return json({ error: "admin only" }, 403);
    if (method === "GET" && url.searchParams.get("ping")) return json(await presalePing(env), 200, { "cache-control": "no-store" });
    if (method === "GET") return json(await presaleStatus(env), 200, { "cache-control": "no-store" });
    if (method === "POST") {
      const r = await runPresale(env);
      await caches.default.delete(new Request(`${url.origin}/api/presale?v=1`));
      return json(r);
    }
  }

  if (route === "admin/sync") {
    if (!env.ADMIN_KEY || request.headers.get("x-admin-key") !== env.ADMIN_KEY) return json({ error: "admin only" }, 403);
    if (method === "GET" && url.searchParams.get("ping")) return json(await molitPing(env), 200, { "cache-control": "no-store" });
    if (method === "GET") return json(await syncStatus(env), 200, { "cache-control": "no-store" });
    if (method === "POST" && url.searchParams.get("tmap")) {
      const b = await request.json().catch(() => ({}));
      return json(await tmapSet(env, b.key, b.k || ""));
    }
    if (method === "POST") {
      const n = Math.max(1, Math.min(3, +url.searchParams.get("n") || 1));
      const r = await runSync(env, n);
      await caches.default.delete(new Request(`${url.origin}/api/tr?v=1`));
      return json(r);
    }
  }

  // 단지 대표 로드뷰 각도 (운영자가 지정)
  if (route === "views" || route.startsWith("views/")) {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS views (cid TEXT PRIMARY KEY, pano INTEGER, pan REAL, tilt REAL, zoom REAL, updated INTEGER)").run();
    if (route === "views" && method === "GET") {
      const { results } = await env.DB.prepare("SELECT cid, pano, pan, tilt, zoom FROM views").all();
      const o = {};
      for (const r of results) o[r.cid] = [r.pano, r.pan, r.tilt, r.zoom];
      return json(o, 200, { "cache-control": "public, max-age=60" });
    }
    const cid = route.slice(6);
    if (!/^[A-Za-z0-9]{4,20}$/.test(cid)) return json({ error: "bad id" }, 400);
    if (!env.ADMIN_KEY || request.headers.get("x-admin-key") !== env.ADMIN_KEY) return json({ error: "admin only" }, 403);
    if (method === "DELETE") {
      await env.DB.prepare("DELETE FROM views WHERE cid = ?").bind(cid).run();
      return json({ ok: true });
    }
    if (method === "PUT") {
      let d;
      try { d = await request.json(); } catch { return json({ error: "bad json" }, 400); }
      const n = (v) => (typeof v === "number" && isFinite(v) ? v : 0);
      if (!d.pano) return json({ error: "pano" }, 400);
      await env.DB.prepare("INSERT INTO views (cid, pano, pan, tilt, zoom, updated) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(cid) DO UPDATE SET pano=excluded.pano, pan=excluded.pan, tilt=excluded.tilt, zoom=excluded.zoom, updated=excluded.updated")
        .bind(cid, Math.round(n(d.pano)), n(d.pan), n(d.tilt), n(d.zoom), Date.now()).run();
      return json({ ok: true });
    }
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
