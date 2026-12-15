// 웹 푸시 알림 (RFC 8291 aes128gcm + VAPID)
// - VAPID 키는 처음 쓸 때 서버가 스스로 만들어 D1에 보관해요 (시크릿을 따로 넣을 필요 없음)
// - 보내는 경우: 내 질문에 답이 달렸을 때, 내 답이 채택됐을 때
// - 보내기 요청은 아무나 못 해요: 보낸 사람 문서에 그 답·채택이 실제로 있어야 하고, 같은 알림은 한 번만 가요

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => Uint8Array.from(atob(String(s).replace(/-/g, "+").replace(/_/g, "/") + "===".slice((String(s).length + 3) % 4)), (c) => c.charCodeAt(0));
const cat = (...a) => { const n = a.reduce((s, x) => s + x.length, 0), o = new Uint8Array(n); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const te = new TextEncoder();

async function ensure(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_key (id TEXT PRIMARY KEY, pub TEXT, priv TEXT, at INTEGER)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_sub (endpoint TEXT PRIMARY KEY, uid TEXT, p256dh TEXT, auth TEXT, at INTEGER)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS push_sub_uid ON push_sub (uid)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_log (k TEXT PRIMARY KEY, at INTEGER)").run();
}

export async function vapidKeys(env) {
  await ensure(env);
  let r = await env.DB.prepare("SELECT pub, priv FROM push_key WHERE id = 'v1'").first();
  if (!r) {
    const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const pub = b64u(await crypto.subtle.exportKey("raw", kp.publicKey));
    const priv = JSON.stringify(await crypto.subtle.exportKey("jwk", kp.privateKey));
    await env.DB.prepare("INSERT OR IGNORE INTO push_key (id, pub, priv, at) VALUES ('v1', ?, ?, ?)").bind(pub, priv, Date.now()).run();
    r = await env.DB.prepare("SELECT pub, priv FROM push_key WHERE id = 'v1'").first();
  }
  return { pub: r.pub, priv: JSON.parse(r.priv) };
}

async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, len * 8));
}

// 페이로드 암호화 (aes128gcm, 레코드 1개)
export async function encrypt(p256dh, auth, payload, _test) {
  const uaPub = unb64u(p256dh), authS = unb64u(auth);
  const as = _test?.as || await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPub = new Uint8Array(await crypto.subtle.exportKey("raw", as.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, as.privateKey, 256));
  const ikm = await hkdf(authS, shared, cat(te.encode("WebPush: info\0"), uaPub, asPub), 32);
  const salt = _test?.salt || crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, te.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, te.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, cat(te.encode(payload), new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 16, 0]); // 4096
  return cat(salt, rs, new Uint8Array([asPub.length]), asPub, ct);
}

export async function vapidAuth(endpoint, keys, sub) {
  const aud = new URL(endpoint).origin;
  const h = b64u(te.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const p = b64u(te.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub })));
  const k = await crypto.subtle.importKey("jwk", keys.priv, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, k, te.encode(h + "." + p));
  return `vapid t=${h}.${p}.${b64u(sig)}, k=${keys.pub}`;
}

export async function sendTo(env, uid, msg, sub) {
  await ensure(env);
  const keys = await vapidKeys(env);
  const { results } = await env.DB.prepare("SELECT endpoint, p256dh, auth FROM push_sub WHERE uid = ?").bind(uid).all();
  let sent = 0;
  for (const s of results || []) {
    try {
      const body = await encrypt(s.p256dh, s.auth, JSON.stringify(msg));
      const r = await fetch(s.endpoint, { method: "POST", body, headers: { Authorization: await vapidAuth(s.endpoint, keys, sub), TTL: "86400", "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", Urgency: "normal" } });
      if (r.status === 404 || r.status === 410) await env.DB.prepare("DELETE FROM push_sub WHERE endpoint = ?").bind(s.endpoint).run();
      else if (r.ok) sent++;
    } catch (e) { /* 한 기기 실패는 넘어가요 */ }
  }
  return sent;
}

const okEndpoint = (u) => { try { const x = new URL(u); return x.protocol === "https:" && u.length < 800; } catch { return false; } };

// /api/push/... 라우트. session(uid) 은 api.js 에서 넘겨 줘요
export async function pushRoute(env, request, route, method, s, json) {
  if (route === "push/key" && method === "GET") return json({ key: (await vapidKeys(env)).pub });
  if (!s) return json({ error: "login" }, 401);
  await ensure(env);
  if (route === "push/sub" && method === "POST") {
    let b; try { b = await request.json(); } catch { return json({ error: "bad json" }, 400); }
    const sub = b && b.sub, ep = sub && sub.endpoint, k = sub && sub.keys;
    if (!okEndpoint(ep) || !k || typeof k.p256dh !== "string" || typeof k.auth !== "string" || k.p256dh.length > 120 || k.auth.length > 40) return json({ error: "bad sub" }, 400);
    await env.DB.prepare("INSERT INTO push_sub (endpoint, uid, p256dh, auth, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET uid = excluded.uid, p256dh = excluded.p256dh, auth = excluded.auth, at = excluded.at")
      .bind(ep, s.uid, k.p256dh, k.auth, Date.now()).run();
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM push_sub WHERE uid = ?").bind(s.uid).first();
    if (n && n.n > 5) await env.DB.prepare("DELETE FROM push_sub WHERE endpoint IN (SELECT endpoint FROM push_sub WHERE uid = ? ORDER BY at ASC LIMIT ?)").bind(s.uid, n.n - 5).run();
    return json({ ok: true });
  }
  if (route === "push/sub" && method === "DELETE") {
    let b = {}; try { b = await request.json(); } catch {}
    if (b && b.endpoint) await env.DB.prepare("DELETE FROM push_sub WHERE endpoint = ? AND uid = ?").bind(String(b.endpoint), s.uid).run();
    else await env.DB.prepare("DELETE FROM push_sub WHERE uid = ?").bind(s.uid).run();
    return json({ ok: true });
  }
  if (route === "push/send" && method === "POST") {
    let b; try { b = await request.json(); } catch { return json({ error: "bad json" }, 400); }
    const to = String(b.to || "").slice(0, 80), kind = b.kind, cid = String(b.cid || "").slice(0, 40), name = String(b.name || "").replace(/[<>]/g, "").slice(0, 40);
    if (!to || to === s.uid || !(/^[A-Za-z0-9_-]{2,40}$/.test(cid) || (kind === "cmt" && /^g:[가-힣]{2,6}$/.test(cid))) || !["ans", "pick", "ask", "cmt"].includes(kind)) return json({ error: "bad" }, 400);
    // 보낸 사람 문서에 실제로 그 일이 있는지 확인 (10분 안)
    const own = await env.DB.prepare("SELECT data FROM ratings WHERE uid = ?").bind(s.uid).first();
    let d = {}; try { d = own ? JSON.parse(own.data) : {}; } catch {}
    const now = Date.now(), fresh = (t) => +t && now - +t < 10 * 60e3;
    // ask: 동네 통에게 새 질문 알림 (질문 1건당 받는 사람마다 1번, 아래 push_log 로 중복 방지)
    // cmt: 내 이야기에 댓글 · 보낸 사람 문서에 받는 사람 글(st:받는사람:…)에 단 10분 안 댓글이 있어야 해요
    const uk = to.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 40);
    const ok = kind === "cmt" ? Object.entries(d.stc || {}).some(([k, v]) => k.startsWith(`st:${uk}:`) && v && v.cid === cid && fresh(v.at)) : kind === "ans" ? !!(d.qa && d.qa[cid + "|" + to] && fresh(d.qa[cid + "|" + to].at)) : kind === "ask" ? !!(d.qs && d.qs[cid] && fresh(d.qs[cid].at)) : !!(d.qs && d.qs[cid] && d.qs[cid].pick === to && fresh(d.qs[cid].pickAt));
    if (!ok) return json({ error: "not found" }, 403);
    const lk = `${kind}|${cid}|${s.uid}|${to}` + (kind === "cmt" ? "|" + Math.floor(now / 3600e3) : "");
    const ins = await env.DB.prepare("INSERT OR IGNORE INTO push_log (k, at) VALUES (?, ?)").bind(lk, now).run();
    if (!ins.meta || !ins.meta.changes) return json({ ok: true, dup: true });
    const msg = kind === "ans" ? { t: "내 질문에 답이 달렸어요", b: name ? `${name} · 지금 확인해 보세요` : "지금 확인해 보세요", u: "/#score-" + cid }
      : kind === "cmt" ? { t: "내 이야기에 댓글이 달렸어요", b: name ? `${name} · 지금 확인해 보세요` : "지금 확인해 보세요", u: cid.startsWith("g:") ? "/#talk-" + encodeURIComponent(cid.slice(2)) : "/#score-" + cid }
      : kind === "ask" ? { t: "우리 동네에 새 질문이 올라왔어요", b: name ? `${name} · 동네 통의 답을 기다려요` : "동네 통의 답을 기다려요", u: "/#score-" + cid }
      : { t: "내 답이 채택됐어요", b: name ? `${name} · 포인트가 들어왔어요` : "포인트가 들어왔어요", u: "/#score-" + cid };
    const sent = await sendTo(env, to, msg, new URL(request.url).origin);
    return json({ ok: true, sent });
  }
  return json({ error: "not found" }, 404);
}
