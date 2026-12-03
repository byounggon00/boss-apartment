// 대장 아파트 Worker: /api/* 는 API, 나머지는 public 폴더의 정적 파일
import { handleApi } from "./api.js";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      const route = url.pathname.slice(5).split("/").filter(Boolean);
      return handleApi({ request, env, params: { route } });
    }
    return env.ASSETS.fetch(request);
  },
};
