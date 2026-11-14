# Brain Arena

실시간 멀티플레이 두뇌 서바이벌 보드게임.

## 현재 상태
**Phase 1 — 프로젝트 셋업 (완료)**
- Next.js 16 + TypeScript + Tailwind 4 (web/)
- Colyseus 게임 서버 스캐폴드 (server/)
- Supabase 스키마 SQL 작성 (supabase/schema.sql)
- 이메일/비밀번호 로그인·회원가입 UI

## 폴더 구조
```
brain-arena/
├── docs/              # 기획서
├── web/               # Next.js 앱 (프론트엔드)
├── server/            # Colyseus 게임 서버
├── supabase/          # 스키마 SQL
└── README.md
```

## 기술 스택
- **Frontend**: Next.js 16 + TypeScript + Tailwind 4 (web/)
- **Auth/DB**: Supabase (PostgreSQL + Auth)
- **Realtime 게임 서버**: Node.js + Colyseus 0.16 (server/, 자체 호스팅)
- **Hosting (예정)**: Vercel (web) + Fly.io 무료 티어 (server)

## 로컬 개발 시작하기

### 사전 요구
- Node.js 20 이상
- npm 10 이상
- Supabase 계정 (무료)

### 1. 저장소 클론
```bash
git clone <this repo>
cd brain-arena
```

### 2. Supabase 프로젝트 준비
1. https://supabase.com 접속 → New Project (지역: Seoul 권장)
2. 프로젝트 생성 후 **SQL Editor** 열기
3. `supabase/schema.sql` 전체를 복사해서 붙여넣고 **Run**
4. **Settings → API** 에서 다음 2개 값을 복사
   - `Project URL` → `NEXT_PUBLIC_SUPABASE_URL`
   - `anon public` key → `NEXT_PUBLIC_SUPABASE_ANON_KEY`

### 3. web/ 실행
```bash
cd web
cp .env.example .env.local
# .env.local 파일을 열어서 Supabase 값 채우기
npm install          # (이미 Phase 1에서 완료됨)
npm run dev
```
→ http://localhost:3000 열면 로그인/회원가입 가능

### 4. server/ 실행 (별도 터미널)
```bash
cd server
cp .env.example .env
npm install          # (이미 Phase 1에서 완료됨)
npm run dev
```
→ http://localhost:2567/health 로 서버 상태 확인
→ http://localhost:2567/colyseus 로 Colyseus Monitor 대시보드

## 외부 서비스 세팅 (Phase 2 이후 필요)
- [ ] **Supabase 프로젝트 생성** — 지금 필요
- [ ] **Vercel 계정 + 프로젝트 연결** — Phase 2에서
- [ ] **Fly.io 계정 + 앱 생성** — Phase 3에서

## 기획서
- [docs/01_게임기획서.md](./docs/01_게임기획서.md) — v0.2

## 다음 Phase
**Phase 2 — 로비 & 방 시스템** (5~7일)
- 로비 페이지 (공개 방 목록, 빠른 매칭)
- 방 만들기 / 참가 / 나가기
- 대기실 UI (Supabase Realtime으로 참가자 동기화)
