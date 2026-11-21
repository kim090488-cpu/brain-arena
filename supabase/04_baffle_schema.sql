-- ================================================================
-- Phase 3-a: 배플주식게임 (baffle_v1) 스키마
-- ================================================================
-- Brain Arena 전용 테이블을 DROP하고 플랫폼 공통 + 배플 전용 테이블 생성.
--
-- 실행 방법:
--   Supabase 대시보드 → SQL Editor에 이 파일 전체 붙여넣고 Run.
--
-- 주의:
--   - 기존 games / game_results / minigame_logs 데이터는 모두 삭제됨 (Brain Arena 테스트 데이터).
--   - rooms / room_players / profiles는 유지.
--   - Brain Arena 전용 items(reverse_dice 등)는 그대로 둠(공간 작고 무해).
-- ================================================================

-- 뷰는 FK 제약 때문에 먼저 재생성 대상으로 drop (profiles 참조만 있음)
drop view if exists public.ranking_by_points;

-- 1. Brain Arena 전용 테이블 제거
drop table if exists public.minigame_logs cascade;
drop table if exists public.game_results  cascade;
drop table if exists public.games         cascade;

-- ================================================================
-- 2. game_sessions — 플랫폼 공통 게임 세션 (모든 게임 공용)
-- ================================================================
create table public.game_sessions (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  game_type text not null,                                 -- 'baffle_v1' 등
  player_order jsonb not null,                             -- uuid[] (seat_index 순)
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  winner_id uuid references public.profiles(id)
);
create index idx_game_sessions_room      on public.game_sessions(room_id);
create index idx_game_sessions_type_date on public.game_sessions(game_type, started_at desc);

-- ================================================================
-- 3. game_session_results — 플랫폼 공통 결과/적립
-- ================================================================
create table public.game_session_results (
  session_id uuid not null references public.game_sessions(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  rank int not null,
  points_awarded int not null default 0,                   -- profiles.total_points에 더해지는 양
  final_score int not null default 0,                      -- 게임별 의미(배플: 총자산)
  payload jsonb,                                           -- 게임별 추가 통계
  primary key (session_id, user_id)
);
create index idx_gsr_user on public.game_session_results(user_id);

-- ================================================================
-- 4. stock_game_rules — 배플 전용. 비공개 규칙 보관
-- ================================================================
create table public.stock_game_rules (
  session_id uuid primary key references public.game_sessions(id) on delete cascade,
  rules jsonb not null,                                    -- 16개 규칙(상승 8 + 하락 8)
  initial_price int not null default 100,
  revealed_at timestamptz                                  -- 게임 종료 공개 시점
);

-- ================================================================
-- 5. stock_game_rounds — 배플 전용. 라운드별 집계·결과
-- ================================================================
create table public.stock_game_rounds (
  session_id uuid not null references public.game_sessions(id) on delete cascade,
  round_index int not null check (round_index between 1 and 20),
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  starting_prices jsonb not null,                          -- {A: 100, B: ...}
  ending_prices jsonb,
  deltas jsonb,                                            -- {A: {rose, fell, delta_pct}}
  volume jsonb,                                            -- {A: {buy, sell, total}}
  holdings_snapshot jsonb,                                 -- 전체 보유량 요약
  primary key (session_id, round_index)
);
create index idx_sgr_session on public.stock_game_rounds(session_id);

-- ================================================================
-- 6. stock_game_transactions — 배플 전용. 거래 로그
-- ================================================================
create table public.stock_game_transactions (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.game_sessions(id) on delete cascade,
  round_index int not null,
  user_id uuid not null references public.profiles(id),
  symbol char(1) not null check (symbol in ('A','B','C','D','E','F','G','H')),
  side text not null check (side in ('buy','sell')),
  qty int not null check (qty > 0),
  price int not null,                                      -- 체결가 (= 라운드 시작가)
  created_at timestamptz not null default now()
);
create index idx_sgt_session_round on public.stock_game_transactions(session_id, round_index);
create index idx_sgt_user          on public.stock_game_transactions(user_id);

-- ================================================================
-- 7. stock_game_player_state — 배플 전용. 플레이어 라운드별 스냅샷
-- ================================================================
create table public.stock_game_player_state (
  session_id uuid not null references public.game_sessions(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  round_index int not null,
  cash int not null,
  holdings jsonb not null,                                 -- {A: 5, B: 10, ...}
  total_asset int not null,
  rank int,
  primary key (session_id, user_id, round_index)
);
create index idx_sgps_session_round on public.stock_game_player_state(session_id, round_index);

-- ================================================================
-- RLS
-- ================================================================
alter table public.game_sessions           enable row level security;
alter table public.game_session_results    enable row level security;
alter table public.stock_game_rules        enable row level security;
alter table public.stock_game_rounds       enable row level security;
alter table public.stock_game_transactions enable row level security;
alter table public.stock_game_player_state enable row level security;

-- game_sessions: 참가자(player_order 포함) 또는 결과 테이블에 자기 row 있으면 SELECT. 쓰기는 service_role.
drop policy if exists "gs select mine" on public.game_sessions;
create policy "gs select mine" on public.game_sessions
  for select using (
    player_order ? auth.uid()::text
    or exists (
      select 1 from public.game_session_results gsr
      where gsr.session_id = game_sessions.id and gsr.user_id = auth.uid()
    )
  );

-- game_session_results: 자기 row만 SELECT.
drop policy if exists "gsr select mine" on public.game_session_results;
create policy "gsr select mine" on public.game_session_results
  for select using (auth.uid() = user_id);

-- stock_game_rules: 게임 종료 공개 후(revealed_at IS NOT NULL) + 참가자만 SELECT.
drop policy if exists "sgrules select revealed" on public.stock_game_rules;
create policy "sgrules select revealed" on public.stock_game_rules
  for select using (
    revealed_at is not null
    and exists (
      select 1 from public.game_sessions gs
      where gs.id = stock_game_rules.session_id
        and gs.player_order ? auth.uid()::text
    )
  );

-- stock_game_rounds: 참가자면 SELECT (공개 집계 데이터).
drop policy if exists "sgrounds select participants" on public.stock_game_rounds;
create policy "sgrounds select participants" on public.stock_game_rounds
  for select using (
    exists (
      select 1 from public.game_sessions gs
      where gs.id = stock_game_rounds.session_id
        and (
          gs.player_order ? auth.uid()::text
          or exists (
            select 1 from public.game_session_results gsr
            where gsr.session_id = gs.id and gsr.user_id = auth.uid()
          )
        )
    )
  );

-- stock_game_transactions: 자기 거래만 SELECT. 집계 데이터는 서버가 rounds에 공시.
drop policy if exists "sgt select mine" on public.stock_game_transactions;
create policy "sgt select mine" on public.stock_game_transactions
  for select using (auth.uid() = user_id);

-- stock_game_player_state: 자기 row만 SELECT.
drop policy if exists "sgps select mine" on public.stock_game_player_state;
create policy "sgps select mine" on public.stock_game_player_state
  for select using (auth.uid() = user_id);

-- ================================================================
-- 랭킹 뷰 재생성 (profiles 집계 그대로)
-- ================================================================
create or replace view public.ranking_by_points as
select
  id as user_id,
  username,
  avatar_url,
  level,
  total_points,
  games_played,
  wins,
  losses,
  case when games_played = 0 then 0.0
       else round(100.0 * wins::numeric / games_played, 1)
  end as win_rate
from public.profiles
order by total_points desc;

-- ================================================================
-- 끝
-- ================================================================
