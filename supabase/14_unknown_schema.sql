-- Phase U1: 언노운(unknown_v1) 스키마 — 데블스플랜 S2 데스룸
-- CUSTOM 4~6인 개인전. 8개 히든 룰(처음엔 비공개, 라운드마다 1개씩 공개).
-- 보드 크기 가변(4명=5x5, 5명=6x6, 6명=7x7). 중앙 1칸=골인.
-- 셀 색은 6색 중 하나로 서버 seed 기반 랜덤 생성.
-- 큐브 6면 대면쌍: red-yellow / blue-green / purple-white. 초기 top=white.
-- 패턴: 러시안/수식양궁/오목 동일 "rules 테이블 seed + 세션 rules_snapshot".

-- 1) rooms.game_type 체크에 unknown_v1 허용
alter table public.rooms
  drop constraint if exists rooms_game_type_check;
alter table public.rooms
  add constraint rooms_game_type_check
  check (game_type in (
    'baffle_v1','wallgo_v1','sniper_v1','russian_v1','cubecount_v1',
    'pixel_v1','blackwhite_v1','archery_v1','point_omok_v1','unknown_v1'
  ));

-- 2) unknown_rules — 기본값 seed(관리자가 Supabase SQL Editor로 수정)
create table if not exists public.unknown_rules (
  mode text primary key check (mode in ('custom')),
  practice_rounds int not null default 0 check (practice_rounds between 0 and 10),
  turn_seconds int not null default 60 check (turn_seconds between 10 and 600),
  max_rounds int not null default 30 check (max_rounds between 5 and 100),
  max_moves_per_turn int not null default 10 check (max_moves_per_turn between 1 and 50),
  exile_threshold int not null default 3 check (exile_threshold between 1 and 10),
  penalty_points int not null default 30 check (penalty_points between 0 and 200),
  enabled_rules int[] not null default '{1,2,3,4,5,6,7,8}',
  reveal_order int[] not null default '{1,2,3,4,5,6,7,8}',
  push_at_edge text not null default 'block'
    check (push_at_edge in ('block','wrap','drop')),
  updated_at timestamptz not null default now()
);

insert into public.unknown_rules (mode) values ('custom') on conflict (mode) do nothing;

-- 3) unknown_games — 세션 스냅샷 + 최종 결과
create table if not exists public.unknown_games (
  session_id uuid primary key references public.game_sessions(id) on delete cascade,
  mode text not null check (mode in ('custom')),
  rules_snapshot jsonb not null,
  board_size int not null,
  board_cells jsonb not null,
  goal_row int not null,
  goal_col int not null,
  player_order jsonb not null,
  final_positions jsonb,
  final_rankings jsonb,
  started_at timestamptz not null default now(),
  ended_at timestamptz
);

-- 4) unknown_moves — 액션 로그(리플레이 분석용, P2에서 UI 노출)
create table if not exists public.unknown_moves (
  id bigserial primary key,
  session_id uuid not null references public.game_sessions(id) on delete cascade,
  round int not null,
  turn_seq int not null,
  user_id uuid not null references public.profiles(id),
  move_kind text not null check (
    move_kind in (
      'basic_move','push','exile','color_change',
      'move_other','extra_move','goal','timeout','skipped'
    )
  ),
  direction text,
  payload jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_unknown_moves_session on public.unknown_moves(session_id, round, turn_seq);

-- RLS
alter table public.unknown_rules enable row level security;
alter table public.unknown_games enable row level security;
alter table public.unknown_moves enable row level security;

drop policy if exists "unknown_rules select all" on public.unknown_rules;
create policy "unknown_rules select all" on public.unknown_rules
  for select using (auth.role() = 'authenticated');

drop policy if exists "unknown_games select all" on public.unknown_games;
create policy "unknown_games select all" on public.unknown_games
  for select using (auth.role() = 'authenticated');

drop policy if exists "unknown_moves select all" on public.unknown_moves;
create policy "unknown_moves select all" on public.unknown_moves
  for select using (auth.role() = 'authenticated');

-- 쓰기는 service_role 전용.
