-- ================================================================
-- Phase R1: 러시안 룰렛(russian_v1) 스키마
-- ================================================================
-- 인원수별 기본 설정은 russian_rules에 저장(관리자가 수정 가능).
-- 세션 생성 시점에 russian_games.rules_snapshot으로 jsonb 복사 → 진행 중인
-- 게임은 관리자 설정 변경에 영향 받지 않는다.
-- ================================================================

-- 1) rooms.game_type에 russian_v1 허용
alter table public.rooms
  drop constraint if exists rooms_game_type_check;
alter table public.rooms
  add constraint rooms_game_type_check
  check (game_type in ('baffle_v1','wallgo_v1','sniper_v1','russian_v1'));

-- 2) russian_rules — 인원수별 기본 설정(관리자 수정 가능)
create table if not exists public.russian_rules (
  player_count int primary key check (player_count between 2 and 6),
  cylinder_slots int not null check (cylinder_slots between 3 and 10),
  bullet_count int not null check (bullet_count between 1 and 5),
  starting_credits int not null check (starting_credits > 0),
  elimination_target int not null check (elimination_target >= 1),
  investigation_cost int not null default 2 check (investigation_cost > 0),
  rotation_cost int not null default 3 check (rotation_cost > 0),
  bullet_exchange_cost int not null default 5 check (bullet_exchange_cost > 0),
  action_timeout int not null default 60 check (action_timeout between 10 and 300),
  trigger_timeout int not null default 20 check (trigger_timeout between 5 and 120),
  updated_at timestamptz not null default now()
);

-- seed: 4~6인 기본 설정 (2~3인은 범위 외지만 구조는 둠)
insert into public.russian_rules (
  player_count, cylinder_slots, bullet_count, starting_credits,
  elimination_target, investigation_cost, rotation_cost, bullet_exchange_cost,
  action_timeout, trigger_timeout
) values
  (4, 6, 2, 16, 2, 2, 3, 5, 60, 20),
  (5, 6, 2, 16, 2, 2, 3, 5, 60, 20),
  (6, 6, 2, 16, 2, 2, 3, 5, 60, 20)
on conflict (player_count) do nothing;

-- 3) russian_games — 세션별 설정 스냅샷 + 최종 요약
create table if not exists public.russian_games (
  session_id uuid primary key references public.game_sessions(id) on delete cascade,
  player_count int not null,
  rules_snapshot jsonb not null,                            -- russian_rules의 해당 row 복사
  final_rankings jsonb,                                     -- [{user_id, rank, credits, eliminated_at, ...}]
  started_at timestamptz not null default now(),
  ended_at timestamptz
);

-- 4) russian_hands — 라운드별 실린더 상태 공개 정보
-- 실린더 각 칸의 "총알 여부"는 비공개이므로 저장 X. 포인터와 공개 이벤트만.
create table if not exists public.russian_hands (
  session_id uuid not null references public.game_sessions(id) on delete cascade,
  round_index int not null,
  shooter_user_id uuid references public.profiles(id),
  target_user_id uuid references public.profiles(id),
  slot int,
  hit boolean,
  pointer_before int,
  pointer_after int,
  created_at timestamptz not null default now(),
  primary key (session_id, round_index)
);

-- 5) russian_actions — 액션 로그(리플레이)
create table if not exists public.russian_actions (
  id bigserial primary key,
  session_id uuid not null references public.game_sessions(id) on delete cascade,
  round_index int not null,
  action_seq int not null,
  user_id uuid not null references public.profiles(id),
  action_kind text not null check (
    action_kind in ('investigate','rotate','exchange','end_action','trigger','auto_trigger','eliminated')
  ),
  payload jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_russian_actions_session on public.russian_actions(session_id, round_index, action_seq);

-- 6) russian_private_info — 조사 결과(본인만 조회). 서버가 service_role로 쓴다.
create table if not exists public.russian_private_info (
  id bigserial primary key,
  session_id uuid not null references public.game_sessions(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  round_index int not null,
  slot int not null,
  hit boolean not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_russian_private_info_user
  on public.russian_private_info(session_id, user_id, round_index);

-- ================================================================
-- RLS
-- ================================================================
alter table public.russian_rules         enable row level security;
alter table public.russian_games         enable row level security;
alter table public.russian_hands         enable row level security;
alter table public.russian_actions       enable row level security;
alter table public.russian_private_info  enable row level security;

-- russian_rules: 모든 로그인 사용자가 SELECT 가능(방 생성 UI에서 참고용).
drop policy if exists "rr select auth" on public.russian_rules;
create policy "rr select auth" on public.russian_rules
  for select using (auth.role() = 'authenticated');

-- russian_games: 참가자 또는 결과 소유자만 SELECT.
drop policy if exists "rg select participants" on public.russian_games;
create policy "rg select participants" on public.russian_games
  for select using (
    exists (
      select 1 from public.game_sessions gs
      where gs.id = russian_games.session_id
        and (
          gs.player_order ? auth.uid()::text
          or exists (
            select 1 from public.game_session_results gsr
            where gsr.session_id = gs.id and gsr.user_id = auth.uid()
          )
        )
    )
  );

-- russian_hands: 참가자만 SELECT.
drop policy if exists "rh select participants" on public.russian_hands;
create policy "rh select participants" on public.russian_hands
  for select using (
    exists (
      select 1 from public.game_sessions gs
      where gs.id = russian_hands.session_id
        and (
          gs.player_order ? auth.uid()::text
          or exists (
            select 1 from public.game_session_results gsr
            where gsr.session_id = gs.id and gsr.user_id = auth.uid()
          )
        )
    )
  );

-- russian_actions: 참가자만 SELECT.
drop policy if exists "ra select participants" on public.russian_actions;
create policy "ra select participants" on public.russian_actions
  for select using (
    exists (
      select 1 from public.game_sessions gs
      where gs.id = russian_actions.session_id
        and (
          gs.player_order ? auth.uid()::text
          or exists (
            select 1 from public.game_session_results gsr
            where gsr.session_id = gs.id and gsr.user_id = auth.uid()
          )
        )
    )
  );

-- russian_private_info: 본인 row만 SELECT.
drop policy if exists "rpi select self" on public.russian_private_info;
create policy "rpi select self" on public.russian_private_info
  for select using (auth.uid() = user_id);

-- ================================================================
-- 끝
-- ================================================================
