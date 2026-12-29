// 검색엔진용 페이지: /apt/:id (단지), /dong/:gu/:dong (동 순위), /gu/:gu (구 순위), /school/:gu/:학교 (학교별 가까운 단지), /sitemap.xml, /robots.txt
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
  const bySch = {};
  for (const x of d.L) { byId[x.i] = x; (byDong[x.g + "|" + x.d] = byDong[x.g + "|" + x.d] || []).push(x); (byGu[x.g] = byGu[x.g] || []).push(x);
    // 학교별: 단지마다 가장 가까운 초등·중학교로 묶어요 (같은 이름 학교가 다른 구에 있을 수 있어 구까지 키로)
    for (const [f, kind] of [["e", "초"], ["j", "중"]]) { const v = x[f]; if (v && v[0] && v[1] > 0) { const k = x.g + "|" + v[0]; (bySch[k] = bySch[k] || { g: x.g, n: v[0], kind, L: [] }).L.push(x); } } }
  for (const o of Object.values(bySch)) { const f = o.kind === "초" ? "e" : "j"; o.L.sort((a, b) => a[f][1] - b[f][1] || b.t - a.t); }
  for (const L of Object.values(byDong)) L.sort((a, b) => (a.dr || 999) - (b.dr || 999) || b.t - a.t);
  for (const L of Object.values(byGu)) L.sort((a, b) => (a.gr || 9999) - (b.gr || 9999) || b.t - a.t);
  MEMO = { at: d.at, rgn: d.rgn || "서울", byId, byDong, byGu, bySch, L: d.L }; MEMOAT = v.length;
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
const schU = (g, n) => `/school/${encodeURIComponent(g)}/${encodeURIComponent(n)}`, aptU = (x) => `/apt/${x.i}`, dongU = (g, d) => `/dong/${encodeURIComponent(g)}/${encodeURIComponent(d)}`, guU = (g) => `/gu/${encodeURIComponent(g)}`;

function page(origin, { title, desc, path, body, ld }) {
  const url = origin + path;
  return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${E(title)}</title><meta name="description" content="${E(desc)}"><link rel="canonical" href="${E(url)}">
<meta name="naver-site-verification" content="8d384b884ea17d577265e2d8f3e61bd93b3e9806" /><meta property="og:type" content="website"><meta property="og:site_name" content="대장 아파트"><meta property="og:title" content="${E(title)}"><meta property="og:description" content="${E(desc)}"><meta property="og:url" content="${E(url)}"><meta property="og:image" content="${E(origin)}/og.png?v=20261224b">
<link rel="icon" href="/icon-hex-192.png?v=13"><link rel="apple-touch-icon" href="/icon-180.png?v=12"><meta name="theme-color" content="#1b2a4a">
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
.tag{display:inline-block;margin-top:14px;padding:3px 9px;border-radius:6px;background:#eef1f7;color:var(--ink2);font-size:12px;font-weight:700}
.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:14px}.stats div{background:#fff;border:1px solid var(--line);border-radius:14px;padding:12px}.stats b{display:block;font-size:24px;line-height:1.1;color:var(--nv)}.stats span{font-size:12px;color:var(--ink2)}
.picks{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.pick{display:flex;flex-direction:column;gap:2px;min-width:0;padding:12px;border-radius:14px;background:#fff;border:1px solid var(--line);text-decoration:none}.pick .nm{font-size:14px;line-height:1.35;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;min-height:2.7em}.pv{font-weight:800;color:var(--gd);font-size:14px}
.duel{display:block;margin-top:12px;padding:14px;border-radius:16px;background:var(--nv);color:#fff;text-decoration:none}.duel .n{color:#c9d2e6}.dv{display:flex;align-items:center;gap:8px;margin:6px 0 8px;font-size:15px}.dv b{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dv b:last-child{text-align:right}.dv i{flex:none;font-style:normal;color:var(--gd);font-weight:800}.go{display:block;text-align:center;padding:10px;border-radius:10px;background:var(--gd);color:var(--nv);font-weight:800}
.tabs{display:inline-flex;padding:2px;border-radius:999px;background:#e8ecf3}.tabs button{border:0;background:none;padding:5px 10px;border-radius:999px;font:inherit;font-size:12px;font-weight:700;color:var(--ink2);cursor:pointer}.tabs button[aria-pressed=true]{background:var(--nv);color:#fff}
li.sr{display:block;padding:0}.srow{display:flex;align-items:center;gap:10px;padding:12px 0;text-decoration:none}.rk{flex:none;width:20px;text-align:center;font-weight:800;color:var(--ink2)}.sm{flex:1;min-width:0;display:flex;flex-direction:column}.sm .nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.sm .n{text-align:left}.wk{display:block;height:4px;margin-top:6px;border-radius:2px;background:#e8ecf3;overflow:hidden}.wk i{display:block;height:100%;background:var(--cs);border-radius:2px}.sv{flex:none;display:flex;flex-direction:column;align-items:flex-end}.sv b{font-size:14px}.sv b.ok{color:var(--ct)}
.chips{display:flex;flex-wrap:wrap;gap:6px}.chips a{padding:7px 12px;border-radius:999px;background:#fff;border:1px solid var(--line);text-decoration:none;font-weight:700;font-size:13.5px}
</style></head><body><main><a class="top" href="/"><b>&#9819;</b> 대장 아파트</a>${body}
<p class="foot">점수는 공공데이터(국토교통부 실거래·K-apt·학교알리미 등)로 모든 단지에 같은 기준을 적용해 계산하고, 주민 체감 투표를 최대 ±3점 더해요. <a href="/#method">점수 기준 보기</a></p></main></body></html>`;
}

function aptPage(S, x, origin) {
  const king = x.dr === 1 && x.dn >= 2;
  const facts = [`${x.g} ${x.d}`, x.y ? `${x.y}년 준공` : "", x.u ? `${x.u.toLocaleString()}세대` : "", x.s ? `${x.s} 도보 ${x.m}분` : ""].filter(Boolean).join(" · ");
  const rk = [x.dr ? `${x.d} 주거 ${x.dr}위${x.dn ? ` (${x.dn}곳 중)` : ""}` : "", x.gr ? `${x.g} ${x.gr}위` : ""].filter(Boolean).join(" · ");
  const sch = [x.e && x.e[0] ? `${x.e[0]} 도보 ${x.e[1]}분` : "", x.j && x.j[0] ? `${x.j[0]} 도보 ${x.j[1]}분` : "", x.k != null ? `주변 학원 ${x.k}곳` : ""].filter(Boolean).join(" · ");
  const schL = [x.e, x.j].filter((v) => v && v[0] && v[1] > 0 && S.bySch[x.g + "|" + v[0]]).map((v) => `<a href="${schU(x.g, v[0])}">${E(v[0])} 가까운 아파트</a>`).join(" · ");
  const peers = (S.byDong[x.g + "|" + x.d] || []).filter((p) => p.dr).slice(0, 10);
  const title = `${x.n} 주거 점수 ${f1(x.t)}점${x.dr ? ` · ${x.d} ${x.dr}위` : ""} | 대장 아파트`;
  const desc = `${x.n}(${facts}). 주거 점수 ${f1(x.t)}점${rk ? `, ${rk}` : ""}. 학군 ${f1(x.a[0])}/30 · 교통 ${f1(x.a[1])}/30 · 단지 ${f1(x.a[2])}/40.${sch ? " " + sch + "." : ""}`;
  const body = `<div class="bc"><a href="${guU(x.g)}">${E(S.rgn)} ${E(x.g)}</a> › <a href="${dongU(x.g, x.d)}">${E(x.d)}</a></div>
<h1>${E(x.n)}${king ? ` <span class="k" title="${E(x.d)} 대장">&#9819;</span>` : ""}</h1>
<div class="n">${E(facts)}${x.aka ? ` · 옛 이름 ${E(x.aka)}` : ""}</div>
<section class="card"><div style="display:flex;justify-content:space-between;align-items:flex-end;gap:10px"><div><div class="n">주거 점수</div><div class="big">${f1(x.t)}</div></div><div style="text-align:right;font-weight:700;line-height:1.5">${x.dr ? `${E(x.d)} 주거 <span style="color:var(--gd)">${x.dr}위</span>${x.dn ? `<span class="n"> / ${x.dn}곳</span>` : ""}` : ""}${x.gr ? `<br><span class="n">${E(x.g)} ${x.gr}위</span>` : ""}</div></div>
<div class="ax"><div>학군<b style="color:var(--cs)">${f1(x.a[0])}<span class="n">/30</span></b></div><div>교통<b style="color:var(--ct)">${f1(x.a[1])}<span class="n">/30</span></b></div><div>단지<b style="color:var(--cd)">${f1(x.a[2])}<span class="n">/40</span></b></div></div>
${sch ? `<p class="n" style="margin:12px 0 0">${E(sch)}</p>` : ""}${schL ? `<p class="n" style="margin:4px 0 0">${schL}</p>` : ""}
<a class="cta" href="/#score-${E(x.i)}">앱에서 실거래가·전세·주민 이야기 보기</a></section>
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
  const cp = L.filter((x) => x.e && x.e[1] > 0 && x.e[1] <= 5).length;
  const desc = `${S.rgn} ${g} ${d} 아파트 ${L.length}곳의 주거 점수 순위(학군·교통·단지).${k ? ` ${d} 대장은 ${k.n}(${f1(k.t)}점).` : ""}${cp ? ` 초품아(초등 도보 5분) ${cp}곳.` : ""}`;
  const row = (x) => `<li><span>${x.dr ? x.dr + ". " : ""}<a href="${aptU(x)}">${E(x.n)}</a>${x.dr === 1 ? ' <span class="k">&#9819;</span>' : ""}</span><span class="n">${f1(x.t)}점 · ${(x.u || 0).toLocaleString()}세대</span></li>`;
  const body = `<div class="bc"><a href="${guU(g)}">${E(S.rgn)} ${E(g)}</a> › ${E(d)}</div><h1>${E(d)} 대장 아파트 순위</h1><div class="n">학군 30 + 교통 30 + 단지 40 = 주거 점수 100점</div>
<section class="card"><ol>${R.map(row).join("")}</ol></section>${rest.length ? `<h2>순위 밖 소규모 단지</h2><section class="card"><ul>${rest.map(row).join("")}</ul></section>` : ""}
${(() => { const C = L.filter((x) => x.e && x.e[0] && x.e[1] > 0 && x.e[1] <= 5).sort((a, b) => a.e[1] - b.e[1] || b.t - a.t), sc = [...new Set(L.map((x) => x.e && x.e[0]).filter(Boolean))].filter((n) => S.bySch[g + "|" + n]);
  return `${C.length ? `<h2>${E(d)} 초품아 아파트</h2><section class="card"><ul>${C.map((x) => `<li><span><a href="${aptU(x)}">${E(x.n)}</a> <span class="n">${E(x.e[0])}</span></span><span class="n">도보 ${x.e[1]}분 · ${(x.u || 0).toLocaleString()}세대</span></li>`).join("")}</ul><p class="n" style="margin:10px 0 0">가장 가까운 초등학교까지 지도상 도보 5분 이내</p></section>` : ""}${sc.length ? `<h2>${E(d)} 초등학교별 가까운 아파트</h2><section class="card"><ul>${sc.map((n) => `<li><a href="${schU(g, n)}">${E(n)}</a><span class="n">${S.bySch[g + "|" + n].L.length}개 단지</span></li>`).join("")}</ul></section>` : ""}`; })()}
<a class="cta" href="/">앱에서 내 조건으로 다시 순위 보기</a><p class="n" style="margin-top:14px">기준일 ${ymd(S.at)}</p>`;
  return page(origin, { title, desc, path: dongU(g, d), body });
}

// 학교 페이지: 그 학교가 '가장 가까운 학교'인 단지들 (학교 평가는 하지 않아요)
// 흐름: 숫자 3개로 요약 → 눈에 띄는 3곳(가장 가까운·점수 1위·가장 새 아파트) → 두 곳 맞대결 투표 → 정렬 가능한 전체 목록 → 내 조건 30초 → 같은 구 다른 학교
function schoolPage(S, o, origin) {
  const f = o.kind === "초" ? "e" : "j", L = o.L, ref = "?r=seo-sch", app = (h) => `/${ref}#${h}`;
  const near = L.filter((x) => x[f][1] <= 5), acad = L.map((x) => x.k).filter((v) => v != null), dongs = [...new Set(L.map((x) => x.d))];
  const close = L[0], best = [...L].sort((a, b) => b.t - a.t)[0], newest = [...L].filter((x) => x.y).sort((a, b) => b.y - a.y || a[f][1] - b[f][1])[0];
  const picks = [[close, "가장 가까운", `도보 ${close[f][1]}분`], [best, "주거 점수 1위", `${f1(best.t)}점`], [newest, "가장 새 아파트", newest ? `${newest.y}년` : ""]].filter(([x], i, A) => x && A.findIndex(([y]) => y && y.i === x.i) === i);
  const duel = best && close && best.i !== close.i ? [close, best] : newest && close && newest.i !== close.i ? [close, newest] : null;
  const others = Object.values(S.bySch).filter((q) => q.g === o.g && q.kind === o.kind && q.n !== o.n && q.L.some((x) => dongs.includes(x.d))).slice(0, 8);
  const mx = Math.max(15, ...L.map((x) => x[f][1]));
  // 정식 이름도 함께 (학부모는 "신동초등학교 아파트"로도 검색해요)
  const full = o.n.replace(/초$/, "초등학교").replace(/중$/, "중학교"), both = full !== o.n ? `${o.n}(${full})` : o.n;
  const title = `${full} 가까운 아파트 ${L.length}곳${near.length ? ` · ${o.kind === "초" ? "초품아" : "도보 5분"} ${near.length}곳` : ""} | ${o.g} | 대장 아파트`;
  const desc = `${S.rgn} ${o.g} ${both} 근처 아파트 ${L.length}곳을 도보 거리 순으로 정리했어요.${close ? ` 가장 가까운 단지는 ${close.n}(도보 ${close[f][1]}분).` : ""}${near.length ? ` 도보 5분 이내 ${near.length}곳.` : ""} 단지별 세대수·준공·주거 점수 포함.`;
  const row = (x, i) => `<li class="sr" data-d="${x[f][1]}" data-t="${x.t}" data-y="${x.y || 0}"><a class="srow" href="${aptU(x)}"><span class="rk">${i + 1}</span><span class="sm"><b class="nm">${E(x.n)}</b><span class="n">${E(x.d)}${x.y ? ` · ${x.y}년` : ""} · ${(x.u || 0).toLocaleString()}세대</span><span class="wk"><i style="width:${Math.max(6, Math.round((1 - x[f][1] / (mx + 2)) * 100))}%"></i></span></span><span class="sv"><b class="${x[f][1] <= 5 ? "ok" : ""}">도보 ${x[f][1]}분</b><span class="n">주거 ${f1(x.t)}</span></span></a></li>`;
  const body = `<div class="bc"><a href="${guU(o.g)}">${E(S.rgn)} ${E(o.g)}</a> › ${dongs.slice(0, 3).map((d) => `<a href="${dongU(o.g, d)}">${E(d)}</a>`).join(" · ")}</div>
<span class="tag">${o.kind === "초" ? "초등학교" : "중학교"} · ${E(o.g)}</span>
<h1>${E(o.n)} 가까운 아파트</h1><div class="n">${E(full)} · ${E(dongs.slice(0, 3).join(" · "))}</div>
<div class="stats"><div><b>${L.length}</b><span>가까운 단지</span></div><div><b style="color:var(--ct)">${near.length}</b><span>도보 5분 이내</span></div><div><b>${acad.length ? Math.max(...acad).toLocaleString() : "-"}</b><span>주변 학원(동)</span></div></div>
<h2>먼저 볼 단지</h2>
<div class="picks">${picks.map(([x, l, v]) => `<a class="pick" href="${aptU(x)}"><span class="n">${l}</span><b class="nm">${E(x.n)}</b><span class="pv">${E(v)}</span></a>`).join("")}</div>
${duel ? `<a class="duel" href="/d/${duel[0].i}-${duel[1].i}${ref}"><span class="n">${E(o.n)} 학부모라면 어디?</span><span class="dv"><b>${E(duel[0].n)}</b><i>vs</i><b>${E(duel[1].n)}</b></span><span class="go">한 표 던지고 결과 보기 ›</span></a>` : ""}
<h2 style="display:flex;justify-content:space-between;align-items:center">전체 ${L.length}곳<span class="tabs" role="group" aria-label="정렬"><button data-s="d" aria-pressed="true">가까운 순</button><button data-s="t">점수 순</button><button data-s="y">새 아파트 순</button></span></h2>
<section class="card" style="padding:4px 14px"><ol id="sl">${L.map(row).join("")}</ol></section>
<a class="cta" href="${app("quick")}">출근지·예산까지 넣으면 우리 집 Top 3는? 30초 ›</a>
${others.length ? `<h2>같은 동네 다른 ${o.kind === "초" ? "초등학교" : "중학교"}</h2><div class="chips">${others.map((q) => `<a href="${schU(q.g, q.n)}">${E(q.n)} <span class="n">${q.L.length}</span></a>`).join("")}</div>` : ""}
<p class="n" style="margin-top:18px">단지에서 가장 가까운 ${o.kind === "초" ? "초등학교" : "중학교"} 기준이에요. 실제 배정은 교육청 통학구역(학구도)에 따라 달라질 수 있어요. 학교에 대한 평가는 담지 않아요. 기준일 ${ymd(S.at)}</p>
<script>(()=>{const ol=document.getElementById("sl"),B=document.querySelectorAll(".tabs button");B.forEach(b=>b.onclick=()=>{const k=b.dataset.s,L=[...ol.children];L.sort((p,q)=>k==="d"?p.dataset.d-q.dataset.d||q.dataset.t-p.dataset.t:k==="t"?q.dataset.t-p.dataset.t:q.dataset.y-p.dataset.y||p.dataset.d-q.dataset.d);L.forEach((li,i)=>{li.querySelector(".rk").textContent=i+1;ol.appendChild(li)});B.forEach(x=>x.setAttribute("aria-pressed",x===b))})})()</script>`;
  return page(origin, { title, desc, path: schU(o.g, o.n), body });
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
${(() => { const ss = Object.values(S.bySch).filter((o) => o.g === g && o.kind === "초").sort((a, b) => a.n.localeCompare(b.n, "ko")); return ss.length ? `<h2>${E(g)} 초등학교별 가까운 아파트</h2><section class="card"><ul>${ss.map((o) => `<li><a href="${schU(g, o.n)}">${E(o.n)}</a><span class="n">${o.L.length}개 단지</span></li>`).join("")}</ul></section>` : ""; })()}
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
    if (S) { for (const g of Object.keys(S.byGu)) U.push(guU(g)); for (const k of Object.keys(S.byDong)) { const [g, d] = k.split("|"); U.push(dongU(g, d)); } for (const x of S.L) U.push(aptU(x)); for (const o of Object.values(S.bySch)) U.push(schU(o.g, o.n)); }
    const lm = S ? new Date(S.at).toISOString().slice(0, 10) : "";
    return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${U.map((u) => `<url><loc>${E(origin + u)}</loc>${lm ? `<lastmod>${lm}</lastmod>` : ""}</url>`).join("\n")}\n</urlset>`, { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=3600" } });
  }
  const none = () => html(page(origin, { title: "대장 아파트", desc: "우리 동네 대장 아파트", path: p, body: `<h1>준비 중이에요</h1><a class="cta" href="/">앱 열기</a>` }), 404);
  if (!S) return none();
  let m;
  if ((m = p.match(/^\/apt\/([A-Za-z0-9_-]{2,40})\/?$/))) { const x = S.byId[m[1]]; return x ? html(aptPage(S, x, origin)) : none(); }
  if ((m = p.match(/^\/dong\/([^/]+)\/([^/]+)\/?$/))) { const g = decodeURIComponent(m[1]), d = decodeURIComponent(m[2]); return S.byDong[g + "|" + d] ? html(dongPage(S, g, d, origin)) : none(); }
  if ((m = p.match(/^\/school\/([^/]+)\/([^/]+)\/?$/))) { const o = S.bySch[decodeURIComponent(m[1]) + "|" + decodeURIComponent(m[2])]; return o ? html(schoolPage(S, o, origin)) : none(); }
  if (p === "/gu" || p === "/gu/") return html(guIndex(S, origin));
  if ((m = p.match(/^\/gu\/([^/]+)\/?$/))) { const g = decodeURIComponent(m[1]); return S.byGu[g] ? html(guPage(S, g, origin)) : none(); }
  return null;
}

// 구별 뉴스용: 그 구의 동 이름(단지 많은 순)과 상위 단지 이름
export async function guTerms(env, g) {
  const S = await snap(env); if (!S || !S.byGu[g]) return { dongs: [], apts: [] };
  const cnt = {}; for (const x of S.byGu[g]) cnt[x.d] = (cnt[x.d] || 0) + 1;
  const other = new Set(); for (const [gg, L] of Object.entries(S.byGu)) if (gg !== g) for (const x of L) other.add(x.d);
  // 다른 구에도 같은 이름이 있는 동(예: 신사동)은 구 이름이 같이 나올 때만 쓰게 빼요
  const dongs = Object.keys(cnt).filter((d) => !other.has(d)).sort((a, b) => cnt[b] - cnt[a]);
  const apts = S.byGu[g].filter((x) => x.gr).slice(0, 15).map((x) => String(x.n || "").replace(/\s+/g, "")).filter((n) => n.length >= 3);
  return { dongs, apts };
}
