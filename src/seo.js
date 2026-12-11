// 검색엔진용 페이지: /apt/:id (단지), /dong/:gu/:dong (동 순위), /gu/:gu (구 순위), /sitemap.xml, /robots.txt
// 앱 화면은 #주소라 검색엔진이 못 읽어요. 그래서 단지마다 서버가 글로 된 요약 페이지를 만들어 줘요.
// 데이터는 운영자가 앱에서 '검색 페이지 갱신'을 누르면 앱이 계산한 점수·순위를 그대로 올려 둔 스냅샷이에요 (앱 화면과 숫자가 같아요).
import { cached, bust } from "./blob.js";

const KEY = "seo";
let MEMO = null, MEMOAT = -1;

async function snap(env) {
  const v = await cached(env, KEY, 1e12, async () => "null");
  if (MEMO && MEMOAT === v.length) return MEMO;
  let d = null; try { d = JSON.parse(v); } catch {}
  if (!d || !Array.isArray(d.L)) return null;
  const byId = {}, byDong = {}, byGu = {};
  for (const x of d.L) { byId[x.i] = x; (byDong[x.g + "|" + x.d] = byDong[x.g + "|" + x.d] || []).push(x); (byGu[x.g] = byGu[x.g] || []).push(x); }
  for (const L of Object.values(byDong)) L.sort((a, b) => (a.dr || 999) - (b.dr || 999) || b.t - a.t);
  for (const L of Object.values(byGu)) L.sort((a, b) => (a.gr || 9999) - (b.gr || 9999) || b.t - a.t);
  MEMO = { at: d.at, rgn: d.rgn || "서울", byId, byDong, byGu, L: d.L }; MEMOAT = v.length;
  return MEMO;
}

export async function seoSave(env, body) {
  let d; try { d = JSON.parse(body); } catch { return { error: "bad json" }; }
  if (!d || !Array.isArray(d.L) || d.L.length < 10 || d.L.length > 20000) return { error: "bad shape" };
  const ok = d.L.filter((x) => x && typeof x.i === "string" && typeof x.n === "string" && typeof x.g === "string" && typeof x.d === "string" && typeof x.t === "number");
  const v = JSON.stringify({ at: Date.now(), rgn: typeof d.rgn === "string" ? d.rgn.slice(0, 10) : "서울", L: ok });
  await bust(env, KEY);
  await cached(env, KEY, 1e12, async () => v);
  MEMO = null;
  return { ok: true, n: ok.length, bytes: v.length };
}

const E = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const f1 = (x) => (Math.round(x * 10) / 10).toFixed(1);
const ymd = (t) => { const d = new Date(t + 9 * 3600e3); return `${d.getUTCFullYear()}.${String(d.getUTCMonth() + 1).padStart(2, "0")}.${String(d.getUTCDate()).padStart(2, "0")}`; };
const aptU = (x) => `/apt/${x.i}`, dongU = (g, d) => `/dong/${encodeURIComponent(g)}/${encodeURIComponent(d)}`, guU = (g) => `/gu/${encodeURIComponent(g)}`;

function page(origin, { title, desc, path, body, ld }) {
  const url = origin + path;
  return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${E(title)}</title><meta name="description" content="${E(desc)}"><link rel="canonical" href="${E(url)}">
<meta name="naver-site-verification" content="8d384b884ea17d577265e2d8f3e61bd93b3e9806" /><meta property="og:type" content="website"><meta property="og:site_name" content="대장 아파트"><meta property="og:title" content="${E(title)}"><meta property="og:description" content="${E(desc)}"><meta property="og:url" content="${E(url)}"><meta property="og:image" content="${E(origin)}/og.png?v=20261211g">
<link rel="icon" href="/icon-192.png?v=2"><link rel="apple-touch-icon" href="/icon-180.png?v=2"><meta name="theme-color" content="#1b2a4a">
${ld ? `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, "\\u003c")}</script>` : ""}
<style>
:root{--nv:#1b2a4a;--gd:#b08a45;--ink:#10172a;--ink2:#4a5468;--line:#e3e7ef;--bg:#f3f5f9;--cs:#b5655a;--ct:#4e8a6c;--cd:#4f6aa5}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.65 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Noto Sans KR","Malgun Gothic",sans-serif;word-break:keep-all}
a{color:inherit}main{max-width:640px;margin:0 auto;padding:18px 16px 40px}
.top{display:flex;align-items:center;gap:8px;font-weight:800;color:var(--nv);text-decoration:none;font-size:16px}.top b{color:var(--gd)}
.bc{font-size:13px;color:var(--ink2);margin-top:14px}.bc a{text-decoration:none}
h1{font-size:26px;line-height:1.3;margin:6px 0 4px}h2{font-size:18px;margin:26px 0 8px}
.card{background:#fff;border:1px solid var(--line);border-radius:16px;padding:16px;margin-top:14px}
.big{font-size:40px;font-weight:800;color:var(--nv);line-height:1}.ax{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-top:14px}
.ax div{font-size:13px;color:var(--ink2)}.ax b{display:block;font-size:20px;color:var(--ink)}
.cta{display:block;text-align:center;margin-top:16px;padding:14px;border-radius:14px;background:var(--nv);color:#e6cc94;font-weight:800;text-decoration:none}
ol,ul{padding-left:0;margin:0;list-style:none}li{display:flex;justify-content:space-between;gap:10px;padding:10px 0;border-top:1px solid var(--line)}li:first-child{border-top:0}
li a{text-decoration:none;font-weight:700}li>span:first-child{min-width:0}li>span:last-child{flex:none;white-space:nowrap;text-align:right}.n{color:var(--ink2);font-size:13px}.k{color:var(--gd)}
.foot{margin-top:28px;font-size:12.5px;color:var(--ink2)}
</style></head><body><main><a class="top" href="/"><b>&#9819;</b> 대장 아파트</a>${body}
<p class="foot">점수는 공공데이터(국토교통부 실거래·K-apt·학교알리미 등)로 모든 단지에 같은 기준을 적용해 계산하고, 주민 체감 투표를 최대 ±3점 더해요. <a href="/#method">점수 기준 보기</a></p></main></body></html>`;
}

function aptPage(S, x, origin) {
  const king = x.dr === 1 && x.dn >= 2;
  const facts = [`${x.g} ${x.d}`, x.y ? `${x.y}년 준공` : "", x.u ? `${x.u.toLocaleString()}세대` : "", x.s ? `${x.s} 도보 ${x.m}분` : ""].filter(Boolean).join(" · ");
  const rk = [x.dr ? `${x.d} 주거 ${x.dr}위${x.dn ? ` (${x.dn}곳 중)` : ""}` : "", x.gr ? `${x.g} ${x.gr}위` : ""].filter(Boolean).join(" · ");
  const sch = [x.e && x.e[0] ? `${x.e[0]} 도보 ${x.e[1]}분` : "", x.j && x.j[0] ? `${x.j[0]} 도보 ${x.j[1]}분` : "", x.k != null ? `주변 학원 ${x.k}곳` : ""].filter(Boolean).join(" · ");
  const peers = (S.byDong[x.g + "|" + x.d] || []).filter((p) => p.dr).slice(0, 10);
  const title = `${x.n} 주거 점수 ${f1(x.t)}점${x.dr ? ` · ${x.d} ${x.dr}위` : ""} | 대장 아파트`;
  const desc = `${x.n}(${facts}). 주거 점수 ${f1(x.t)}점${rk ? `, ${rk}` : ""}. 학군 ${f1(x.a[0])}/30 · 교통 ${f1(x.a[1])}/30 · 단지 ${f1(x.a[2])}/40.${sch ? " " + sch + "." : ""}`;
  const body = `<div class="bc"><a href="${guU(x.g)}">${E(S.rgn)} ${E(x.g)}</a> › <a href="${dongU(x.g, x.d)}">${E(x.d)}</a></div>
<h1>${E(x.n)}${king ? ` <span class="k" title="${E(x.d)} 대장">&#9819;</span>` : ""}</h1>
<div class="n">${E(facts)}${x.aka ? ` · 옛 이름 ${E(x.aka)}` : ""}</div>
<section class="card"><div style="display:flex;justify-content:space-between;align-items:flex-end;gap:10px"><div><div class="n">주거 점수</div><div class="big">${f1(x.t)}</div></div><div style="text-align:right;font-weight:700;line-height:1.5">${x.dr ? `${E(x.d)} 주거 <span style="color:var(--gd)">${x.dr}위</span>${x.dn ? `<span class="n"> / ${x.dn}곳</span>` : ""}` : ""}${x.gr ? `<br><span class="n">${E(x.g)} ${x.gr}위</span>` : ""}</div></div>
<div class="ax"><div>학군<b style="color:var(--cs)">${f1(x.a[0])}<span class="n">/30</span></b></div><div>교통<b style="color:var(--ct)">${f1(x.a[1])}<span class="n">/30</span></b></div><div>단지<b style="color:var(--cd)">${f1(x.a[2])}<span class="n">/40</span></b></div></div>
${sch ? `<p class="n" style="margin:12px 0 0">${E(sch)}</p>` : ""}
<a class="cta" href="/#score-${E(x.i)}">앱에서 실거래가·전세·임장 기록 보기</a></section>
${peers.length > 1 ? `<h2>${E(x.d)} 주거 순위</h2><section class="card"><ol>${peers.map((p) => `<li><span>${p.dr}. ${p.i === x.i ? `<b>${E(p.n)}</b>` : `<a href="${aptU(p)}">${E(p.n)}</a>`}${p.dr === 1 ? ' <span class="k">&#9819;</span>' : ""}</span><span class="n">${f1(p.t)}점 · ${(p.u || 0).toLocaleString()}세대</span></li>`).join("")}</ol><p class="n" style="margin:10px 0 0"><a href="${dongU(x.g, x.d)}">${E(x.d)} 전체 순위 보기</a></p></section>` : ""}
<p class="n" style="margin-top:14px">기준일 ${ymd(S.at)}</p>`;
  const ld = { "@context": "https://schema.org", "@type": "ApartmentComplex", name: x.n, url: origin + aptU(x), address: { "@type": "PostalAddress", addressRegion: S.rgn, addressLocality: x.g, streetAddress: x.d, addressCountry: "KR" }, ...(x.u ? { numberOfAccommodationUnits: x.u } : {}) };
  return page(origin, { title, desc, path: aptU(x), body, ld });
}

function dongPage(S, g, d, origin) {
  const L = (S.byDong[g + "|" + d] || []);
  const R = L.filter((x) => x.dr), rest = L.filter((x) => !x.dr);
  const k = R[0];
  const title = `${d} 대장 아파트 순위${k ? ` · 1위 ${k.n}` : ""} | 대장 아파트`;
  const desc = `${S.rgn} ${g} ${d} 아파트 ${L.length}곳의 주거 점수 순위(학군·교통·단지).${k ? ` ${d} 대장은 ${k.n}(${f1(k.t)}점).` : ""}`;
  const row = (x) => `<li><span>${x.dr ? x.dr + ". " : ""}<a href="${aptU(x)}">${E(x.n)}</a>${x.dr === 1 ? ' <span class="k">&#9819;</span>' : ""}</span><span class="n">${f1(x.t)}점 · ${(x.u || 0).toLocaleString()}세대</span></li>`;
  const body = `<div class="bc"><a href="${guU(g)}">${E(S.rgn)} ${E(g)}</a> › ${E(d)}</div><h1>${E(d)} 대장 아파트 순위</h1><div class="n">학군 30 + 교통 30 + 단지 40 = 주거 점수 100점</div>
<section class="card"><ol>${R.map(row).join("")}</ol></section>${rest.length ? `<h2>순위 밖 소규모 단지</h2><section class="card"><ul>${rest.map(row).join("")}</ul></section>` : ""}
<a class="cta" href="/">앱에서 내 조건으로 다시 순위 보기</a><p class="n" style="margin-top:14px">기준일 ${ymd(S.at)}</p>`;
  return page(origin, { title, desc, path: dongU(g, d), body });
}

function guPage(S, g, origin) {
  const L = (S.byGu[g] || []), top = L.filter((x) => x.gr).slice(0, 20);
  const dongs = [...new Set(L.map((x) => x.d))].sort((a, b) => a.localeCompare(b, "ko"));
  const kings = dongs.map((d) => (S.byDong[g + "|" + d] || []).find((x) => x.dr === 1)).filter(Boolean);
  const title = `${g} 대장 아파트 순위 TOP 20${top[0] ? ` · 1위 ${top[0].n}` : ""} | 대장 아파트`;
  const desc = `${S.rgn} ${g} 아파트 ${L.length}곳의 주거 점수 순위와 동별 대장 아파트.${top[0] ? ` ${g} 1위는 ${top[0].n}(${f1(top[0].t)}점).` : ""}`;
  const body = `<div class="bc"><a href="/gu">${E(S.rgn)}</a> › ${E(g)}</div><h1>${E(g)} 대장 아파트 순위</h1><div class="n">${L.length}개 단지 · 학군·교통·단지 주거 점수 기준</div>
<section class="card"><ol>${top.map((x) => `<li><span>${x.gr}. <a href="${aptU(x)}">${E(x.n)}</a> <span class="n">${E(x.d)}</span></span><span class="n">${f1(x.t)}점</span></li>`).join("")}</ol></section>
<h2>동별 대장</h2><section class="card"><ul>${kings.map((x) => `<li><a href="${dongU(g, x.d)}">${E(x.d)}</a><span class="n"><a href="${aptU(x)}">${E(x.n)}</a> · ${f1(x.t)}점</span></li>`).join("")}</ul></section>
<a class="cta" href="/">앱에서 우리 동네 대장 보기</a><p class="n" style="margin-top:14px">기준일 ${ymd(S.at)}</p>`;
  return page(origin, { title, desc, path: guU(g), body });
}

function guIndex(S, origin) {
  const gus = Object.keys(S.byGu).sort((a, b) => a.localeCompare(b, "ko"));
  const body = `<h1>${E(S.rgn)} 구별 대장 아파트</h1><div class="n">구를 고르면 주거 점수 TOP 20과 동별 대장을 볼 수 있어요</div>
<section class="card"><ul>${gus.map((g) => { const k = S.byGu[g].find((x) => x.gr === 1); return `<li><a href="${guU(g)}">${E(g)}</a><span class="n">${k ? `1위 ${E(k.n)} · ${f1(k.t)}점` : ""}</span></li>`; }).join("")}</ul></section>
<a class="cta" href="/">앱 열기</a>`;
  return page(origin, { title: `${S.rgn} 구별 대장 아파트 순위 | 대장 아파트`, desc: `${S.rgn} ${gus.length}개 구의 대장 아파트 순위. 학군·교통·단지로 매긴 주거 점수.`, path: "/gu", body });
}

const html = (s, st = 200) => new Response(s, { status: st, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=3600" } });

export async function seoRoute(env, url) {
  // 검색 페이지 주소는 늘 대표 도메인으로 (workers.dev 로 들어와도 같은 주소로 묶여요)
  const p = url.pathname, origin = env.CANON ? "https://" + env.CANON : url.origin;
  if (p === "/robots.txt") return new Response(`User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: ${origin}/sitemap.xml\n`, { headers: { "content-type": "text/plain; charset=utf-8" } });
  const S = await snap(env);
  if (p === "/sitemap.xml") {
    const U = ["/", "/gu"];
    if (S) { for (const g of Object.keys(S.byGu)) U.push(guU(g)); for (const k of Object.keys(S.byDong)) { const [g, d] = k.split("|"); U.push(dongU(g, d)); } for (const x of S.L) U.push(aptU(x)); }
    const lm = S ? new Date(S.at).toISOString().slice(0, 10) : "";
    return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${U.map((u) => `<url><loc>${E(origin + u)}</loc>${lm ? `<lastmod>${lm}</lastmod>` : ""}</url>`).join("\n")}\n</urlset>`, { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=3600" } });
  }
  const none = () => html(page(origin, { title: "대장 아파트", desc: "우리 동네 대장 아파트", path: p, body: `<h1>준비 중이에요</h1><a class="cta" href="/">앱 열기</a>` }), 404);
  if (!S) return none();
  let m;
  if ((m = p.match(/^\/apt\/([A-Za-z0-9_-]{2,40})\/?$/))) { const x = S.byId[m[1]]; return x ? html(aptPage(S, x, origin)) : none(); }
  if ((m = p.match(/^\/dong\/([^/]+)\/([^/]+)\/?$/))) { const g = decodeURIComponent(m[1]), d = decodeURIComponent(m[2]); return S.byDong[g + "|" + d] ? html(dongPage(S, g, d, origin)) : none(); }
  if (p === "/gu" || p === "/gu/") return html(guIndex(S, origin));
  if ((m = p.match(/^\/gu\/([^/]+)\/?$/))) { const g = decodeURIComponent(m[1]); return S.byGu[g] ? html(guPage(S, g, origin)) : none(); }
  return null;
}
