﻿-- ================================================================
-- Phase B1: 흑과 백(blackwhite_v1) 스키마
-- ================================================================
-- 2인 1:1 실시간 게임. 서버 권위(server-authoritative) 모델.
-- 핵심 원칙: 진행 중 플레이어가 낸 타일 숫자는 어느 테이블에도 저장하지 않는다.
--   종료 시점에 한 번에 blackwhite_games.final_*_plays + blackwhite_rounds 에 저장.
-- ================================================================

-- 1) rooms.game_type에 blackwhite_v1 허용
alter table public.rooms
  drop constraint if exists rooms_game_type_check;
alter table public.rooms
  add constraint rooms_game_type_check
  check (game_type in (
    'baffle_v1','wallgo_v1','sniper_v1','russian_v1','cubecount_v1','pixel_v1','blackwhite_v1'
  ));

-- 1b) 재대결 추적용 컬럼. 같은 old_room에서 두 번째 호출이 들어오면 UNIQUE로 race 방지.
alter table public.rooms add column if not exists rematch_from uuid
  references public.rooms(id) on delete set null;
create unique index if not exists rooms_rematch_from_uniq
  on public.rooms(rematch_from) where rematch_from is not null;

-- 2) blackwhite_games — 세션별 메타 + 최종 숫자 기록
create table if not exists public.blackwhite_games (
  session_id uuid primary key references public.game_sessions(id) on delete cascade,
  first_leader_side text not null check (first_leader_side in ('a','b')),
  final_a_plays jsonb,                                      -- [0..8] 순서(비어있을 수도)
  final_b_plays jsonb,
  final_score_a int,
  final_score_b int,
  started_at timestamptz not null default now(),
  ended_at timestamptz
);

-- 3) blackwhite_rounds — 라운드별 공개 기록(종료 후 일괄 INSERT)
create table if not exists public.blackwhite_rounds (
  session_id uuid not null references public.game_sessions(id) on delete cascade,
  round int not null check (round between 1 and 9),
  leader_side text not null check (leader_side in ('a','b')),
  a_tile int check (a_tile between 0 and 8),
  b_tile int check (b_tile between 0 and 8),
  result text check (result in ('a_win','b_win','draw')),
  created_at timestamptz not null default now(),
  primary key (session_id, round)
);

-- 4) quick_match_queue — 빠른 매칭 대기열(흑과 백 전용이지만 game_type 컬럼으로 확장 여지)
create table if not exists public.quick_match_queue (
  game_type text not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (game_type, user_id)
);
create index if not exists idx_quick_match_queue_game_created
  on public.quick_match_queue(game_type, created_at asc);

-- ================================================================
-- RLS
-- ================================================================
alter table public.blackwhite_games   enable row level security;
alter table public.blackwhite_rounds  enable row level security;
alter table public.quick_match_queue  enable row level security;

-- blackwhite_games: 참가자 또는 결과 소유자 SELECT.
drop policy if exists "bwg select participants" on public.blackwhite_games;
create policy "bwg select participants" on public.blackwhite_games
  for select using (
    exists (
      select 1 from public.game_sessions gs
      where gs.id = blackwhite_games.session_id
        and (
          gs.player_order ? auth.uid()::text
          or exists (
            select 1 from public.game_session_results gsr
            where gsr.session_id = gs.id and gsr.user_id = auth.uid()
          )
        )
    )
  );

-- blackwhite_rounds: 참가자 SELECT (= 종료 후 공개 기록 조회).
drop policy if exists "bwr select participants" on public.blackwhite_rounds;
create policy "bwr select participants" on public.blackwhite_rounds
  for select using (
    exists (
      select 1 from public.game_sessions gs
      where gs.id = blackwhite_rounds.session_id
        and (
          gs.player_order ? auth.uid()::text
          or exists (
            select 1 from public.game_session_results gsr
            where gsr.session_id = gs.id and gsr.user_id = auth.uid()
          )
        )
    )
  );

-- quick_match_queue: 본인 row만 SELECT/INSERT/DELETE.
drop policy if exists "qmq select self" on public.quick_match_queue;
create policy "qmq select self" on public.quick_match_queue
  for select using (auth.uid() = user_id);
drop policy if exists "qmq insert self" on public.quick_match_queue;
create policy "qmq insert self" on public.quick_match_queue
  for insert with check (auth.uid() = user_id);
drop policy if exists "qmq delete self" on public.quick_match_queue;
create policy "qmq delete self" on public.quick_match_queue
  for delete using (auth.uid() = user_id);

-- ================================================================
-- 끝
-- ================================================================
