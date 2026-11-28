-- Phase O1: 포인트 오목(point_omok_v1) 스키마
-- 데블스플랜 S3 베이스. Mode A(1:1 원작) / Mode B(4~6인 개인전) / Mode C(대회=기존 tournament 재사용).
-- 커스텀 대회에서 3인도 허용되지만 기본 /rooms/new UI는 숨김(서버 Room은 2~6 모두 지원).
-- 패턴: 러시안/수식양궁 동일 "rules 테이블 seed + 세션 rules_snapshot".
-- 비공개 배팅 금액은 서버 메모리 + point_omok_rounds.bids(세션 종료 후 jsonb 저장)만. Colyseus state에는 절대 노출 X.

-- 1) rooms.game_type 체크에 point_omok_v1 허용
alter table public.rooms
  drop constraint if exists rooms_game_type_check;
alter table public.rooms
  add constraint rooms_game_type_check
  check (game_type in (
    'baffle_v1','wallgo_v1','sniper_v1','russian_v1','cubecount_v1',
    'pixel_v1','blackwhite_v1','archery_v1','point_omok_v1'
  ));

-- 2) point_omok_rules — 모드별 기본값 seed
create table if not exists public.point_omok_rules (
  mode text primary key check (mode in ('1v1','multi')),
  board_size int not null default 15 check (board_size between 9 and 19),
  base_points_per_round int not null default 10 check (base_points_per_round between 1 and 1000),
  carry_over_ratio_num int not null default 1 check (carry_over_ratio_num between 0 and 10),
  carry_over_ratio_den int not null default 2 check (carry_over_ratio_den between 1 and 10),
  positions_per_round int not null default 3 check (positions_per_round between 1 and 9),
  choose_seconds int not null default 90 check (choose_seconds between 10 and 600),
  bid_seconds int not null default 90 check (bid_seconds between 10 and 600),
  min_bid_per_position int not null default 1 check (min_bid_per_position between 0 and 1000),
  exact_five boolean not null default true,
  tie_rule text not null default 'rotating'
    check (tie_rule in ('rotating','chooser','not_chooser','none','rebid')),
  max_rounds int not null default 60 check (max_rounds between 5 and 200),
  updated_at timestamptz not null default now()
);

insert into public.point_omok_rules (mode) values ('1v1'), ('multi')
on conflict (mode) do nothing;

-- 3) point_omok_games — 세션 스냅샷 + 최종 결과
create table if not exists public.point_omok_games (
  session_id uuid primary key references public.game_sessions(id) on delete cascade,
  mode text not null check (mode in ('1v1','multi')),
  rules_snapshot jsonb not null,
  color_by_user jsonb not null,
  priority_order jsonb not null,
  final_board jsonb,
  final_rankings jsonb,
  started_at timestamptz not null default now(),
  ended_at timestamptz
);

-- 4) point_omok_rounds — 라운드별 공개 기록(세션 종료 후에만 bids 공개)
create table if not exists public.point_omok_rounds (
  session_id uuid not null references public.game_sessions(id) on delete cascade,
  round int not null,
  chooser_user_id uuid not null references public.profiles(id),
  positions jsonb not null,
  bids jsonb not null,
  stone_placements jsonb not null,
  points_before jsonb not null,
  points_granted jsonb not null,
  points_spent jsonb not null,
  points_carryover jsonb not null,
  primary key (session_id, round)
);
create index if not exists idx_omok_rounds_session on public.point_omok_rounds(session_id);

-- RLS
alter table public.point_omok_games enable row level security;
alter table public.point_omok_rounds enable row level security;
alter table public.point_omok_rules enable row level security;

drop policy if exists "omok_games select all" on public.point_omok_games;
create policy "omok_games select all" on public.point_omok_games
  for select using (auth.role() = 'authenticated');

drop policy if exists "omok_rounds select all" on public.point_omok_rounds;
create policy "omok_rounds select all" on public.point_omok_rounds
  for select using (auth.role() = 'authenticated');

drop policy if exists "omok_rules select all" on public.point_omok_rules;
create policy "omok_rules select all" on public.point_omok_rules
  for select using (auth.role() = 'authenticated');

-- 쓰기는 전부 service_role 전용(서버 Colyseus Room).
