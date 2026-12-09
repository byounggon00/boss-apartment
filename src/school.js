// 학교알리미 공시정보 OpenAPI — 항목별 apiType 번호를 확인하는 운영자 점검용
// 개발자 가이드가 PDF라서, 번호를 하나씩 불러 보고 어떤 항목이 나오는지 보여줘요
const URL0 = "https://www.schoolinfo.go.kr/openApi.do";

export async function schoolProbe(env, from, to, kind, yr) {
  if (!env.SCHOOLINFO_KEY) return { error: "SCHOOLINFO_KEY 없음" };
  const out = [];
  for (let t = from; t <= to; t++) {
    const q = `?apiKey=${encodeURIComponent(env.SCHOOLINFO_KEY)}&apiType=${t}&pbanYr=${yr}&schulKndCode=${kind}&sidoCode=11`;
    try {
      const r = await fetch(URL0 + q, { signal: AbortSignal.timeout(12000) });
      const x = await r.text();
      let j = null; try { j = JSON.parse(x); } catch { /* JSON 아님 */ }
      const arr = j && (Array.isArray(j.list) ? j.list : Object.values(j).find((v) => Array.isArray(v)));
      out.push({ t, status: r.status, top: j ? Object.keys(j).slice(0, 6) : null, n: arr ? arr.length : null,
        keys: arr && arr[0] ? Object.keys(arr[0]).slice(0, 40) : null, first: arr && arr[0] ? JSON.stringify(arr[0]).slice(0, 400) : null,
        head: arr ? null : x.slice(0, 200) });
    } catch (e) { out.push({ t, error: String(e.message || e).slice(0, 100) }); }
  }
  return out;
}
