-- ================================================================
-- Brain Arena — Supabase 초기 스키마 (MVP, Phase 1)
-- ================================================================
-- 사용 방법:
--   1. Supabase 대시보드 → SQL Editor 접속
--   2. 이 파일 전체를 복사해서 붙여넣기
--   3. Run 버튼 클릭
--
-- 안전성:
--   - 모든 테이블은 CREATE TABLE IF NOT EXISTS
--   - 기존 데이터가 있으면 덮어쓰지 않음
--   - 트리거/정책은 CREATE OR REPLACE 또는 DROP IF EXISTS 후 재생성
-- ================================================================

-- 참고: pgcrypto는 Supabase가 기본 활성화해둠 (gen_random_uuid, gen_random_bytes 사용 가능)

-- ================================================================
-- 1. profiles — auth.users의 1:1 공개 프로필
-- ================================================================
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text unique not null,
  avatar_url text,
  level int not null default 1,
  exp int not null default 0,
  total_points int not null default 0,
  wins int not null default 0,
  losses int not null default 0,
  games_played int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_profiles_total_points on public.profiles(total_points desc);
create index if not exists idx_profiles_username on public.profiles(username);

-- auth.users 생성 시 profiles 자동 생성
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (id, username)
  values (
    new.id,
    coalesce(
      new.raw_user_meta_data ->> 'username',
      'player_' || substr(new.id::text, 1, 8)
    )
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- updated_at 자동 갱신
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists profiles_touch_updated_at on public.profiles;
create trigger profiles_touch_updated_at
  before update on public.profiles
  for each row execute function public.touch_updated_at();

-- ================================================================
-- 2. rooms — 게임방 (대기실 + 종료 후 이력)
-- ================================================================
create table if not exists public.rooms (
  id uuid primary key default gen_random_uuid(),
  code text unique not null default upper(substr(encode(gen_random_bytes(5), 'hex'), 1, 6)),
  host_id uuid not null references public.profiles(id) on delete cascade,
  name text not null,
  is_private boolean not null default false,
  password_hash text,
  max_players int not null default 6 check (max_players between 2 and 8),
  status text not null default 'waiting' check (status in ('waiting','in_game','finished','abandoned')),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);

create index if not exists idx_rooms_status_created on public.rooms(status, created_at desc);
create index if not exists idx_rooms_code on public.rooms(code);

-- ================================================================
-- 3. room_players — 방 참가자 (대기실)
-- ================================================================
create table if not exists public.room_players (
  room_id uuid not null references public.rooms(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  seat_index int not null,
  is_ready boolean not null default false,
  joined_at timestamptz not null default now(),
  primary key (room_id, user_id),
  unique (room_id, seat_index)
);

create index if not exists idx_room_players_user on public.room_players(user_id);

-- ================================================================
-- 4. games — 게임 세션 (1게임 = 1 row)
-- ================================================================
create table if not exists public.games (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  tournament_id uuid,                                    -- Phase 9에서 외래키 추가
  stage_index int,                                        -- Phase 9에서만 사용
  mode text not null default 'classic' check (mode in ('classic','tournament_stage')),
  board_layout jsonb not null,                            -- 보드 24칸 배치
  player_order jsonb not null,                            -- user_id 배열
  winner_id uuid references public.profiles(id),
  started_at timestamptz not null default now(),
  ended_at timestamptz
);

create index if not exists idx_games_room on public.games(room_id);
create index if not exists idx_games_ended on public.games(ended_at desc);

-- ================================================================
-- 5. game_results — 게임 결과 (플레이어별)
-- ================================================================
create table if not exists public.game_results (
  game_id uuid not null references public.games(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  rank int not null,
  final_score int not null default 0,
  minigames_correct int not null default 0,
  minigames_total int not null default 0,
  exp_gained int not null default 0,
  primary key (game_id, user_id)
);

create index if not exists idx_game_results_user on public.game_results(user_id);

-- ================================================================
-- 6. minigame_logs — 미니게임 문제/결과 로그 (재생 + 치팅 분석)
-- ================================================================
create table if not exists public.minigame_logs (
  id uuid primary key default gen_random_uuid(),
  game_id uuid not null references public.games(id) on delete cascade,
  round int not null,
  turn_player_id uuid references public.profiles(id),
  minigame_type text not null check (minigame_type in ('deduction','memory','math','pattern','logic')),
  problem jsonb not null,
  correct_answer jsonb not null,
  participants jsonb not null,                            -- [{user_id, answer, elapsed_ms, score}]
  created_at timestamptz not null default now()
);

create index if not exists idx_minigame_logs_game on public.minigame_logs(game_id, round);

-- ================================================================
-- 7. items — 아이템 마스터
-- ================================================================
create table if not exists public.items (
  id serial primary key,
  code text unique not null,
  name text not null,
  description text not null,
  rarity text not null default 'common' check (rarity in ('common','rare','epic'))
);

-- 기본 아이템 시드 (멱등)
insert into public.items (code, name, description, rarity) values
  ('reverse_dice', '역회전 주사위', '다음 턴에 반시계 방향으로 이동', 'common'),
  ('loaded_dice',  '조작 주사위',   '다음 주사위 결과를 1~6 중 선택', 'rare'),
  ('score_shield', '점수 보호막',   '다음 패널티 1회 무효화', 'common'),
  ('swap',         '자리 바꾸기',   '다른 플레이어 1명과 위치 교환', 'epic'),
  ('peek',         '힌트 보기',     '다음 미니게임에서 힌트 1개 추가', 'rare')
on conflict (code) do nothing;

-- ================================================================
-- 8. user_items — 유저 보유 아이템 (게임 밖 보관용)
-- ================================================================
create table if not exists public.user_items (
  user_id uuid not null references public.profiles(id) on delete cascade,
  item_id int not null references public.items(id) on delete cascade,
  quantity int not null default 0 check (quantity >= 0),
  primary key (user_id, item_id)
);

-- ================================================================
-- RLS (Row Level Security)
-- ================================================================

alter table public.profiles       enable row level security;
alter table public.rooms          enable row level security;
alter table public.room_players   enable row level security;
alter table public.games          enable row level security;
alter table public.game_results   enable row level security;
alter table public.minigame_logs  enable row level security;
alter table public.items          enable row level security;
alter table public.user_items     enable row level security;

-- profiles: 모두 조회 가능(랭킹용), 본인만 수정
drop policy if exists "profiles select all" on public.profiles;
create policy "profiles select all" on public.profiles
  for select using (true);

drop policy if exists "profiles update self" on public.profiles;
create policy "profiles update self" on public.profiles
  for update using (auth.uid() = id);

-- rooms: 로그인한 모두 조회, host만 수정/삭제, 자기자신이 host일때만 생성
drop policy if exists "rooms select auth" on public.rooms;
create policy "rooms select auth" on public.rooms
  for select using (auth.role() = 'authenticated');

drop policy if exists "rooms insert self host" on public.rooms;
create policy "rooms insert self host" on public.rooms
  for insert with check (auth.uid() = host_id);

drop policy if exists "rooms update host" on public.rooms;
create policy "rooms update host" on public.rooms
  for update using (auth.uid() = host_id);

drop policy if exists "rooms delete host" on public.rooms;
create policy "rooms delete host" on public.rooms
  for delete using (auth.uid() = host_id);

-- room_players: 로그인한 모두 조회, 자기 row만 수정/삭제, 본인만 삽입
drop policy if exists "room_players select auth" on public.room_players;
create policy "room_players select auth" on public.room_players
  for select using (auth.role() = 'authenticated');

drop policy if exists "room_players insert self" on public.room_players;
create policy "room_players insert self" on public.room_players
  for insert with check (auth.uid() = user_id);

drop policy if exists "room_players update self" on public.room_players;
create policy "room_players update self" on public.room_players
  for update using (auth.uid() = user_id);

drop policy if exists "room_players delete self or host" on public.room_players;
create policy "room_players delete self or host" on public.room_players
  for delete using (
    auth.uid() = user_id
    or exists (
      select 1 from public.rooms r
      where r.id = room_players.room_id and r.host_id = auth.uid()
    )
  );

-- games: 자기 관련 row만 SELECT, 쓰기는 service_role 전용 (게임 서버)
-- 참가자는 player_order 에 자기 uid 포함 시 조회 가능 (게임 중),
-- 종료 후엔 game_results 조회로도 접근 가능.
drop policy if exists "games select mine" on public.games;
create policy "games select mine" on public.games
  for select using (
    games.player_order ? auth.uid()::text
    or exists (
      select 1 from public.game_results gr
      where gr.game_id = games.id and gr.user_id = auth.uid()
    )
  );

-- game_results: 자기 결과만 SELECT, 쓰기는 service_role 전용
drop policy if exists "game_results select mine" on public.game_results;
create policy "game_results select mine" on public.game_results
  for select using (auth.uid() = user_id);

-- minigame_logs: 자기 게임 로그만 SELECT (games 정책과 동일 조건).
drop policy if exists "minigame_logs select mine" on public.minigame_logs;
create policy "minigame_logs select mine" on public.minigame_logs
  for select using (
    exists (
      select 1 from public.games g
      where g.id = minigame_logs.game_id
        and (
          g.player_order ? auth.uid()::text
          or exists (
            select 1 from public.game_results gr
            where gr.game_id = g.id and gr.user_id = auth.uid()
          )
        )
    )
  );

-- items: 모두 조회 가능 (마스터 데이터)
drop policy if exists "items select all" on public.items;
create policy "items select all" on public.items
  for select using (true);

-- user_items: 자기 것만 조회, 쓰기는 service_role 전용
drop policy if exists "user_items select self" on public.user_items;
create policy "user_items select self" on public.user_items
  for select using (auth.uid() = user_id);

-- ================================================================
-- 랭킹용 뷰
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
