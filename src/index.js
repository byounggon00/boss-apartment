// 대장 아파트 Worker: /api/* 는 API, /p/:id 는 의견 받기 링크(카톡 미리보기용 제목을 붙여서), 나머지는 public 폴더의 정적 파일
import { handleApi, pollMeta, dailyOps, qdNotify, adminPush, runJobs } from "./api.js";
import { nqGen, nqDay } from "./nq.js";
import { runSync } from "./sync.js";
import { runKapt } from "./kapt.js";
import { runPresale } from "./presale.js";
import { runPlans } from "./plans.js";
import { homeNotify, psNotify, weeklyDigest, duelFlip } from "./homenote.js";
import { bust } from "./blob.js";
import { runAca } from "./aca.js";
import { runRebuild } from "./rebuild.js";
import { runCctv } from "./cctv.js";
const KAPT_CRON = "3-58/5 0-12 * * *"; // 한국 시간 오전 9시~밤 10시 (K-apt 서버가 밤에 자주 멈춰요)

// 단지 id → 이름 (core.js 의 RAW 앞 두 칸). 인스턴스마다 한 번만 읽어요
let NAMES = null;
async function names(env) {
  if (NAMES) return NAMES;
  try {
    const t = await (await env.ASSETS.fetch(new Request("https://assets.local/data/core.js"))).text();
    const i = t.indexOf("RAW=") + 4, R = JSON.parse(t.slice(i, t.indexOf(";", i)));
    NAMES = Object.fromEntries(R.map((r) => [r[0], String(r[1]).replace(/\s*\(분양\)$/, "")]));
  } catch { NAMES = {}; }
  return NAMES;
}

import { seoRoute } from "./seo.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // 대표 도메인: www 는 늘 daejang.app 으로. 옛 workers.dev 주소는 MOVE_OLD=1 로 켠 뒤부터 넘겨요 (로그인 설정을 새 주소로 바꾼 다음)
    if (env.CANON && url.hostname === "www." + env.CANON) return Response.redirect("https://" + env.CANON + url.pathname + url.search, 301);
    if (env.CANON && env.MOVE_OLD === "1" && url.hostname.endsWith(".workers.dev") && !url.pathname.startsWith("/api/") && request.method === "GET") return Response.redirect("https://" + env.CANON + url.pathname + url.search, 301);
    if (url.pathname.startsWith("/api/")) {
      const route = url.pathname.slice(5).split("/").filter(Boolean);
      // 예외가 나도 1101 화면 대신 원인을 JSON 으로 돌려줘요 (운영 진단용)
      try { return await handleApi({ request, env, params: { route }, ctx }); }
      catch (e) { return new Response(JSON.stringify({ error: "서버 예외: " + String((e && e.message) || e).slice(0, 300), at: route.join("/") }), { status: 500, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } }); }
    }
    // 검색엔진용 단지·동·구 페이지, 사이트맵
    if (/^\/(apt|dong|gu|school)(\/|$)|^\/(sitemap\.xml|robots\.txt)$/.test(url.pathname)) { const r = await seoRoute(env, url); if (r) return r; }
    const pm = url.pathname.match(/^\/p\/([a-f0-9]{10})\/?$/);
    if (pm) {
      const page = await env.ASSETS.fetch(new Request(url.origin + "/", request));
      const p = await pollMeta(env, pm[1]);
      if (!p) return page;
      const names = p.ids.map((k) => (p.o[k] && p.o[k].n) || k);
      const title = `${p.nick ? p.nick + "님이 물어봐요 · " : ""}${p.q}`;
      const desc = `${names.join(" vs ")} · 탭 한 번으로 골라 주세요`;
      const set = (v) => ({ element: (e) => e.setAttribute("content", v) });
      return new HTMLRewriter()
        .on("title", { element: (e) => e.setInnerContent(title) })
        .on('meta[property="og:title"]', set(title))
        .on('meta[property="og:description"]', set(desc))
        .on('meta[name="description"]', set(desc))
        .on('meta[property="og:image"]', set(url.origin + "/og-poll.png?v=20261224b"))
        .on('meta[property="og:url"]', set(url.href))
        .transform(new Response(page.body, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } }));
    }
    // /h/부탁 : 친구 도움 정복 링크. 카톡 미리보기에 동네 이름이 보이게
    const hm = url.pathname.match(/^\/h\/([a-f0-9]{10})\/?$/);
    if (hm) {
      const page = await env.ASSETS.fetch(new Request(url.origin + "/", request));
      let d = "";
      try { const r = await env.DB.prepare("SELECT d FROM help WHERE t = ?").bind(hm[1]).first(); if (r) d = String(r.d).replace(/\(.*\)/, ""); } catch { /* 미리보기만 기본값 */ }
      const title = d ? `${d} 10문제, 대신 풀어 주실래요?` : "이 동네 10문제, 대신 풀어 주실래요?";
      const ga = (w) => (w && (w.charCodeAt(w.length - 1) - 0xac00) % 28 ? "이" : "가");
      const desc = `9개 맞히면 친구 지도에 ${d || "이 동네"}${d ? ga(d) : "가"} 채워져요 · 로그인 없이 1분`;
      const set = (v) => ({ element: (e) => e.setAttribute("content", v) });
      return new HTMLRewriter()
        .on("title", { element: (e) => e.setInnerContent(title + " · 대장 아파트") })
        .on('meta[property="og:title"]', set(title))
        .on('meta[property="og:description"]', set(desc))
        .on('meta[name="description"]', set(desc))
        .on('meta[property="og:image"]', set(url.origin + "/og-help.png?v=20261224b"))
        .on('meta[property="og:url"]', set(url.href))
        .transform(new Response(page.body, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } }));
    }
    // /n/노트-초대 · /u/후보-초대 : 임장 노트·우리 후보 초대 링크. 카톡 미리보기에 단지 이름과 초대한 사람이 보이게
    const nvm = url.pathname.match(/^\/(n|u)\/([a-f0-9]{16})-([a-f0-9]{8})\/?$/);
    if (nvm) {
      const page = await env.ASSETS.fetch(new Request(url.origin + "/", request));
      const isN = nvm[1] === "n";
      let title = isN ? "임장 노트, 둘이 같이 써요" : "우리 집 후보, 같이 채워요", desc = isN ? "각자 폰으로 체크하고 답이 같은지 비교해요" : "임장 다녀온 곳이 쌓이면 둘만의 순위가 생겨요";
      try {
        const r = await env.DB.prepare(isN ? "SELECT cid, mem, inv FROM jn WHERE id = ?" : "SELECT mem, inv FROM jnb WHERE id = ?").bind(nvm[2]).first();
        if (r && r.inv === nvm[3]) {
          const mem = JSON.parse(r.mem || "[]"); let nk = "";
          try { const d = await env.DB.prepare("SELECT json_extract(data, '$.nick') AS n FROM ratings WHERE uid = ?").bind(mem[0]).first(); nk = String((d && d.n) || "").slice(0, 12); } catch {}
          if (isN) { const N = await names(env); if (N[r.cid]) title = `${N[r.cid]} 임장 노트, 같이 써요`; }
          if (nk) desc = `${nk}님이 초대했어요 · ${desc}`;
        }
      } catch { /* 미리보기만 기본값 */ }
      const set = (v) => ({ element: (e) => e.setAttribute("content", v) });
      return new HTMLRewriter()
        .on("title", { element: (e) => e.setInnerContent(title + " · 대장 아파트") })
        .on('meta[property="og:title"]', set(title))
        .on('meta[property="og:description"]', set(desc))
        .on('meta[name="description"]', set(desc))
        .on('meta[property="og:image"]', set(url.origin + (isN ? "/og-note.png?v=20270102" : "/og-our.png?v=20270102")))
        .on('meta[property="og:url"]', set(url.href))
        .transform(new Response(page.body, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } }));
    }
    // /r/리포트 : 임장 리포트 공유 링크. 카톡 미리보기에 단지 이름이 보이게
    const rm = url.pathname.match(/^\/r\/([a-f0-9]{10})\/?$/);
    if (rm) {
      const page = await env.ASSETS.fetch(new Request(url.origin + "/", request));
      let title = "임장 리포트 · 대장 아파트", desc = "집 보러 다녀온 체크리스트를 정리했어요";
      try {
        const r = await env.DB.prepare("SELECT cid, d FROM reps WHERE id = ?").bind(rm[1]).first();
        if (r) { const N = await names(env), d = JSON.parse(r.d); if (N[r.cid]) title = `${N[r.cid]} 임장 리포트`; if (d.one) desc = `"${String(d.one).slice(0, 80)}"`; }
      } catch { /* 미리보기만 기본값 */ }
      const set = (v) => ({ element: (e) => e.setAttribute("content", v) });
      return new HTMLRewriter()
        .on("title", { element: (e) => e.setInnerContent(title) })
        .on('meta[property="og:title"]', set(title))
        .on('meta[property="og:description"]', set(desc))
        .on('meta[name="description"]', set(desc))
        .on('meta[property="og:url"]', set(url.href))
        .transform(new Response(page.body, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } }));
    }
    // /d/단지A-단지B : 입주민 단톡방 응원 링크. 카톡 미리보기에 두 단지 이름이 보이게 제목을 붙여요
    const dm = url.pathname.match(/^\/d\/([A-Za-z0-9]+)-([A-Za-z0-9]+)(?:-[a-z0-9]{1,8})?\/?$/);
    if (dm) {
      const page = await env.ASSETS.fetch(new Request(url.origin + "/", request));
      const N = await names(env);
      const a = N[dm[1]], b = N[dm[2]];
      if (!a || !b) return page;
      // 지금 스코어를 미리보기 제목에 (익명 표 + 로그인 표 · 3표 이상일 때만)
      let title = `${a} vs ${b} · 어디가 대장?`, desc = "탭 한 번으로 투표하고 바로 결과 보기 · 학군·교통·단지 데이터 비교까지";
      try {
        const k = dm[1] < dm[2] ? `${dm[1]}|${dm[2]}` : `${dm[2]}|${dm[1]}`, v = { [dm[1]]: 0, [dm[2]]: 0 };
        try { const { results } = await env.DB.prepare("SELECT p, COUNT(*) AS n FROM dv WHERE k = ? GROUP BY p").bind(k).all(); for (const r of results || []) if (r.p in v) v[r.p] += r.n; } catch { /* 표 없음 */ }
        try { const { results } = await env.DB.prepare(`SELECT json_extract(data, '$.duel."${k}".p') AS p FROM ratings WHERE data LIKE ?`).bind(`%"${k}"%`).all(); for (const r of results || []) if (r.p in v) v[r.p]++; } catch { /* 없음 */ }
        const n = v[dm[1]] + v[dm[2]];
        if (n >= 3) { const pa = Math.round(v[dm[1]] / n * 100); title = `${a} ${pa}% : ${100 - pa}% ${b}`; const gap = Math.abs(v[dm[1]] - v[dm[2]]); if (gap && gap <= 3) title += ` · ${gap}표 차`; desc = gap === 0 ? `동률이에요 · 한 표면 앞서요 · 지금 ${n}명 투표 중` : gap <= 3 ? `단 ${gap}표 차이 · 지금 ${n}명 투표 중 · 한 표 보태 주세요` : `지금 ${n}명 투표 중 · 우리 단지에 한 표 보태 주세요`; }
      } catch { /* 기본 제목 */ }
      const set = (v) => ({ element: (e) => e.setAttribute("content", v) });
      return new HTMLRewriter()
        .on("title", { element: (e) => e.setInnerContent(title) })
        .on('meta[property="og:title"]', set(title))
        .on('meta[property="og:description"]', set(desc))
        .on('meta[name="description"]', set(desc))
        .on('meta[property="og:url"]', set(url.href))
        .transform(new Response(page.body, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } }));
    }
    // /q : 이상형 월드컵(맞춤 대장 첫 화면) 초대 링크 (해시 주소는 카톡이 예전 미리보기를 오래 붙잡고 있어서 경로로 보내요)
    const qsm = url.pathname.match(/^\/q\/([a-f0-9]{8})\/?$/);
    if (/^\/q\/?$/.test(url.pathname) || qsm) {
      const page = await env.ASSETS.fetch(new Request(url.origin + "/", request));
      // 짧은 주소(/q/id)면 저장해 둔 묶음을 꺼내서, 앱이 읽기 전에 /q?묶음 으로 주소를 바꿔 둬요
      let sp = url.searchParams, pre = "";
      if (qsm) {
        let r = null; try { r = await env.DB.prepare("SELECT q FROM qsl WHERE id = ?").bind(qsm[1]).first(); } catch { /* 없음 */ }
        if (r && /^[A-Za-z0-9_=&,-]{3,700}$/.test(r.q)) { sp = new URLSearchParams(r.q); pre = `<script>history.replaceState(null,"","/q?${r.q}")</script>`; }
        else pre = `<script>history.replaceState(null,"","/q")</script>`;
      }
      // 이상형 월드컵 결과 공유: ?w=단지id&t=취향 → 미리보기에 단지 이름·취향 (단지 id는 목록에 있는 것만, 취향은 정해진 6+1개만)
      const TN = { new: "신축파", big: "대단지파", stn: "역세권파", sch: "학세권파", val: "가성비파", com: "직주근접파", bal: "균형파" };
      const w = sp.get("w") || "", tk = sp.get("t") || "", nc = (sp.get("c") || "").split(",").filter(Boolean).length, back = sp.get("r") === "1";
      const nm = /^[A-Za-z0-9_-]{2,20}$/.test(w) ? (await names(env))[w] : "";
      const img = `${url.origin}/og-wc.png?v=20261226`;
      // 단지 이름은 미리보기에 넣지 않아요(어디 살고 싶은지는 본인이 말할 일) · 배우자 초대(p=1)는 궁합, 친구는 "너는 무슨 파야?", 돌려보낸 결과는 결과 도착
      const pp = sp.get("p") === "1", tn = TN[tk] || "";
      const title = back ? (pp ? "결과 도착 · 우리 집 취향 궁합" : "결과 도착 · 취향 궁합") : pp && nc >= 4 ? `우리 집 취향 궁합 · ${nc >= 16 ? 16 : nc >= 8 ? 8 : 4}강` : tn ? `나는 ${tn}! 너는 무슨 파야?` : "살고 싶은 아파트, 16강으로 찾기";
      const desc = back ? "둘이 함께 가 볼 곳 확인하기" : pp && nc >= 4 ? "같은 후보로 각자 고르면 둘이 함께 가 볼 곳이 나와요" : "두 곳 중 살고 싶은 곳만 고르면 1분 만에 내 이상형 아파트";
      const set = (v) => ({ element: (e) => e.setAttribute("content", v) });
      return new HTMLRewriter()
        .on("head", { element: (e) => { if (pre) e.prepend(pre, { html: true }); } })
        .on("title", { element: (e) => e.setInnerContent(title) })
        .on('meta[property="og:title"]', set(title))
        .on('meta[property="og:description"]', set(desc))
        .on('meta[name="description"]', set(desc))
        .on('meta[property="og:image"]', set(img))
        .on('meta[name="twitter:image"]', set(img))
        .on('meta[property="og:url"]', set(url.href))
        .transform(new Response(page.body, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } }));
    }
    // /m/아이디 : 맞춤 대장 결과 공유 링크 → 앱이 그 결과(#fs-·#qs-)로 바로 열려요
    const mm = url.pathname.match(/^\/m\/([a-f0-9]{8})\/?$/);
    if (mm) {
      const page = await env.ASSETS.fetch(new Request(url.origin + "/", request));
      let r = null;
      try { r = await env.DB.prepare("SELECT h, t, d FROM shl WHERE id = ?").bind(mm[1]).first(); } catch { /* 없음 */ }
      if (!r || !/^(fs|qs)-[A-Za-z0-9_.~-]+$/.test(r.h)) return page;
      const title = r.t || "내 집 찾기 Top 3", desc = r.d || "집값 말고 학군·교통·단지로만 매긴 순위";
      const set = (v) => ({ element: (e) => e.setAttribute("content", v) });
      return new HTMLRewriter()
        .on("head", { element: (e) => e.prepend(`<script>history.replaceState(null,"","/#${r.h}")</script>`, { html: true }) })
        .on("title", { element: (e) => e.setInnerContent(title) })
        .on('meta[property="og:title"]', set(title))
        .on('meta[property="og:description"]', set(desc))
        .on('meta[name="description"]', set(desc))
        .on('meta[property="og:url"]', set(url.href))
        .transform(new Response(page.body, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } }));
    }
    // /z/연속/동네[/닉네임] : 대장전 기록 공유 링크 → 카톡 미리보기에 기록이 보이고, 앱은 도전장(#qc-)으로 열려요
    const zm = url.pathname.match(/^\/z\/(\d{1,3})\/([^/]{1,200})(?:\/([^/]{1,200}))?\/?$/);
    if (zm) {
      const page = await env.ASSETS.fetch(new Request(url.origin + "/", request));
      let dong = "", nick = "";
      try { dong = decodeURIComponent(zm[2]); nick = zm[3] ? decodeURIComponent(zm[3]) : ""; } catch { return page; }
      const n = +zm[1], dn = dong.replace(/\(.*\)/, "").replace(/[<>"&]/g, ""), nk = nick.replace(/[<>"&]/g, "").slice(0, 16);
      const title = n > 0 ? `${nk ? nk + "님은 " : ""}${dn} 문제 ${n}연속 정답` : `${dn} 대장전 · 우리 동네 얼마나 알아요?`;
      const desc = n > 0 ? `${n + 1}연속이면 기록을 넘어요 · 동네 문제 맞히기 대장전` : "동네 문제 맞히고 연속 기록 세우기 · 대장전";
      const img = `${url.origin}/og-quiz.png?v=20261224b`, qe = (x) => encodeURIComponent(x).replace(/[!'()*~_.]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase()), h = n > 0 ? `qc-${n}_${qe(dong)}_${qe(nick)}` : `qd-${encodeURIComponent(dong)}`;
      const set = (v) => ({ element: (e) => e.setAttribute("content", v) });
      return new HTMLRewriter()
        .on("head", { element: (e) => e.prepend(`<script>history.replaceState(null,"","/#${h}")</script>`, { html: true }) })
        .on("title", { element: (e) => e.setInnerContent(title) })
        .on('meta[property="og:title"]', set(title))
        .on('meta[property="og:description"]', set(desc))
        .on('meta[name="description"]', set(desc))
        .on('meta[property="og:image"]', set(img))
        .on('meta[name="twitter:image"]', set(img))
        .on('meta[property="og:url"]', set(url.href))
        .transform(new Response(page.body, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } }));
    }
    // /v/대결id : 1:1 대결 링크 → 카톡 미리보기에 신청자와 점수, 앱은 #vs-id로 열려요
    const vm = url.pathname.match(/^\/v\/([a-f0-9]{8})\/?$/);
    if (vm) {
      const page = await env.ASSETS.fetch(new Request(url.origin + "/", request));
      let r = null; try { r = await env.DB.prepare("SELECT d, a_nick FROM vs WHERE id = ?").bind(vm[1]).first(); } catch {}
      if (!r) return page;
      const nk = String(r.a_nick || "").replace(/[<>"&]/g, "").slice(0, 16), dn = String(r.d || "").replace(/\(.*\)/, "").replace(/[<>"&]/g, "");
      const title = nk ? `${nk}님이 1:1 대결을 신청했어요` : "1:1 대결 신청이 왔어요", desc = `${dn} 문제 10개로 승부 · 둘 다 풀면 점수가 공개돼요`;
      const img = `${url.origin}/og-quiz.png?v=20261224b`, set = (v) => ({ element: (e) => e.setAttribute("content", v) });
      return new HTMLRewriter()
        .on("head", { element: (e) => e.prepend(`<script>history.replaceState(null,"","/#vs-${vm[1]}")</script>`, { html: true }) })
        .on("title", { element: (e) => e.setInnerContent(title) })
        .on('meta[property="og:title"]', set(title))
        .on('meta[property="og:description"]', set(desc))
        .on('meta[name="description"]', set(desc))
        .on('meta[property="og:image"]', set(img))
        .on('meta[name="twitter:image"]', set(img))
        .on('meta[property="og:url"]', set(url.href))
        .transform(new Response(page.body, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } }));
    }
    // /c/단지 : 단지 공유 링크. 카톡 미리보기에 단지 이름이 보이게
    const cm = url.pathname.match(/^\/c\/([A-Za-z0-9]+)\/?$/);
    if (cm) {
      const page = await env.ASSETS.fetch(new Request(url.origin + "/", request));
      const N = await names(env), nm = N[cm[1]];
      if (!nm) return page;
      const title = `${nm} · 우리 동네 몇 위?`, desc = "학군·교통·단지 점수로 매긴 서울 아파트 순위 · 대장 아파트";
      const set = (v) => ({ element: (e) => e.setAttribute("content", v) });
      return new HTMLRewriter()
        .on("title", { element: (e) => e.setInnerContent(title) })
        .on('meta[property="og:title"]', set(title))
        .on('meta[property="og:description"]', set(desc))
        .on('meta[name="description"]', set(desc))
        .on('meta[property="og:url"]', set(url.href))
        .transform(new Response(page.body, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } }));
    }
    return env.ASSETS.fetch(request);
  },
  // 밤마다 실거래가 조금씩 받아 오기 (wrangler.jsonc 의 triggers.crons)
  async scheduled(event, env, ctx) {
    // 단지 기본정보(K-apt)는 하루 종일 조금씩, 실거래는 밤에만
    // 분양·청약은 하루 두 번(오전 9시대 첫 회, 밤 11시 첫 회)만 K-apt·실거래 대신 돌려요
    const t = new Date(event.scheduledTime), h = t.getUTCHours(), mi = t.getUTCMinutes();
    // 저녁 9시(한국) 운영 요약 알림 — 12:03 UTC 회차에서 하루 한 번
    if (h === 12 && mi < 10) ctx.waitUntil(dailyOps(env).catch(() => {}));
    // 오늘의 대장전 알림: 낮 12시(한국) 열림 · 밤 9시 10분대(한국) 연속 기록 지키기 — 켠 사람만
    // 대장전은 잠시 쉬어요 (탭에서 뺌) → 알림도 보내지 않아요. 다시 열 때 QZ_ON 을 true 로
    const QZ_ON = false;
    if (QZ_ON && h === 3 && mi >= 3 && mi < 8) ctx.waitUntil(qdNotify(env, "https://" + (env.CANON || "daejang.app"), "open").catch(() => {}));
    if (QZ_ON && h === 12 && mi >= 13 && mi < 18) ctx.waitUntil(qdNotify(env, "https://" + (env.CANON || "daejang.app"), "eve").catch(() => {}));
    // 오늘의 상식: 새벽 5시(한국) 문제 초안 만들기 → 운영자에게 알림 (승인하면 아침 7시부터 보여요)
    // 부동산 공부를 앱에서 잠시 닫아 둔 동안은 매일 초안 만들기·알림도 쉬어요 (다시 열 때 NQ_ON 을 true 로)
    const NQ_ON = false;
    if (NQ_ON && h === 20 && mi < 5) ctx.waitUntil(nqGen(env, nqDay(Date.now() + 36e5)).then((r) => adminPush(env, r.ok ? { t: "오늘의 상식 초안 " + r.n + "문제", b: "검토하고 승인해 주세요 · 운영 현황 화면", u: "/#opsadm" } : { t: "오늘의 상식 초안 실패", b: String(r.err || "").slice(0, 80), u: "/#opsadm" }, "nq|" + nqDay(Date.now() + 36e5))).catch(() => {}));
    // 학원(나이스): 한 달에 한 번 목록, 주소 좌표는 크론마다 조금씩 — 다 끝나면 아무 일도 안 해요
    ctx.waitUntil(runAca(env).catch(() => {}));
    // 주변 개발 계획(서울시 정비사업 현황): 목록은 일주일마다, 좌표는 크론마다 조금씩 — 다 채우면 아무 일도 안 해요
    // 공공 CCTV(행정안전부): 크론마다 몇 쪽씩 · 다 받으면 일주일 쉬어요
    ctx.waitUntil(runCctv(env).catch(() => {}));
    ctx.waitUntil(runRebuild(env, 12).then((r) => (r.list || r.geo) && bust(env, "rebuild")).catch(() => {}));
    // 운영자가 올려 둔 수집 대기열(생활 편의·건축물대장·학교 공시·업무지구 시간)을 5분마다 조금씩
    ctx.waitUntil(runJobs(env, ctx, mi).catch(() => {}));
    // 맞대결 역전 알림: 낮 시간(한국 9시~밤 10시) 30분마다
    if (h <= 13 && mi % 30 < 5) ctx.waitUntil(duelFlip(env, "https://" + (env.CANON || "daejang.app")).catch(() => {}));
    if ((h === 0 && mi < 5) || (h === 14 && mi < 5)) ctx.waitUntil(runPresale(env));
    // 입주 예정 단지: 매일 오전 9시 반(한국) 한 번 · 목록은 일주일마다 새로, 좌표는 조금씩
    // 우리 집 알림: 매일 오전 10시(한국) 새 실거래·순위 변동 · 주간 동네 요약은 월요일 오전 9시(한국)
    else if (h === 0 && mi >= 13 && mi < 18) ctx.waitUntil(psNotify(env, "https://" + (env.CANON || "daejang.app")).catch(() => {}));
    else if (h === 1 && mi >= 3 && mi < 8) ctx.waitUntil(homeNotify(env, "https://" + (env.CANON || "daejang.app")).catch(() => {}));
    else if (t.getUTCDay() === 1 && h === 0 && mi >= 8 && mi < 13) ctx.waitUntil(weeklyDigest(env, "https://" + (env.CANON || "daejang.app")).catch(() => {}));
    else if (h === 0 && mi >= 30 && mi < 35) ctx.waitUntil(runPlans(env).then((r) => (r.list || r.geo) && bust(env, "plans")).catch(() => {}));
    else if (event.cron === KAPT_CRON) ctx.waitUntil(runKapt(env, 10));
    else ctx.waitUntil(runSync(env, 1));
  },
};
