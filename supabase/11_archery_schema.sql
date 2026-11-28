-- ================================================================
-- Phase A1: 수식 양궁(archery_v1) 스키마
-- ================================================================
-- 1:1 / 2:2 실시간 멀티. 수식 검증은 서버 전용(절대 클라 신뢰 X).
-- 패턴: 러시안/흑과 백과 동일한 "rules 테이블 seed + 세션 스냅샷".
-- ================================================================

-- 1) rooms.game_type에 archery_v1 허용
alter table public.rooms
  drop constraint if exists rooms_game_type_check;
alter table public.rooms
  add constraint rooms_game_type_check
  check (game_type in (
    'baffle_v1','wallgo_v1','sniper_v1','russian_v1','cubecount_v1',
    'pixel_v1','blackwhite_v1','archery_v1'
  ));

-- 2) archery_rules — 모드별 기본값 seed
create table if not exists public.archery_rules (
  mode text primary key check (mode in ('1v1','2v2')),
  target_score int not null default 25 check (target_score between 5 and 100),
  total_rounds int not null default 6 check (total_rounds between 1 and 12),
  card_select_seconds int not null default 20 check (card_select_seconds between 5 and 90),
  round_seconds int not null default 180 check (round_seconds between 30 and 600),
  wrong_lock_seconds int not null default 10 check (wrong_lock_seconds between 0 and 60),
  use_all_four boolean not null default false,
  updated_at timestamptz not null default now()
);

insert into public.archery_rules (mode, target_score, total_rounds, card_select_seconds, round_seconds, wrong_lock_seconds, use_all_four)
values
  ('1v1', 25, 6, 20, 180, 10, false),
  ('2v2', 25, 6, 20, 180, 10, false)
on conflict (mode) do nothing;

-- 3) archery_games — 세션 스냅샷 + 최종 결과
create table if not exists public.archery_games (
  session_id uuid primary key references public.game_sessions(id) on delete cascade,
  mode text not null check (mode in ('1v1','2v2')),
  seed bigint not null,
  rules_snapshot jsonb not null,
  targets jsonb not null,                                   -- [{ring,index,value}]
  final_score_a int,
  final_score_b int,
  final_claims jsonb,                                       -- [{round,userId,side,ring,index,value,formula}]
  started_at timestamptz not null default now(),
  ended_at timestamptz
);

-- 4) archery_actions — 액션 로그(리플레이 분석)
create table if not exists public.archery_actions (
  id bigserial primary key,
  session_id uuid not null references public.game_sessions(id) on delete cascade,
  round_index int not null,
  action_seq int not null,
  user_id uuid references public.profiles(id),
  action_kind text not null check (
    action_kind in ('round_started','cards_revealed','pick_cards','submit','round_ended')
  ),
  payload jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_archery_actions_session on public.archery_actions(session_id, round_index, action_seq);

-- ================================================================
-- RLS
-- ================================================================
alter table public.archery_rules   enable row level security;
alter table public.archery_games   enable row level security;
alter table public.archery_actions enable row level security;

drop policy if exists "ar select auth" on public.archery_rules;
create policy "ar select auth" on public.archery_rules
  for select using (auth.role() = 'authenticated');

drop policy if exists "ag select participants" on public.archery_games;
create policy "ag select participants" on public.archery_games
  for select using (
    exists (
      select 1 from public.game_sessions gs
      where gs.id = archery_games.session_id
        and (
          gs.player_order ? auth.uid()::text
          or exists (
            select 1 from public.game_session_results gsr
            where gsr.session_id = gs.id and gsr.user_id = auth.uid()
          )
        )
    )
  );

drop policy if exists "aa select participants" on public.archery_actions;
create policy "aa select participants" on public.archery_actions
  for select using (
    exists (
      select 1 from public.game_sessions gs
      where gs.id = archery_actions.session_id
        and (
          gs.player_order ? auth.uid()::text
          or exists (
            select 1 from public.game_session_results gsr
            where gsr.session_id = gs.id and gsr.user_id = auth.uid()
          )
        )
    )
  );

-- quick_match_queue 는 흑과 백에서 이미 생성됨. game_type에 archery_v1만 추가하면 됨(스키마 변경 없음).
-- rooms.rematch_from 도 이미 흑과 백에서 추가됨 → archery에서도 재사용.
