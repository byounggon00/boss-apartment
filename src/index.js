// 대장 아파트 Worker: /api/* 는 API, /p/:id 는 의견 받기 링크(카톡 미리보기용 제목을 붙여서), 나머지는 public 폴더의 정적 파일
import { handleApi, pollMeta } from "./api.js";
import { runSync } from "./sync.js";
import { runKapt } from "./kapt.js";
import { runPresale } from "./presale.js";
const KAPT_CRON = "3-58/5 0-12 * * *"; // 한국 시간 오전 9시~밤 10시 (K-apt 서버가 밤에 자주 멈춰요)

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      const route = url.pathname.slice(5).split("/").filter(Boolean);
      // 예외가 나도 1101 화면 대신 원인을 JSON 으로 돌려줘요 (운영 진단용)
      try { return await handleApi({ request, env, params: { route } }); }
      catch (e) { return new Response(JSON.stringify({ error: "서버 예외: " + String((e && e.message) || e).slice(0, 300), at: route.join("/") }), { status: 500, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } }); }
    }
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
    return env.ASSETS.fetch(request);
  },
  // 밤마다 실거래가 조금씩 받아 오기 (wrangler.jsonc 의 triggers.crons)
  async scheduled(event, env, ctx) {
    // 단지 기본정보(K-apt)는 하루 종일 조금씩, 실거래는 밤에만
    // 분양·청약은 하루 두 번(오전 9시대 첫 회, 밤 11시 첫 회)만 K-apt·실거래 대신 돌려요
    const t = new Date(event.scheduledTime), h = t.getUTCHours(), mi = t.getUTCMinutes();
    if ((h === 0 && mi < 5) || (h === 14 && mi < 5)) ctx.waitUntil(runPresale(env));
    else if (event.cron === KAPT_CRON) ctx.waitUntil(runKapt(env, 10));
    else ctx.waitUntil(runSync(env, 1));
  },
};
