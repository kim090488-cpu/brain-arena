-- ================================================================
-- Phase W1: 벽바둑(Wall Go, wallgo_v1) 스키마
-- ================================================================
-- 배플주식게임(baffle_v1)과 같은 플랫폼 공통 테이블(game_sessions,
-- game_session_results)을 사용하고, 벽바둑 전용 데이터만 별도 테이블로 분리.
--
-- 실행 방법:
--   Supabase 대시보드 → SQL Editor에 이 파일 전체 붙여넣고 Run.
--
-- 멱등:
--   - CREATE TABLE IF NOT EXISTS / DROP POLICY IF EXISTS … 패턴.
--   - rooms.game_type 컬럼 추가는 ADD COLUMN IF NOT EXISTS.
-- ================================================================

-- ================================================================
-- 1. rooms.game_type 컬럼 추가 (기존 배플 방은 baffle_v1로 백필)
-- ================================================================
alter table public.rooms
  add column if not exists game_type text not null default 'baffle_v1';

-- CHECK 제약 (이미 있을 수 있어 멱등)
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'rooms_game_type_check'
  ) then
    alter table public.rooms
      add constraint rooms_game_type_check
      check (game_type in ('baffle_v1','wallgo_v1'));
  end if;
end$$;

create index if not exists idx_rooms_game_type_status
  on public.rooms(game_type, status, created_at desc);

-- ================================================================
-- 2. wallgo_games — 세션별 보드/variant/최종 결과
-- ================================================================
-- game_sessions(공통 테이블)와 1:1. 벽바둑 전용 설정과 종료 시점에만 들어가는
-- 영역 계산 결과(영역별 소유자, 점수, 벽 개수 등)를 담는다.
create table if not exists public.wallgo_games (
  session_id uuid primary key references public.game_sessions(id) on delete cascade,
  board_size int not null default 7 check (board_size between 5 and 11),
  max_players int not null check (max_players between 2 and 4),
  pieces_per_player int not null default 2 check (pieces_per_player between 1 and 3),
  move_range int not null default 2 check (move_range between 1 and 3),
  turn_seconds int not null default 30 check (turn_seconds between 10 and 180),
  tie_break text not null default 'fewer_walls'
    check (tie_break in ('fewer_walls','first_move','draw')),
  area_rule text not null default 'own_only'
    check (area_rule in ('own_only','split')),
  variant jsonb,                                            -- 그 외 커스텀 플래그
  final_scores jsonb,                                       -- {user_id: {score, pieces}}
  final_regions jsonb,                                      -- [{cells:[[r,c]], owner_id, score, neutral}]
  final_walls jsonb                                         -- [{orient:'h'|'v', r, c, by}]
);
create index if not exists idx_wallgo_games_session on public.wallgo_games(session_id);

-- ================================================================
-- 3. wallgo_moves — 턴별 액션 로그 (리플레이/치팅분석/리커버리)
-- ================================================================
-- 셋업 배치(place)도 한 액션으로 기록. 이동/벽 설치는 같은 turn_index에 2행이
-- 들어갈 수도 있으므로 action_kind로 구분.
create table if not exists public.wallgo_moves (
  id bigserial primary key,
  session_id uuid not null references public.game_sessions(id) on delete cascade,
  turn_index int not null,                                  -- 0부터 증가
  action_index int not null default 0,                      -- 같은 턴 내 순서(place=0, move=0, wall=1)
  user_id uuid not null references public.profiles(id),
  action_kind text not null check (action_kind in ('place','move','wall','skip')),
  payload jsonb not null,                                   -- {piece_id,from:[r,c],to:[r,c]} / {orient,r,c} / {at:[r,c]}
  created_at timestamptz not null default now()
);
create index if not exists idx_wallgo_moves_session_turn
  on public.wallgo_moves(session_id, turn_index, action_index);

-- ================================================================
-- RLS
-- ================================================================
alter table public.wallgo_games enable row level security;
alter table public.wallgo_moves enable row level security;

-- wallgo_games: 참가자 또는 결과 소유자만 SELECT. 쓰기는 service_role.
drop policy if exists "wgg select participants" on public.wallgo_games;
create policy "wgg select participants" on public.wallgo_games
  for select using (
    exists (
      select 1 from public.game_sessions gs
      where gs.id = wallgo_games.session_id
        and (
          gs.player_order ? auth.uid()::text
          or exists (
            select 1 from public.game_session_results gsr
            where gsr.session_id = gs.id and gsr.user_id = auth.uid()
          )
        )
    )
  );

-- wallgo_moves: 같은 세션 참가자 SELECT.
drop policy if exists "wgm select participants" on public.wallgo_moves;
create policy "wgm select participants" on public.wallgo_moves
  for select using (
    exists (
      select 1 from public.game_sessions gs
      where gs.id = wallgo_moves.session_id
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
