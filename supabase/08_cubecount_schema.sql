-- ================================================================
-- Phase C1: 큐브 세기(cubecount_v1) 스키마
-- ================================================================
-- 3D로 쌓인 큐브 개수를 먼저 맞히는 2~4인 온라인 경쟁 게임. 로컬 전용 모드에서
-- 온라인으로 전환(2026-11-26).
--
-- 플랫폼 공통 테이블(game_sessions, game_session_results, profiles)을 사용하고,
-- 큐브 세기 전용은 cubecount_games, cubecount_rounds로 분리.
-- ================================================================

-- 1) rooms.game_type에 cubecount_v1 허용
alter table public.rooms
  drop constraint if exists rooms_game_type_check;
alter table public.rooms
  add constraint rooms_game_type_check
  check (game_type in ('baffle_v1','wallgo_v1','sniper_v1','russian_v1','cubecount_v1'));

-- 2) cubecount_games — 세션별 설정과 최종 결과
create table if not exists public.cubecount_games (
  session_id uuid primary key references public.game_sessions(id) on delete cascade,
  total_stages int not null default 10 check (total_stages between 1 and 30),
  stage_seconds int not null default 90 check (stage_seconds between 10 and 600),
  seed_base bigint not null,
  max_players int not null check (max_players between 2 and 4),
  final_scores jsonb,                                         -- {user_id: {score}}
  started_at timestamptz not null default now(),
  ended_at timestamptz
);

-- 3) cubecount_rounds — 스테이지별 결과(정답/승자). 리플레이·통계용.
create table if not exists public.cubecount_rounds (
  session_id uuid not null references public.game_sessions(id) on delete cascade,
  stage int not null,
  correct_answer int not null,
  winner_user_id uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  primary key (session_id, stage)
);

-- ================================================================
-- RLS
-- ================================================================
alter table public.cubecount_games  enable row level security;
alter table public.cubecount_rounds enable row level security;

-- cubecount_games: 참가자 또는 결과 소유자만 SELECT. 쓰기는 service_role.
drop policy if exists "ccg select participants" on public.cubecount_games;
create policy "ccg select participants" on public.cubecount_games
  for select using (
    exists (
      select 1 from public.game_sessions gs
      where gs.id = cubecount_games.session_id
        and (
          gs.player_order ? auth.uid()::text
          or exists (
            select 1 from public.game_session_results gsr
            where gsr.session_id = gs.id and gsr.user_id = auth.uid()
          )
        )
    )
  );

-- cubecount_rounds: 같은 세션 참가자 SELECT.
drop policy if exists "ccr select participants" on public.cubecount_rounds;
create policy "ccr select participants" on public.cubecount_rounds
  for select using (
    exists (
      select 1 from public.game_sessions gs
      where gs.id = cubecount_rounds.session_id
        and (
          gs.player_order ? auth.uid()::text
          or exists (
            select 1 from public.game_session_results gsr
            where gsr.session_id = gs.id and gsr.user_id = auth.uid()
          )
        )
    )
  );

-- ================================================================
-- 끝
-- ================================================================
