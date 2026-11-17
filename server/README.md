# Brain Arena — Game Server (Colyseus)

Node.js + TypeScript + [Colyseus](https://colyseus.io/) 기반의 실시간 게임 서버.
기획서 6장 "실시간 멀티플레이 아키텍처" 참조.

## 로컬 개발

```bash
cp .env.example .env
# .env에 SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_JWT_SECRET 입력

npm install
npm run dev     # tsx watch — 파일 변경 시 자동 재시작
```

기본 포트는 `2567`. 헬스체크는 `GET /health`, Colyseus 모니터 패널은 `/colyseus`.

Next.js 쪽 `.env.local` 에는 다음을 추가:

```
NEXT_PUBLIC_COLYSEUS_URL=ws://localhost:2567
SUPABASE_SERVICE_ROLE_KEY=<위와 동일>
```

## 룸 구조

- `game` — 1 게임 = 1 룸. `filterBy(["gameId"])`로 같은 gameId는 같은 방에 join.
  - 클라이언트: `client.joinOrCreate("game", { gameId, token })`
  - `onAuth`에서 Supabase JWT(HS256) 검증
  - `onJoin`에서 `games.player_order` 소속 확인
  - `onLeave` → `allowReconnection(60)` 60초 재접속 유예
- Phase 4에서 턴/주사위/이동 추가, Phase 5에서 미니게임 추가 예정.

## Fly.io 배포 (최초 1회)

```bash
# 1. CLI 설치 후 로그인
flyctl auth login

# 2. 앱 생성 (fly.toml의 app 이름이 유니크해야 함)
flyctl launch --no-deploy --copy-config

# 3. 시크릿 주입 — 절대 fly.toml에 넣지 말 것
flyctl secrets set \
  SUPABASE_URL="https://xxxxx.supabase.co" \
  SUPABASE_SERVICE_ROLE_KEY="eyJ..." \
  SUPABASE_JWT_SECRET="super-long-secret" \
  CORS_ORIGIN="https://brain-arena.vercel.app"

# 4. 배포
flyctl deploy
```

이후 재배포는 `flyctl deploy` 만.

## 운영 체크리스트

- `/health` 가 200을 반환하는가
- `/colyseus` 모니터에 active room이 보이는가
- `fly logs` 에 `[game:...]` 로그가 찍히는가
- WebSocket 접속 끊김 시 60초 내 재접속되면 `reconnect` 로그가 뜨는가
