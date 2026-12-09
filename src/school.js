// 학교알리미 공시정보 OpenAPI — 항목별 apiType 번호를 확인하는 운영자 점검용
// 개발자 가이드가 PDF라서, 번호를 하나씩 불러 보고 어떤 항목이 나오는지 보여줘요
const URL0 = "https://www.schoolinfo.go.kr/openApi.do";

export async function schoolProbe(env, from, to, kind, yr) {
  if (!env.SCHOOLINFO_KEY) return { error: "SCHOOLINFO_KEY 없음" };
  // 번호마다 동시에 불러요 (하나씩 기다리면 서버 제한 시간을 넘어서 화면이 안 열려요) · https가 막히면 http로 한 번 더
  const one = async (t) => {
    const q = `?apiKey=${encodeURIComponent(env.SCHOOLINFO_KEY)}&apiType=${t}&pbanYr=${yr}&schulKndCode=${kind}&sidoCode=11`;
    let last = "";
    for (const base of [URL0, URL0.replace("https", "http")]) {
      try {
        const r = await fetch(base + q, { signal: AbortSignal.timeout(8000) });
        const x = await r.text();
        let j = null; try { j = JSON.parse(x); } catch { /* JSON 아님 */ }
        const arr = j && (Array.isArray(j.list) ? j.list : Object.values(j).find((v) => Array.isArray(v)));
        return { t, via: base.slice(0, 5), status: r.status, top: j ? Object.keys(j).slice(0, 6) : null, n: arr ? arr.length : null,
          keys: arr && arr[0] ? Object.keys(arr[0]).slice(0, 40) : null, first: arr && arr[0] ? JSON.stringify(arr[0]).slice(0, 300) : null,
          head: arr ? null : x.slice(0, 200) };
      } catch (e) { last = base.slice(0, 5) + " " + (e.name === "TimeoutError" ? "시간 초과" : String(e.message || e).slice(0, 80)); }
    }
    return { t, error: last };
  };
  const ts = []; for (let t = from; t <= to; t++) ts.push(t);
  return Promise.all(ts.map(one));
}
