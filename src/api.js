// 대장 아파트 API — Cloudflare Pages Functions + D1
// 경로: /api/me, /api/ratings (GET·PUT), /api/logout, /api/auth/:provider, /api/auth/:provider/callback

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
