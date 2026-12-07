// 앱이 자주 받아 가는 큰 JSON(실거래·K-apt·분양·로드뷰 시점)을 D1 한 줄(큰 건 몇 줄)에 미리 만들어 두는 캐시.
// workers.dev 주소에서는 Cache API 가 동작하지 않아서, 앱을 열 때마다 표 전체를 읽으면 D1 무료 한도(하루 500만 행 읽기)를 금방 넘어요.
// 이렇게 하면 앱을 열 때 D1 은 몇 줄만 읽고, 표 전체는 ttl 마다 한 번만 읽어요.
const MEM = {};
const PART = 500000; // 한 줄에 50만 자씩 (D1 한 줄 최대 2MB)
let ready = false;

async function ensure(env) {
  if (ready) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS blob (k TEXT PRIMARY KEY, v TEXT, at INTEGER, n INTEGER)").run();
  ready = true;
}

// build() 는 문자열이나 객체를 돌려줘요. 결과는 항상 JSON 문자열
export async function cached(env, key, ttl, build) {
  const now = Date.now(), m = MEM[key];
  if (m && now - m.at < Math.min(ttl, 120e3)) return m.v; // 같은 서버 인스턴스 안에서는 2분까지 그대로
  await ensure(env);
  const head = await env.DB.prepare("SELECT at, n FROM blob WHERE k = ?").bind(key).first();
  if (head && now - head.at < ttl) {
    if (m && m.at === head.at) { m.seen = now; return m.v; }
    let v;
    if (!head.n) v = (await env.DB.prepare("SELECT v FROM blob WHERE k = ?").bind(key).first()).v;
    else {
      const { results } = await env.DB.prepare("SELECT k, v FROM blob WHERE k > ? AND k < ?").bind(key + "#", key + "#~").all();
      results.sort((a, b) => +a.k.split("#").pop() - +b.k.split("#").pop());
      v = results.map((r) => r.v).join("");
    }
    MEM[key] = { v, at: head.at };
    return v;
  }
  let v = await build(env);
  if (typeof v !== "string") v = JSON.stringify(v);
  const st = [env.DB.prepare("DELETE FROM blob WHERE k > ? AND k < ?").bind(key + "#", key + "#~")];
  if (v.length <= PART) st.push(env.DB.prepare("INSERT OR REPLACE INTO blob (k, v, at, n) VALUES (?, ?, ?, 0)").bind(key, v, now));
  else {
    const parts = Math.ceil(v.length / PART);
    for (let i = 0; i < parts; i++) st.push(env.DB.prepare("INSERT OR REPLACE INTO blob (k, v, at, n) VALUES (?, ?, ?, 0)").bind(`${key}#${i}`, v.slice(i * PART, (i + 1) * PART), now));
    st.push(env.DB.prepare("INSERT OR REPLACE INTO blob (k, v, at, n) VALUES (?, NULL, ?, ?)").bind(key, now, parts));
  }
  await env.DB.batch(st);
  MEM[key] = { v, at: now };
  return v;
}

// 데이터가 바뀌었을 때(운영자 선택·수집 직후) 다음 요청에서 새로 만들게 해요
export async function bust(env, key) {
  delete MEM[key];
  await ensure(env);
  await env.DB.prepare("UPDATE blob SET at = 0 WHERE k = ?").bind(key).run();
}
