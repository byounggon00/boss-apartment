// 우리 집 알림 — '우리 집'을 등록하고 알림을 켠 사람에게만
//  1) 새 실거래: 우리 단지에 새로 신고된 매매 (최근 1년 같은 평형 최고가를 넘으면 '신고가')
//  2) 순위 변동: 주간 순위 스냅샷(rksnap) 두 개를 비교해 우리 단지 동네 순위가 바뀌면
//  3) 주간 동네 요약: 월요일 아침, 지난주 우리 동네 거래·대장·맞대결 인기 (알림 켠 사람 모두)
import { sendTo } from "./push.js";

const DAY = 864e5;
const won = (m) => { const e = Math.floor(m / 10000), r = m % 10000; return e ? `${e}억${r ? " " + r.toLocaleString() + "만원" : ""}` : `${m.toLocaleString()}만원`; };
const py = (ar) => (ar >= 100 ? `${Math.round(ar)}㎡` : ar >= 75 ? "84㎡" : ar >= 50 ? "59㎡" : `${Math.round(ar)}㎡`);
const band = (ar) => (ar < 50 ? 0 : ar < 75 ? 1 : ar < 100 ? 2 : 3);
const yymmdd = (t) => new Date(t + 9 * 36e5).toISOString().slice(2, 10).replace(/-/g, "");

async function ensure(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_log (k TEXT PRIMARY KEY, at INTEGER)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS hn_meta (k TEXT PRIMARY KEY, v TEXT)").run();
}
async function once(env, key) {
  const r = await env.DB.prepare("INSERT OR IGNORE INTO push_log (k, at) VALUES (?, ?)").bind(key.slice(0, 300), Date.now()).run();
  return !!(r.meta && r.meta.changes);
}
const meta = async (env, k) => { const r = await env.DB.prepare("SELECT v FROM hn_meta WHERE k = ?").bind(k).first(); return r ? r.v : null; };
const setMeta = (env, k, v) => env.DB.prepare("INSERT INTO hn_meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(k, String(v)).run();

// 알림을 켠 사람 중 '우리 집'이 있는 사람: { cid: [uid, ...] }
async function homeSubs(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_sub (endpoint TEXT PRIMARY KEY, uid TEXT, p256dh TEXT, auth TEXT, at INTEGER)").run();
  const { results } = await env.DB.prepare("SELECT DISTINCT p.uid, r.data FROM push_sub p JOIN ratings r ON r.uid = p.uid").all();
  const H = {};
  for (const r of results || []) {
    try { const h = JSON.parse(r.data).home; if (h && h.cid) (H[h.cid] = H[h.cid] || []).push(r.uid); } catch { /* 깨진 문서 */ }
  }
  return H;
}

// 1) 새 실거래 + 2) 순위 변동 — 매일 오전 한 번 (밤사이 실거래 수집 뒤)
// 관심 단지 알림 칸: ratings 문서의 watch 배열 (알림 구독한 사람만)
async function watchSubs(env) {
  const { results } = await env.DB.prepare("SELECT DISTINCT p.uid, r.data FROM push_sub p JOIN ratings r ON r.uid = p.uid").all();
  const W = {};
  for (const r of results || []) {
    try { const d = JSON.parse(r.data), slots = 3 + (Array.isArray(d.wslot) ? d.wslot.length : 0); if (Array.isArray(d.watch)) for (const cid of d.watch.slice(0, slots)) if (!(d.home && d.home.cid === cid)) (W[cid] = W[cid] || []).push(r.uid); } catch { /* 깨진 문서 */ }
  }
  return W;
}
// 동네 주민(아파트가 아닌 집): 동네 대장(주거 1위)이 바뀌면 한 번
async function dongSubs(env) {
  const D = {};
  const { results } = await env.DB.prepare("SELECT uid, data FROM ratings").all();
  for (const r of results || []) {
    try { const d = JSON.parse(r.data); if (!(d.home && d.home.cid) && d.dhome && typeof d.dhome.dong === "string") (D[d.dhome.dong] = D[d.dhome.dong] || []).push(r.uid); } catch { /* 깨진 문서 */ }
  }
  return D;
}
async function dongNotify(env, origin) {
  const D = await dongSubs(env); let sent = 0;
  if (!Object.keys(D).length) return 0;
  const { results: S } = await env.DB.prepare("SELECT day, v FROM rksnap ORDER BY day DESC LIMIT 2").all();
  if (!S || S.length < 2 || (await meta(env, "rkdDay")) === S[0].day) return 0;
  const A = (JSON.parse(S[0].v) || {})._top, B = (JSON.parse(S[1].v) || {})._top;
  if (A && B) for (const [dong, uids] of Object.entries(D)) {
    const a = A[dong], b = B[dong]; if (!a || !b || a === b) continue;
    const dn = dong.replace(/\(.*\)/, ""), msg = { t: `${dn} 대장이 바뀌었어요`, b: `${await nmOf(env, a)} 1위 · 지난주 ${await nmOf(env, b)}`, u: "/" };
    for (const uid of uids) if (await once(env, `rkd|${S[0].day}|${uid}`)) sent += await sendTo(env, uid, msg, origin).catch(() => 0) ? 1 : 0;
  }
  await setMeta(env, "rkdDay", S[0].day);
  return sent;
}
export async function homeNotify(env, origin) {
  await ensure(env);
  const H = await homeSubs(env), W = await watchSubs(env), cids = [...new Set([...Object.keys(H), ...Object.keys(W)])], out = { homes: Object.keys(H).length, watch: Object.keys(W).length, trade: 0, rank: 0 };
  try { out.dong = await dongNotify(env, origin); } catch { /* 스냅샷이 없으면 건너뛰어요 */ }
  if (!cids.length) return out;
  const first = !(await meta(env, "trInit")), since = yymmdd(Date.now() - 60 * DAY), yr = yymmdd(Date.now() - 365 * DAY);
  for (const cid of cids) {
    const { results } = await env.DB.prepare("SELECT d, ar, fl, amt FROM trades WHERE k = ? AND d >= ? ORDER BY d").bind(cid, yr).all();
    const T = results || [], fresh = [];
    for (const t of T) {
      if (t.d < since) continue;
      // 처음 켜는 날은 이미 있는 거래를 '본 것'으로만 표시하고 보내지 않아요
      if (await once(env, `tr|${cid}|${t.d}|${t.ar}|${t.fl}|${t.amt}`) && !first) fresh.push(t);
    }
    if (!fresh.length) continue;
    const top = fresh.reduce((a, b) => (b.amt > a.amt ? b : a));
    const prevMax = Math.max(0, ...T.filter((t) => band(t.ar) === band(top.ar) && !fresh.includes(t)).map((t) => t.amt));
    const hi = prevMax && top.amt > prevMax;
    const msg = { t: hi ? `우리 단지 신고가 ${won(top.amt)} (${py(top.ar)})` : `우리 단지 새 실거래 ${fresh.length}건`, b: hi ? `이전 최고 ${won(prevMax)} · ${top.fl}층` : `${py(top.ar)} ${won(top.amt)} · ${top.fl}층${fresh.length > 1 ? ` 외 ${fresh.length - 1}건` : ""}`, u: "/#score-" + cid };
    for (const uid of H[cid] || []) { out.trade += await sendTo(env, uid, msg, origin).catch(() => 0) ? 1 : 0; }
    if (W[cid]) { const nm = await nmOf(env, cid), wm = { ...msg, t: msg.t.replace("우리 단지", `관심 단지 ${nm}`) }; for (const uid of W[cid]) out.trade += await sendTo(env, uid, wm, origin).catch(() => 0) ? 1 : 0; }
  }
  if (first) await setMeta(env, "trInit", Date.now());
  // 순위 변동: 가장 최근 스냅샷 두 개 (스냅샷이 새로 생겼을 때만)
  try {
    const { results: S } = await env.DB.prepare("SELECT day, v FROM rksnap ORDER BY day DESC LIMIT 2").all();
    if (S && S.length === 2 && (await meta(env, "rkDay")) !== S[0].day) {
      const A = JSON.parse(S[0].v), B = JSON.parse(S[1].v);
      for (const cid of cids) {
        const a = A[cid], b = B[cid]; if (!a || !b) continue;
        let msg = null;
        // 주거 순위(드물게 움직여요)가 바뀌면 그걸, 아니면 시세 순위(실거래로 자주 움직여요)
        if (a[0] && b[0] && a[0] !== b[0]) {
          const up = a[0] < b[0];
          msg = { t: up ? `우리 단지 동네 주거 ${a[0]}위로 올랐어요` : `우리 단지 동네 주거 순위 ${b[0]}위 → ${a[0]}위`, b: up ? `지난주 ${b[0]}위 → 이번 주 ${a[0]}위 · 무엇이 바뀌었는지 보기` : "주민 평가와 이야기로 순위를 지켜 주세요", u: "/#score-" + cid };
        } else if (a[1] && b[1] && a[1] !== b[1]) {
          const up = a[1] < b[1];
          msg = { t: up ? `우리 단지 동네 시세 ${a[1]}위로 올랐어요` : `우리 단지 동네 시세 순위 ${b[1]}위 → ${a[1]}위`, b: `지난주 시세 ${b[1]}위 → 이번 주 ${a[1]}위 · 최근 실거래 보기`, u: "/#score-" + cid };
        }
        if (!msg) continue;
        for (const uid of H[cid] || []) if (await once(env, `rk|${S[0].day}|${uid}`)) out.rank += await sendTo(env, uid, msg, origin).catch(() => 0) ? 1 : 0;
        if (W[cid]) { const nm = await nmOf(env, cid), wm = { ...msg, t: msg.t.replace("우리 단지", `관심 단지 ${nm}`), b: msg.b.replace("주민 평가와 이야기로 순위를 지켜 주세요", "무엇이 바뀌었는지 보기") }; for (const uid of W[cid]) if (await once(env, `rkw|${S[0].day}|${uid}|${cid}`)) out.rank += await sendTo(env, uid, wm, origin).catch(() => 0) ? 1 : 0; }
      }
      await setMeta(env, "rkDay", S[0].day);
    }
  } catch { /* 스냅샷이 없으면 건너뛰어요 */ }
  // 맞대결: 우리 단지가 지고 있는 맞대결(3표 이상) 중 표가 가장 많은 것 하나 · 그 뒤로 표가 더 늘었을 때만 다시
  try { out.duel = await duelNotify(env, H, origin); } catch { /* 표가 없으면 건너뛰어요 */ }
  return out;
}

const nmOf = async (env, id) => {
  try { const r = await env.DB.prepare("SELECT json_extract(b, '$.kaptName') n FROM kapt WHERE id = ?").bind(id).first(); if (r && r.n) return String(r.n).replace(/\s*아파트\s*$/, "").trim(); } catch { /* 이름이 없으면 */ }
  return "옆 단지";
};
async function duelNotify(env, H, origin) {
  const cids = Object.keys(H), V = {}, add = (k, p, n) => { (V[k] = V[k] || {})[p] = (V[k][p] || 0) + n; };
  for (const cid of cids) {
    const { results } = await env.DB.prepare("SELECT k, p, COUNT(*) n FROM dv WHERE k LIKE ? AND k NOT LIKE '%|%|%' GROUP BY k, p").bind(`%${cid}%`).all();
    for (const r of results || []) add(r.k, r.p, r.n);
  }
  // 로그인한 사람의 맞대결 표 (문서에 저장)
  const { results: R } = await env.DB.prepare("SELECT data FROM ratings").all();
  for (const r of R || []) {
    let d; try { d = JSON.parse(r.data); } catch { continue; }
    for (const [k, v] of Object.entries(d.duel || {})) if (v && v.p && k.split("|").length === 2 && cids.some((c) => k.includes(c))) add(k, v.p, 1);
  }
  let sent = 0;
  for (const cid of cids) {
    let best = null;
    for (const [k, P] of Object.entries(V)) {
      const [a, b] = k.split("|"); if (a !== cid && b !== cid) continue;
      const o = a === cid ? b : a, mine = P[cid] || 0, theirs = P[o] || 0, tot = mine + theirs;
      if (tot < 3 || mine >= theirs) continue;
      if (!best || tot > best.tot) best = { k, o, mine, theirs, tot, a, b };
    }
    if (!best) continue;
    const mk = `dl|${cid}|${best.k}`, last = +(await meta(env, mk)) || 0;
    if (best.tot <= last) continue;
    await setMeta(env, mk, best.tot);
    const pc = Math.round(best.mine / best.tot * 100), on = await nmOf(env, best.o);
    const msg = { t: `우리 단지가 맞대결에서 지고 있어요`, b: `vs ${on} · ${pc}% 대 ${100 - pc}% (${best.tot}표) · 우리 단지 장점 한 줄로 반격하기`, u: `/?w=${cid}#duel-${best.a}-${best.b}` };
    for (const uid of H[cid]) if (await once(env, `dl|${kday()}|${uid}`)) sent += await sendTo(env, uid, msg, origin).catch(() => 0) ? 1 : 0;
  }
  return sent;
}
const kday = () => new Date(Date.now() + 9 * 36e5).toISOString().slice(0, 10);

// 3) 주간 동네 요약 — 월요일 아침 한 번 · 알림을 켠 사람 모두 (MY에서 끈 사람 wkOff 빼고)
//  기준 동네: 우리 집 단지의 동 → 동네 주민(dhome) → 관심 단지 첫 번째의 동
//  알림 한 줄 우선순위: 우리 단지 새 거래 → 동네 대장 변화 → 맞대결 인기 1위 변화 → 동네 새 거래
//  바뀐 게 없으면 보내지 않아요 (빈 요약은 알림을 끄게 만들어요)
export async function weeklyDigest(env, origin) {
  await ensure(env);
  const out = { users: 0, sent: 0, dongs: 0 };
  const { results: S } = await env.DB.prepare("SELECT day, v FROM rksnap ORDER BY day DESC LIMIT 2").all().catch(() => ({ results: [] }));
  const s0 = S && S[0] ? JSON.parse(S[0].v) || {} : {}, s1 = S && S[1] ? JSON.parse(S[1].v) || {} : {};
  const DG = s0._dg || {}, BY = {};
  for (const [cid, dg] of Object.entries(DG)) (BY[dg] = BY[dg] || []).push(cid);
  const wk = yymmdd(Date.now() - 7 * DAY), tag = yymmdd(Date.now());
  const { results: U } = await env.DB.prepare("SELECT DISTINCT p.uid, r.data FROM push_sub p JOIN ratings r ON r.uid = p.uid").all();
  const DC = {};
  const dongInfo = async (dong) => {
    if (DC[dong]) return DC[dong];
    const ks = BY[dong] || [], o = { n: 0, mx: 0, mk: "" };
    if (ks.length) {
      const r = await env.DB.prepare("SELECT COUNT(*) n, MAX(amt) mx FROM trades WHERE d >= ? AND (dl IS NULL OR dl = 0) AND k IN (SELECT value FROM json_each(?))").bind(wk, JSON.stringify(ks)).first();
      o.n = (r && r.n) || 0; o.mx = (r && r.mx) || 0;
      if (o.mx) { const m = await env.DB.prepare("SELECT k FROM trades WHERE d >= ? AND amt = ? AND k IN (SELECT value FROM json_each(?)) LIMIT 1").bind(wk, o.mx, JSON.stringify(ks)).first(); o.mk = m ? m.k : ""; }
    }
    const t0 = (s0._top || {})[dong], t1 = (s1._top || {})[dong], v0 = (s0._vox || {})[dong], v1 = (s1._vox || {})[dong];
    o.top = t0 && t1 && t0 !== t1 ? t0 : ""; o.vox = v0 && v1 && v0 !== v1 ? v0 : "";
    out.dongs++;
    return (DC[dong] = o);
  };
  for (const r of U || []) {
    let d; try { d = JSON.parse(r.data); } catch { continue; }
    if (d.wkOff) continue;
    const hc = d.home && d.home.cid, dong = (hc && DG[hc]) || (d.dhome && typeof d.dhome.dong === "string" && d.dhome.dong) || (Array.isArray(d.watch) && DG[d.watch[0]]) || "";
    if (!dong && !hc) continue;
    out.users++;
    const parts = [];
    if (hc) { const h = await env.DB.prepare("SELECT COUNT(*) n, MAX(amt) mx FROM trades WHERE k = ? AND d >= ? AND (dl IS NULL OR dl = 0)").bind(hc, wk).first(); if (h && h.n) parts.push(`${await nmOf(env, hc)} 새 거래 ${h.n}건 · 최고 ${won(h.mx)}`); }
    const dn = String(dong).replace(/\(.*\)/, "");
    if (dong) {
      const I = await dongInfo(dong);
      if (I.top) parts.push(`${dn} 대장이 ${await nmOf(env, I.top)}${josa2(await nmOf(env, I.top))} 바뀌었어요`);
      if (I.vox) parts.push(`맞대결 인기 1위 ${await nmOf(env, I.vox)}`);
      if (I.n && !(hc && parts.length && parts[0].includes("새 거래"))) parts.push(`새 거래 ${I.n}건${I.mk ? ` · 최고 ${await nmOf(env, I.mk)} ${won(I.mx)}` : ""}`);
    }
    // 내가 올린 동네 사진을 지난주 몇 명이 봤는지 (본 사람이 있을 때만 맨 앞에)
    try { const lw = Math.floor((Date.now() + 9 * 36e5 - 4 * 864e5) / (7 * 864e5)) - 1, pv = await env.DB.prepare("SELECT COUNT(*) n FROM dphv v JOIN dph d ON d.id = v.id WHERE d.uid = ? AND d.hid = 0 AND v.wk = ?").bind(r.uid, lw).first(); if (pv && pv.n) parts.unshift(`내 동네 사진을 ${pv.n.toLocaleString()}명이 봤어요`); } catch { /* 사진 표가 아직 없어요 */ }
    if (!parts.length) continue;
    const msg = { t: `지난주 ${dn || "우리 단지"} 소식`, b: parts.slice(0, 2).join(" · "), u: "/#weekly" };
    if (await once(env, `wk|${tag}|${r.uid}`)) out.sent += (await sendTo(env, r.uid, msg, origin).catch(() => 0)) ? 1 : 0;
  }
  return out;
}
const josa2 = (w) => { const c = String(w || "").charCodeAt(String(w || "").length - 1) - 44032; return c >= 0 && c <= 11171 && c % 28 ? (c % 28 === 8 ? "로" : "으로") : "로"; };

// 청약 알림: 종을 누른 공고(ratings 문서 psw)의 특공·1순위 접수, 당첨 발표를 전날과 당일 아침에 한 번씩
export async function psNotify(env, origin) {
  await ensure(env);
  const { presaleJson } = await import("./presale.js");
  const L = await presaleJson(env).catch(() => []), P = {};
  for (const p of L) P[p.id] = p;
  const { results } = await env.DB.prepare("SELECT DISTINCT p.uid, r.data FROM push_sub p JOIN ratings r ON r.uid = p.uid").all();
  const kst = (o) => new Date(Date.now() + 9 * 36e5 + o * DAY).toISOString().slice(0, 10);
  const today = kst(0), tmr = kst(1);
  let sent = 0;
  for (const r of results || []) {
    let w = [];
    try { const d = JSON.parse(r.data); w = Array.isArray(d.psw) ? d.psw.slice(-20) : []; } catch { continue; }
    for (const id of w) {
      const p = P[id]; if (!p || !p.t) continue;
      const ev = [["sp", "특별공급 접수"], ["r1", p.k === "r" ? "접수" : "1순위 접수"], ["an", "당첨자 발표"]];
      for (const [k, l] of ev) {
        const dt = String(p.t[k] || "").slice(0, 10); if (!dt) continue;
        const when = dt === today ? "오늘" : dt === tmr ? "내일" : ""; if (!when) continue;
        if (!(await once(env, `ps|${id}|${k}|${dt}|${when}|${r.uid}`))) continue;
        const msg = { t: `${when} ${l} · ${String(p.n).slice(0, 30)}`, b: `${p.gu || ""} ${p.dong || ""} · ${dt.slice(5).replace("-", ".")}`.trim(), u: "/#pre-" + id };
        sent += (await sendTo(env, r.uid, msg, origin).catch(() => 0)) ? 1 : 0;
      }
    }
  }
  return sent;
}

// 역전 알림: 30분마다 맞대결 1등이 바뀌었는지 보고, 역전당한 단지 주민(알림 켠 '우리 집')에게 바로 알려요
//  · 3표 이상인 맞대결만 · 처음 보는 맞대결은 기록만 · 같은 맞대결은 한 사람에게 3시간에 한 번
const josa = (w) => { const c = String(w || "").charCodeAt(String(w || "").length - 1); return c >= 44032 && c <= 55203 && (c - 44032) % 28 ? "이" : "가"; };
export async function duelFlip(env, origin) {
  await ensure(env);
  const H = await homeSubs(env), cids = Object.keys(H);
  // 투표한 사람이 '결과 바뀌면 알림'을 켠 맞대결 (문서 dwatch)
  const Wt = {}, Wa = {};
  { const { results } = await env.DB.prepare("SELECT DISTINCT p.uid, r.data FROM push_sub p JOIN ratings r ON r.uid = p.uid").all();
    for (const r of results || []) { try { const d0 = JSON.parse(r.data); for (const k of d0.dwatch || []) if (typeof k === "string" && k.split("|").length === 2) (Wt[k] = Wt[k] || []).push(r.uid);
      // 알림을 켠 사람이 최근 30일 안에 투표한 맞대결은 따로 켜지 않아도 결과가 바뀌면 알려요 (하루 한 번까지)
      for (const [k, v] of Object.entries(d0.duel || {})) if (v && v.p && k.split("|").length === 2 && (+v.at || 0) > Date.now() - 30 * 864e5) (Wa[k] = Wa[k] || []).push([r.uid, v.p]);
    } catch { /* 깨진 문서 */ } } }
  { const ks = Object.keys(Wa); if (ks.length > 300) { ks.sort((x, y) => Wa[y].length - Wa[x].length); for (const k of ks.slice(300)) delete Wa[k]; } }
  if (!cids.length && !Object.keys(Wt).length && !Object.keys(Wa).length) return 0;
  const V = {}, add = (k, p, n) => { (V[k] = V[k] || {})[p] = (V[k][p] || 0) + n; };
  for (const k of new Set([...Object.keys(Wt), ...Object.keys(Wa)])) { if (cids.some((c) => k.includes(c))) continue; const { results } = await env.DB.prepare("SELECT p, COUNT(*) n FROM dv WHERE k = ? GROUP BY p").bind(k).all(); for (const r of results || []) add(k, r.p, r.n); }
  for (const cid of cids) {
    const { results } = await env.DB.prepare("SELECT k, p, COUNT(*) n FROM dv WHERE k LIKE ? AND k NOT LIKE '%|%|%' GROUP BY k, p").bind(`%${cid}%`).all();
    for (const r of results || []) add(r.k, r.p, r.n);
  }
  const { results: R } = await env.DB.prepare("SELECT uid, data FROM ratings").all();
  const MM = {}; // 맞대결별 이유(한마디): 투표한 사람에게 '상대편 새 이유' 알림용
  for (const r of R || []) {
    let d; try { d = JSON.parse(r.data); } catch { continue; }
    for (const [k, v] of Object.entries(d.duel || {})) if (v && v.p && k.split("|").length === 2 && (cids.some((c) => k.includes(c)) || Wt[k] || Wa[k])) {
      add(k, v.p, 1);
      if (Wa[k]) { const L = MM[k] = MM[k] || []; if (typeof v.m === "string" && v.m.trim()) L.push({ u: r.uid, p: v.p, at: +v.mat || +v.at || 0 }); if (Array.isArray(v.ms)) for (const z of v.ms.slice(0, 30)) if (z && typeof z.m === "string" && z.m.trim()) L.push({ u: r.uid, p: v.p, at: +z.at || 0 }); }
    }
  }
  let sent = 0;
  // 상대편 새 이유 알림: 내가 투표한 맞대결에 반대편 이유가 새로 올라오면 (한 사람에게 하루 한 번 · 글 내용은 알림에 넣지 않아요)
  { const day = Math.floor((Date.now() + 9 * 36e5) / 864e5);
    for (const [k, L] of Object.entries(MM)) {
      const mk = `mc|${k}`, prev = await meta(env, mk), n = L.length;
      if (prev === null || n <= +prev) { if (prev === null || n !== +prev) await setMeta(env, mk, n); continue; }
      await setMeta(env, mk, n);
      const nw = L.slice().sort((x, y) => y.at - x.at)[0]; if (!nw) continue;
      const [a, b] = k.split("|"), P = V[k] || {}, other = nw.p === a ? b : a, pn = await nmOf(env, nw.p), on = await nmOf(env, other);
      for (const [uid, pick] of Wa[k] || []) {
        if (uid === nw.u || pick === nw.p) continue;
        if (!(await once(env, `fm|${uid}|${day}`))) continue;
        const mv = P[pick] || 0, ov = P[nw.p] || 0;
        const m = { t: `${pn} 편에 새 이유가 올라왔어요`, b: `내가 고른 ${on} ${mv}표 : ${ov}표 · 내 편 이유도 남겨 보세요`, u: `/#duel-${a}-${b}` };
        sent += await sendTo(env, uid, m, origin).catch(() => 0) ? 1 : 0;
      }
    } }
  for (const [k, P] of Object.entries(V)) {
    const [a, b] = k.split("|"), va = P[a] || 0, vb = P[b] || 0, tot = va + vb;
    if (tot < 3) continue;
    const lead = va > vb ? a : vb > va ? b : "";
    const mk = `lead|${k}`, prev = await meta(env, mk);
    if (prev === null) { await setMeta(env, mk, lead); continue; }
    if (!lead || prev === lead) { if (lead && prev !== lead) await setMeta(env, mk, lead); continue; }
    await setMeta(env, mk, lead);
    if (!prev) continue; // 동률에서 앞서 나간 건 역전이 아니에요
    const loser = prev, winner = lead, lv = P[loser] || 0, wv = P[winner] || 0, gap = wv - lv, pc = Math.round(lv / tot * 100);
    const wn = await nmOf(env, winner), slot0 = Math.floor(Date.now() / (3 * 36e5));
    if (Wt[k]) { const ln = await nmOf(env, loser), wm = { t: `맞대결 결과가 바뀌었어요`, b: `지금 ${wn} ${Math.round(wv / tot * 100)}% : ${Math.round(lv / tot * 100)}% ${ln} · 역전됐어요`, u: `/#duel-${a}-${b}` };
      for (const uid of Wt[k]) if (!(H[loser] || []).includes(uid) && await once(env, `fl|${k}|${uid}|${slot0}`)) sent += await sendTo(env, uid, wm, origin).catch(() => 0) ? 1 : 0; }
    if (Wa[k]) { const ln = await nmOf(env, loser), day = Math.floor((Date.now() + 9 * 36e5) / 864e5), wpc = Math.round(wv / tot * 100);
      for (const [uid, pick] of Wa[k]) { if ((Wt[k] || []).includes(uid) || (H[loser] || []).includes(uid)) continue; if (!(await once(env, `fa|${uid}|${day}`))) continue;
        const am = pick === winner ? { t: `내가 고른 ${wn}${josa(wn)} 역전했어요`, b: `vs ${ln} · ${wpc}% 대 ${100 - wpc}%`, u: `/#duel-${a}-${b}` } : { t: `내가 고른 ${ln}${josa(ln)} 역전당했어요`, b: `vs ${wn} · ${100 - wpc}% 대 ${wpc}%${gap <= 3 ? ` · 단 ${gap}표 차` : ""} · 친구에게도 물어보세요`, u: `/?w=${loser}#duel-${a}-${b}` };
        sent += await sendTo(env, uid, am, origin).catch(() => 0) ? 1 : 0; } }
    if (!H[loser]) continue;
    const msg = { t: `우리 단지가 맞대결에서 역전당했어요`, b: `vs ${wn} · ${pc}% 대 ${100 - pc}%${gap <= 3 ? ` · 단 ${gap}표 차` : ""} · 친구에게도 물어보세요`, u: `/?w=${loser}#duel-${a}-${b}` };
    const slot = Math.floor(Date.now() / (3 * 36e5));
    for (const uid of H[loser]) if (await once(env, `fl|${k}|${uid}|${slot}`)) sent += await sendTo(env, uid, msg, origin).catch(() => 0) ? 1 : 0;
  }
  return sent;
}
