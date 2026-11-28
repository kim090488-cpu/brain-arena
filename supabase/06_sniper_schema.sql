-- ================================================================
-- Phase S1: 스나이퍼 홀덤(sniper_v1) 스키마
-- ================================================================
-- 플랫폼 공통 game_sessions / game_session_results를 재사용하고 스나이퍼 전용
-- 데이터만 별도 테이블로 분리.
--
-- 실행 방법:
--   Supabase 대시보드 → SQL Editor에 이 파일 전체 붙여넣고 Run.
--
-- 멱등성:
--   - rooms.game_type CHECK 재정의 (sniper_v1 포함).
--   - 테이블은 IF NOT EXISTS. 정책은 DROP IF EXISTS 후 재생성.
-- ================================================================

-- 1) rooms.game_type에 sniper_v1 허용
alter table public.rooms
  drop constraint if exists rooms_game_type_check;
alter table public.rooms
  add constraint rooms_game_type_check
  check (game_type in ('baffle_v1','wallgo_v1','sniper_v1'));

-- 2) sniper_games — 세션별 설정 + 최종 요약
create table if not exists public.sniper_games (
  session_id uuid primary key references public.game_sessions(id) on delete cascade,
  max_players int not null check (max_players between 2 and 6),
  total_hands int not null default 10 check (total_hands between 3 and 30),
  starting_chips int not null default 1000 check (starting_chips > 0),
  min_raise int not null default 50 check (min_raise > 0),
  snipe_seconds int not null default 30 check (snipe_seconds between 10 and 120),
  bet_seconds int not null default 30 check (bet_seconds between 10 and 120),
  variant jsonb,
  final_chips jsonb,                                        -- {user_id: {chips, snipe_hits, snipe_misses}}
  final_rankings jsonb                                       -- [{user_id, rank, chips, ...}]
);
create index if not exists idx_sniper_games_session on public.sniper_games(session_id);

-- 3) sniper_hands — 핸드별 공용 카드 / 팟 / 결과
create table if not exists public.sniper_hands (
  session_id uuid not null references public.game_sessions(id) on delete cascade,
  hand_index int not null,                                   -- 0..total_hands-1
  community_cards jsonb,                                     -- [number, number, number, number]
  pot int not null default 0,
  winner_user_ids jsonb,                                     -- 공동 승자 가능 → 배열
  snipe_submissions jsonb,                                   -- {sniper_user_id: {target, predicted_rank}} 공개 후 저장
  hand_ranks jsonb,                                          -- {user_id: {rank_label, tiebreakers:[...]}}
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  primary key (session_id, hand_index)
);
create index if not exists idx_sniper_hands_session on public.sniper_hands(session_id);

-- 4) sniper_hand_actions — 베팅/저격 로그 (리플레이/치팅분석)
create table if not exists public.sniper_hand_actions (
  id bigserial primary key,
  session_id uuid not null references public.game_sessions(id) on delete cascade,
  hand_index int not null,
  action_seq int not null default 0,
  user_id uuid not null references public.profiles(id),
  phase text not null check (
    phase in ('deal','bet1','bet2','sniping','showdown')
  ),
  action_kind text not null check (
    action_kind in ('check','call','raise','fold','allin','snipe_submit','snipe_skip','reveal')
  ),
  payload jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_sniper_hand_actions_session_hand
  on public.sniper_hand_actions(session_id, hand_index, action_seq);

-- 5) sniper_private_cards — 개인 카드 (RLS: 본인만)
-- 플레이어는 자기 카드만 SELECT. 서버는 service_role로 모든 row 읽기/쓰기.
create table if not exists public.sniper_private_cards (
  session_id uuid not null references public.game_sessions(id) on delete cascade,
  hand_index int not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  cards jsonb not null,                                      -- [num, num]
  primary key (session_id, hand_index, user_id)
);

-- ================================================================
-- RLS
-- ================================================================
alter table public.sniper_games           enable row level security;
alter table public.sniper_hands           enable row level security;
alter table public.sniper_hand_actions    enable row level security;
alter table public.sniper_private_cards   enable row level security;

-- sniper_games: 참가자 또는 결과 소유자만 SELECT.
drop policy if exists "sg select participants" on public.sniper_games;
create policy "sg select participants" on public.sniper_games
  for select using (
    exists (
      select 1 from public.game_sessions gs
      where gs.id = sniper_games.session_id
        and (
          gs.player_order ? auth.uid()::text
          or exists (
            select 1 from public.game_session_results gsr
            where gsr.session_id = gs.id and gsr.user_id = auth.uid()
          )
        )
    )
  );

-- sniper_hands: 참가자만 SELECT. 핸드 종료 전(ended_at is null)에도 공용카드·팟은 공개 가능.
drop policy if exists "sh select participants" on public.sniper_hands;
create policy "sh select participants" on public.sniper_hands
  for select using (
    exists (
      select 1 from public.game_sessions gs
      where gs.id = sniper_hands.session_id
        and (
          gs.player_order ? auth.uid()::text
          or exists (
            select 1 from public.game_session_results gsr
            where gsr.session_id = gs.id and gsr.user_id = auth.uid()
          )
        )
    )
  );

-- sniper_hand_actions: 세션 참가자 SELECT.
drop policy if exists "sha select participants" on public.sniper_hand_actions;
create policy "sha select participants" on public.sniper_hand_actions
  for select using (
    exists (
      select 1 from public.game_sessions gs
      where gs.id = sniper_hand_actions.session_id
        and (
          gs.player_order ? auth.uid()::text
          or exists (
            select 1 from public.game_session_results gsr
            where gsr.session_id = gs.id and gsr.user_id = auth.uid()
          )
        )
    )
  );

-- sniper_private_cards: 본인 row만 SELECT. 쓰기는 service_role.
drop policy if exists "spc select self" on public.sniper_private_cards;
create policy "spc select self" on public.sniper_private_cards
  for select using (auth.uid() = user_id);

-- ================================================================
-- 끝
-- ================================================================
