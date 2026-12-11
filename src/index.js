// 대장 아파트 Worker: /api/* 는 API, /p/:id 는 의견 받기 링크(카톡 미리보기용 제목을 붙여서), 나머지는 public 폴더의 정적 파일
import { handleApi, pollMeta, slMeta, dailyOps } from "./api.js";
import { runSync } from "./sync.js";
import { runKapt } from "./kapt.js";
import { runPresale } from "./presale.js";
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
    if (/^\/(apt|dong|gu)(\/|$)|^\/(sitemap\.xml|robots\.txt)$/.test(url.pathname)) { const r = await seoRoute(env, url); if (r) return r; }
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
        .on('meta[property="og:image"]', set(url.origin + "/og-poll.png"))
        .on('meta[property="og:url"]', set(url.href))
        .transform(new Response(page.body, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } }));
    }
    // /f/:id : 내 조건 순위 공유 짧은 링크. 미리보기에 1위·조건이 보이고, 열면 저장된 조건으로 순위 화면을 열어요
    const fm = url.pathname.match(/^\/f\/([a-f0-9]{10})\/?$/);
    if (fm) {
      const page = await env.ASSETS.fetch(new Request(url.origin + "/", request));
      const r = await slMeta(env, fm[1]);
      if (!r) return page;
      const title = r.t || "내 조건 주거 대장 · 대장 아파트", desc = r.d || "집값 말고 학군·교통·단지로만 매긴 순위예요";
      const go = `/#${r.k}-${r.c}`.replace(/[^A-Za-z0-9%._#\/-]/g, "");
      const set = (v) => ({ element: (e) => e.setAttribute("content", v) });
      return new HTMLRewriter()
        .on("title", { element: (e) => e.setInnerContent(title) })
        .on("head", { element: (e) => e.prepend(`<script>if(!location.hash)history.replaceState(null,"","${go}")</script>`, { html: true }) })
        .on('meta[property="og:title"]', set(title))
        .on('meta[property="og:description"]', set(desc))
        .on('meta[name="description"]', set(desc))
        .on('meta[property="og:image"]', set(url.origin + "/og-fit.png"))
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
      const title = `${a} vs ${b} · 어디가 대장?`, desc = "주민 투표로 정하는 우리 동네 대장 · 탭 한 번이면 끝나요";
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
    if ((h === 0 && mi < 5) || (h === 14 && mi < 5)) ctx.waitUntil(runPresale(env));
    else if (event.cron === KAPT_CRON) ctx.waitUntil(runKapt(env, 10));
    else ctx.waitUntil(runSync(env, 1));
  },
};
