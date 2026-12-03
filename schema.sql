-- 대장 아파트 D1 스키마
CREATE TABLE IF NOT EXISTS users (
  uid TEXT PRIMARY KEY,          -- 앱 안에서 쓰는 무작위 ID (소셜 ID는 노출하지 않음)
  provider TEXT NOT NULL,        -- kakao / naver / google / guest
  pid TEXT NOT NULL,             -- 소셜 서비스의 사용자 ID
  created INTEGER NOT NULL,
  UNIQUE (provider, pid)
);

CREATE TABLE IF NOT EXISTS sessions (
  sid TEXT PRIMARY KEY,
  uid TEXT NOT NULL,
  expires INTEGER NOT NULL
);

-- 사용자별 참여 데이터 한 줄 (관심·임장·가격 투표·우리 단지·주민 평가·후기)
CREATE TABLE IF NOT EXISTS ratings (
  uid TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ratings_updated ON ratings (updated);
