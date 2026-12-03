# 대장 아파트 (Cloudflare Pages)

## 구조
- `public/index.html` — 앱 화면
- `public/data/core.js` — 서울 단지 데이터 (단지·점수 재료·평형별 시세)
- `public/data/tr.json` — 단지별 최근 실거래 (단지 상세를 볼 때 불러옴)
- `src/index.js`, `src/api.js` — Worker (정적 파일 + API: 로그인, 관심·투표·평가 저장)
- `wrangler.jsonc` — Worker 설정 (D1 연결, 정적 파일 폴더)
- `schema.sql` — D1 데이터베이스 테이블

## 처음 한 번 설정
1. Cloudflare 대시보드 → Storage & Databases → D1 → **Create** → 이름 `daejang`
2. 만든 DB → **Console** 탭 → `schema.sql` 내용을 붙여넣고 실행
3. Workers & Pages → 이 저장소로 만든 Pages 프로젝트 → **Settings → Bindings → Add → D1 database**
   - Variable name: `DB` / Database: `daejang`
4. Settings → **Variables and Secrets**
   - `ALLOW_GUEST` = `1` (소셜 키 넣기 전 테스트용, 오픈 전 `0`)
   - 키가 생기면: `KAKAO_CLIENT_ID`, `KAKAO_CLIENT_SECRET`, `NAVER_CLIENT_ID`, `NAVER_CLIENT_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (Secret으로 추가)
5. Build 설정: Framework preset `None`, Build command 비움, Build output directory `public`
6. 다시 배포(Deployments → Retry deployment)

## 소셜 로그인 Redirect URI (각 개발자센터에 등록)
- 카카오: `https://<도메인>/api/auth/kakao/callback`
- 네이버: `https://<도메인>/api/auth/naver/callback`
- 구글: `https://<도메인>/api/auth/google/callback`

## 데이터 갱신
실거래·K-apt 파일을 새로 받으면 `public/data/core.js`, `tr.json`만 바꿔서 커밋하면 됩니다.
