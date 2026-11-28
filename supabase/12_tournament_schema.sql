-- ================================================================
-- Phase T1: 대회(tournament) 시스템 스키마
-- ================================================================
-- 데블스플랜식 "전원 동시 + 꼴찌 탈락" MVP.
-- 기존 게임 코드는 건들지 않고, game_sessions에 tournament_round_id만 추가.
-- 집계는 서버액션(resolveRound)에서 수동 트리거 (MVP). Phase T2에서 자동화.
-- ================================================================

-- 1) tournaments — 대회 메타
create table if not exists public.tournaments (
  id uuid primary key default gen_random_uuid(),
  host_id uuid not null references public.profiles(id),
  name text not null check (length(name) between 1 and 60),
  status text not null default 'recruiting'
    check (status in ('recruiting','running','ended','abandoned')),
  max_participants int not null check (max_participants between 2 and 32),
  round_game_types text[] not null,                         -- ['blackwhite_v1','wallgo_v1',...] main 라운드 순서
  elimination_per_round int not null default 1 check (elimination_per_round between 1 and 5),
  current_round int not null default 0,                     -- 0=아직 시작 안 함, 1부터 진행. main+deathmatch 포함.
  use_deathmatch boolean not null default false,            -- Phase T2: 데스매치 포맷 토글
  deathmatch_game_type text,                                -- 데스매치 전용 1:1 게임 (use_deathmatch=true일 때만)
  winner_id uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  ended_at timestamptz,
  check (array_length(round_game_types, 1) between 1 and 20),
  check (
    use_deathmatch = false
    or deathmatch_game_type in ('blackwhite_v1','archery_v1')
  )
);
create index if not exists idx_tournaments_status_created
  on public.tournaments(status, created_at desc);

-- 2) tournament_participants
create table if not exists public.tournament_participants (
  tournament_id uuid not null references public.tournaments(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'active' check (status in ('active','eliminated')),
  eliminated_round int,
  cumulative_points int not null default 0,
  joined_at timestamptz not null default now(),
  primary key (tournament_id, user_id)
);

-- 3) tournament_rounds
create table if not exists public.tournament_rounds (
  id uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references public.tournaments(id) on delete cascade,
  round_index int not null,                                 -- 1-based, main+deathmatch 포함 연속 증가
  game_type text not null,
  phase text not null default 'main' check (phase in ('main','deathmatch')),
  -- 'main' = 전원 동시 참여 라운드 (기존). 'deathmatch' = 직전 main 하위권 1:1 생존 결투.
  status text not null default 'in_progress'
    check (status in ('in_progress','resolving','resolved')),
  -- 'resolving' = 자동 집계 훅이 라운드 집계 중(T2). UPDATE ... WHERE status='in_progress' 로 1회성 획득.
  bye_user_ids uuid[] not null default '{}',                -- 부전승 받은 유저 ID (1:1 전용 게임 + 홀수 때만 > 0)
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (tournament_id, round_index)
);

-- 4) tournament_round_sessions — 그룹별 game_sessions 매핑
create table if not exists public.tournament_round_sessions (
  round_id uuid not null references public.tournament_rounds(id) on delete cascade,
  game_session_id uuid not null references public.game_sessions(id) on delete cascade,
  group_index int not null,                                 -- 0,1,2,...
  primary key (round_id, game_session_id)
);
create index if not exists idx_trs_round on public.tournament_round_sessions(round_id);

-- 5) tournament_round_results — 라운드 집계 결과
create table if not exists public.tournament_round_results (
  round_id uuid not null references public.tournament_rounds(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  group_index int not null,
  rank_in_group int not null,                               -- 1 = 그룹 1등, N = 꼴찌
  points int not null default 0,
  is_eliminated boolean not null default false,
  primary key (round_id, user_id)
);

-- 6) game_sessions.tournament_round_id — 어느 라운드의 세션인지. 일반 방은 NULL.
alter table public.game_sessions
  add column if not exists tournament_round_id uuid
    references public.tournament_rounds(id) on delete set null;
create index if not exists idx_game_sessions_tournament_round
  on public.game_sessions(tournament_round_id) where tournament_round_id is not null;

-- ================================================================
-- RLS
-- ================================================================
alter table public.tournaments               enable row level security;
alter table public.tournament_participants   enable row level security;
alter table public.tournament_rounds         enable row level security;
alter table public.tournament_round_sessions enable row level security;
alter table public.tournament_round_results  enable row level security;

-- tournaments: 전부 SELECT 가능(로비 공개), 생성은 로그인 유저.
drop policy if exists "t select all" on public.tournaments;
create policy "t select all" on public.tournaments
  for select using (auth.role() = 'authenticated');
drop policy if exists "t insert self" on public.tournaments;
create policy "t insert self" on public.tournaments
  for insert with check (auth.uid() = host_id);
-- 상태 변경(start/end)은 service_role로 처리.

-- tournament_participants: 참가자 또는 대회 SELECT 공개.
drop policy if exists "tp select all" on public.tournament_participants;
create policy "tp select all" on public.tournament_participants
  for select using (auth.role() = 'authenticated');

-- tournament_rounds: SELECT 공개.
drop policy if exists "tr select all" on public.tournament_rounds;
create policy "tr select all" on public.tournament_rounds
  for select using (auth.role() = 'authenticated');

-- tournament_round_sessions: SELECT 공개.
drop policy if exists "trs select all" on public.tournament_round_sessions;
create policy "trs select all" on public.tournament_round_sessions
  for select using (auth.role() = 'authenticated');

-- tournament_round_results: SELECT 공개.
drop policy if exists "trr select all" on public.tournament_round_results;
create policy "trr select all" on public.tournament_round_results
  for select using (auth.role() = 'authenticated');

-- ================================================================
-- Realtime publication (대회 페이지에서 참가자/라운드 실시간 반영)
-- ================================================================
-- 이미 추가돼 있어도 에러 안 나도록 DO 블록으로.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'tournaments'
  ) then
    execute 'alter publication supabase_realtime add table public.tournaments';
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'tournament_participants'
  ) then
    execute 'alter publication supabase_realtime add table public.tournament_participants';
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'tournament_rounds'
  ) then
    execute 'alter publication supabase_realtime add table public.tournament_rounds';
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'tournament_round_sessions'
  ) then
    execute 'alter publication supabase_realtime add table public.tournament_round_sessions';
  end if;
end$$;

-- ================================================================
-- Phase T2 마이그레이션: 기존 DB에 status 체크 완화 + bye_user_ids
-- ================================================================
-- 이미 적용된 DB에서도 'resolving' 을 허용하도록 체크 제약 교체.
do $$
begin
  if exists (
    select 1 from information_schema.check_constraints
    where constraint_schema = 'public'
      and constraint_name = 'tournament_rounds_status_check'
  ) then
    alter table public.tournament_rounds drop constraint tournament_rounds_status_check;
  end if;
  alter table public.tournament_rounds
    add constraint tournament_rounds_status_check
    check (status in ('in_progress','resolving','resolved'));
end$$;

-- 홀수 생존자 + 1:1 전용 게임 부전승 (Phase T2 추가)
alter table public.tournament_rounds
  add column if not exists bye_user_ids uuid[] not null default '{}';

-- 데스매치 포맷 (Phase T2 추가)
alter table public.tournaments
  add column if not exists use_deathmatch boolean not null default false;
alter table public.tournaments
  add column if not exists deathmatch_game_type text;
alter table public.tournament_rounds
  add column if not exists phase text not null default 'main';
do $$
begin
  if exists (
    select 1 from information_schema.check_constraints
    where constraint_schema = 'public'
      and constraint_name = 'tournament_rounds_phase_check'
  ) then
    alter table public.tournament_rounds drop constraint tournament_rounds_phase_check;
  end if;
  alter table public.tournament_rounds
    add constraint tournament_rounds_phase_check
    check (phase in ('main','deathmatch'));
end$$;

-- ================================================================
-- 끝
-- ================================================================
