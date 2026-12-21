// 오늘의 상식: 새벽에 부동산 뉴스(제목·요약)를 모아 AI가 문제 초안 10개를 만들고, 운영자가 승인한 것만 아침 7시(한국)부터 보여줘요
// · 기사 본문은 가져오지 않아요 (네이버 검색 API의 제목·요약·링크만)
// · AI 키: Cloudflare Secrets 의 ANTHROPIC_API_KEY · 모델은 NQ_MODEL(없으면 기본값)
const kday = (t = Date.now()) => new Date(t + 9 * 36e5).toISOString().slice(0, 10);
const strip = (s) => String(s || "").replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
export async function nqEnsure(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS nq (day TEXT PRIMARY KEY, data TEXT, news TEXT, st INTEGER, at INTEGER, err TEXT)").run();
}
async function nqNews(env) {
  const HUB = !!(env.NAVER_SEARCH_ID && env.NAVER_SEARCH_SECRET), NID = HUB ? env.NAVER_SEARCH_ID : env.NAVER_CLIENT_ID, NSEC = HUB ? env.NAVER_SEARCH_SECRET : env.NAVER_CLIENT_SECRET;
  if (!NID || !NSEC) throw new Error("naver key");
  const Q = ["부동산 정책", "아파트 청약", "전세 시장", "주택담보대출 금리", "재건축 재개발", "아파트 매매 거래", "주택 공급", "부동산 세금"];
  const one = async (q) => { try { const qs = `query=${encodeURIComponent(q)}&display=30&sort=date`; const r = HUB ? await fetch(`https://naverapihub.apigw.ntruss.com/search/v1/news?${qs}`, { headers: { "X-NCP-APIGW-API-KEY-ID": NID, "X-NCP-APIGW-API-KEY": NSEC } }) : await fetch(`https://openapi.naver.com/v1/search/news.json?${qs}`, { headers: { "X-Naver-Client-Id": NID, "X-Naver-Client-Secret": NSEC } }); if (!r.ok) return []; const j = await r.json(); return j.items || []; } catch { return []; } };
  const all = (await Promise.all(Q.map(one))).flat(), seen = new Set(), out = [], since = Date.now() - 36 * 36e5;
  for (const it of all) {
    const t = strip(it.title), d = strip(it.description), at = Date.parse(it.pubDate) || 0, u = String(it.originallink || it.link || "");
    if (!t || at < since || !/^https?:\/\//.test(u)) continue;
    const k = t.replace(/\s/g, "").slice(0, 22); if (seen.has(k)) continue; seen.add(k);
    let s = ""; try { s = new URL(u).hostname.replace(/^www\./, ""); } catch {}
    out.push({ t: t.slice(0, 90), d: d.slice(0, 220), u, s, at });
  }
  out.sort((a, b) => b.at - a.at);
  return out.slice(0, 40);
}
const PROMPT = (N, day) => `오늘은 ${day}(한국)이에요. 아래는 오늘 새벽까지 나온 한국 부동산 뉴스의 제목과 요약이에요 (번호 · 제목 · 요약).

${N.map((x, i) => `[${i}] ${x.t} · ${x.d}`).join("\n")}

이 뉴스를 바탕으로, 일반인이 부동산 상식을 배울 수 있는 4지선다 문제 10개를 만들어 주세요.
규칙:
- 문제의 정답은 위 제목·요약에 적힌 사실, 또는 그 기사를 이해하는 데 필요한 널리 알려진 부동산 용어·제도 지식만으로 정할 수 있어야 해요. 확실하지 않으면 그 기사는 쓰지 마세요.
- 투자 권유, 집값 전망, "사라/팔라" 같은 판단을 묻거나 답하지 마세요. 특정 단지나 지역을 깎아내리지 마세요. 정치적으로 한쪽 편을 드는 표현을 쓰지 마세요.
- 금리·한도·세율처럼 바뀌는 숫자를 쓰면 해설에 "${day} 기사 기준"처럼 기준을 밝혀 주세요.
- 문제는 40자 안, 보기는 각 20자 안, 해설은 2문장 안. 쉬운 말로.
- 서로 다른 기사로 10개를 고르게 (같은 기사 최대 2문제).
- 보기 4개 중 첫 번째가 정답이에요 (앱이 섞어요). 오답도 그럴듯하게.
JSON 배열만 출력하세요. 다른 글은 쓰지 마세요. 형식:
[{"q":"문제","o":["정답","오답1","오답2","오답3"],"e":"해설","n":기사번호}]`;
export async function nqGen(env, day) {
  await nqEnsure(env); day = day || kday();
  try {
    if (!env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY 없음");
    const N = await nqNews(env); if (N.length < 5) throw new Error("뉴스 부족 " + N.length);
    const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model: env.NQ_MODEL || "claude-sonnet-5-5", max_tokens: 4000, messages: [{ role: "user", content: PROMPT(N, day) }] }) });
    if (!r.ok) throw new Error("AI " + r.status + " " + (await r.text()).slice(0, 160));
    const j = await r.json(), txt = (j.content || []).map((c) => c.text || "").join(""), m = txt.match(/\[[\s\S]*\]/);
    let L = []; try { L = JSON.parse(m ? m[0] : "[]"); } catch { throw new Error("AI 응답 형식"); }
    L = L.filter((x) => x && typeof x.q === "string" && Array.isArray(x.o) && x.o.length === 4 && x.o.every((o) => typeof o === "string") && N[x.n]).slice(0, 12)
      .map((x) => ({ q: x.q.slice(0, 80), o: x.o.map((o) => o.slice(0, 40)), e: String(x.e || "").slice(0, 200), t: N[x.n].t, u: N[x.n].u, s: N[x.n].s }));
    if (L.length < 5) throw new Error("문제 " + L.length + "개");
    await env.DB.prepare("INSERT INTO nq (day, data, news, st, at, err) VALUES (?, ?, ?, 0, ?, NULL) ON CONFLICT(day) DO UPDATE SET data = excluded.data, news = excluded.news, st = 0, at = excluded.at, err = NULL").bind(day, JSON.stringify(L), JSON.stringify(N.slice(0, 20)), Date.now()).run();
    return { ok: 1, n: L.length };
  } catch (e) {
    await env.DB.prepare("INSERT INTO nq (day, data, news, st, at, err) VALUES (?, '[]', '[]', 0, ?, ?) ON CONFLICT(day) DO UPDATE SET err = excluded.err, at = excluded.at WHERE nq.st = 0").bind(day, Date.now(), String(e.message || e).slice(0, 200)).run().catch(() => {});
    return { ok: 0, err: String(e.message || e) };
  }
}
export { kday as nqDay };
