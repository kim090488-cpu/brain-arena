-- Phase TE1: Tower of Equations(tower_equation_v1) 스키마 — 수식 타워
-- 하노이 스타일 N타워, 블록(숫자/연산+숫자) 이동/뒤집기로 목표 숫자 수식 완성.
-- 선언 시스템: 공개 최저 선언 경쟁 → 도전자 결정 → 실제 수식 구성.
-- 점수 규칙: 성공 +1, 실패 -1. 먼저 목표 점수 도달자 승리.
-- 패턴: 러시안/수식양궁/오목/언노운 동일 "rules 테이블 seed + rules_snapshot 복사".

-- 1) rooms.game_type 체크에 tower_equation_v1 허용
alter table public.rooms
  drop constraint if exists rooms_game_type_check;
alter table public.rooms
  add constraint rooms_game_type_check
  check (game_type in (
    'baffle_v1','wallgo_v1','sniper_v1','russian_v1','cubecount_v1',
    'pixel_v1','blackwhite_v1','archery_v1','point_omok_v1','unknown_v1',
    'tower_equation_v1'
  ));

-- 2) tower_equation_rules — 난이도별 기본값 seed
create table if not exists public.tower_equation_rules (
  difficulty text primary key check (difficulty in ('easy','normal','hard','expert')),
  players_min int not null check (players_min >= 2),
  players_max int not null check (players_max <= 6),
  towers_count int not null check (towers_count between 2 and 8),
  block_count int not null check (block_count between 3 and 20),
  tower_height_max int not null check (tower_height_max between 3 and 20),
  target_score int not null default 7 check (target_score between 1 and 30),
  bid_seconds int not null check (bid_seconds between 15 and 600),
  challenge_seconds int not null check (challenge_seconds between 15 and 600),
  allowed_ops text[] not null,
  score_success int not null default 1 check (score_success between 0 and 10),
  score_fail int not null default -1 check (score_fail between -10 and 0),
  updated_at timestamptz not null default now()
);

insert into public.tower_equation_rules
  (difficulty, players_min, players_max, towers_count, block_count, tower_height_max, target_score, bid_seconds, challenge_seconds, allowed_ops)
values
  ('easy',   2, 6, 3,  5, 5, 7,  60,  90, '{"+","-","*","/"}'),
  ('normal', 2, 6, 4,  6, 6, 7,  60,  90, '{"+","-","*","/"}'),
  ('hard',   2, 6, 5,  8, 8, 7,  90, 120, '{"+","-","*","/"}'),
  ('expert', 2, 6, 6, 10, 10, 10, 120, 120, '{"+","-","*","/","%","^"}')
on conflict (difficulty) do nothing;

-- 3) tower_equation_games — 세션 스냅샷 + 최종 결과
create table if not exists public.tower_equation_games (
  session_id uuid primary key references public.game_sessions(id) on delete cascade,
  difficulty text not null check (difficulty in ('easy','normal','hard','expert')),
  rules_snapshot jsonb not null,
  player_order jsonb not null,
  final_scores jsonb,
  final_rankings jsonb,
  started_at timestamptz not null default now(),
  ended_at timestamptz
);

-- 4) tower_equation_rounds — 라운드별 문제 + 결과
-- initial_blocks + optimal_moves 가 정답을 함축하므로 authenticated SELECT 차단(= service_role 전용).
create table if not exists public.tower_equation_rounds (
  session_id uuid not null references public.game_sessions(id) on delete cascade,
  round int not null,
  target_number int not null,
  initial_blocks jsonb not null,
  initial_placement jsonb not null,
  optimal_moves int,
  winner_user_id uuid references public.profiles(id),
  moves_used int,
  bid_declared int,
  formula text,
  success boolean,
  resolved_at timestamptz,
  primary key (session_id, round)
);

-- 5) tower_equation_bids — 선언 기록 (리플레이 + 부정행위 검증)
create table if not exists public.tower_equation_bids (
  id bigserial primary key,
  session_id uuid not null references public.game_sessions(id) on delete cascade,
  round int not null,
  user_id uuid not null references public.profiles(id),
  bid int not null,
  seq int not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_tower_bids_session_round
  on public.tower_equation_bids(session_id, round, seq);

-- 6) tower_equation_moves — 도전 중 move 로그
create table if not exists public.tower_equation_moves (
  id bigserial primary key,
  session_id uuid not null references public.game_sessions(id) on delete cascade,
  round int not null,
  user_id uuid not null references public.profiles(id),
  move_seq int not null,
  move_kind text not null check (move_kind in ('move','flip','submit','timeout')),
  payload jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_tower_moves_session_round
  on public.tower_equation_moves(session_id, round, move_seq);

-- RLS
alter table public.tower_equation_rules enable row level security;
alter table public.tower_equation_games enable row level security;
alter table public.tower_equation_rounds enable row level security;
alter table public.tower_equation_bids enable row level security;
alter table public.tower_equation_moves enable row level security;

drop policy if exists "tower_rules select all" on public.tower_equation_rules;
create policy "tower_rules select all" on public.tower_equation_rules
  for select using (auth.role() = 'authenticated');

drop policy if exists "tower_games select all" on public.tower_equation_games;
create policy "tower_games select all" on public.tower_equation_games
  for select using (auth.role() = 'authenticated');

-- tower_equation_rounds: 정답(initial_blocks, optimal_moves)이 담겨 있으므로
-- authenticated SELECT 정책을 걸지 않음 → service_role 만 접근 가능.
-- (픽셀 넘버와 동일 패턴.)

drop policy if exists "tower_bids select all" on public.tower_equation_bids;
create policy "tower_bids select all" on public.tower_equation_bids
  for select using (auth.role() = 'authenticated');

drop policy if exists "tower_moves select all" on public.tower_equation_moves;
create policy "tower_moves select all" on public.tower_equation_moves
  for select using (auth.role() = 'authenticated');

-- 쓰기는 모두 service_role 전용.
