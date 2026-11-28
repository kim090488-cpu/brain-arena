-- ================================================================
-- Phase P1: 픽셀 넘버(pixel_v1) 스키마
-- ================================================================
-- 대학전쟁 시즌1 "픽셀 넘버" 데스매치를 4~6인 개인전 온라인 멀티로 재구성.
-- 러시안 룰렛과 동일한 "rules 테이블 seed + 세션 스냅샷" 패턴을 사용한다.
--
-- 핵심: pixel_games.puzzle jsonb는 정답 조합을 포함하므로 service_role 전용.
--       참가자도 SELECT 금지(정답 노출 방지).
-- ================================================================

-- 1) rooms.game_type에 pixel_v1 허용
alter table public.rooms
  drop constraint if exists rooms_game_type_check;
alter table public.rooms
  add constraint rooms_game_type_check
  check (game_type in (
    'baffle_v1','wallgo_v1','sniper_v1','russian_v1','cubecount_v1','pixel_v1'
  ));

-- 2) pixel_rules — 인원수별 기본 설정(관리자 Supabase에서 수정)
create table if not exists public.pixel_rules (
  player_count int primary key check (player_count between 2 and 8),
  card_count int not null default 15 check (card_count between 6 and 32),
  total_rounds int not null default 5 check (total_rounds between 1 and 10),
  public_targets_per_round int not null default 3 check (public_targets_per_round between 1 and 5),
  hidden_targets_on_final_round int not null default 1 check (hidden_targets_on_final_round between 0 and 3),
  answer_seconds int not null default 10 check (answer_seconds between 3 and 60),
  correct_points int not null default 1 check (correct_points > 0),
  hidden_points int not null default 3 check (hidden_points > 0),
  difficulty int not null default 1 check (difficulty between 1 and 5),
  hidden_reveal text not null default 'after_public_resolved'
    check (hidden_reveal in ('always_open','after_public_resolved','always_hidden_until_buzz')),
  tiebreak text not null default 'shared'
    check (tiebreak in ('shared','none')),
  updated_at timestamptz not null default now()
);

-- seed: 4~6인 기본값(공식 룰 그대로). 2~3인은 범위 외지만 구조는 둠.
insert into public.pixel_rules (
  player_count, card_count, total_rounds, public_targets_per_round,
  hidden_targets_on_final_round, answer_seconds, correct_points, hidden_points,
  difficulty, hidden_reveal, tiebreak
) values
  (4, 15, 5, 3, 1, 10, 1, 3, 1, 'after_public_resolved', 'shared'),
  (5, 15, 5, 3, 1, 10, 1, 3, 1, 'after_public_resolved', 'shared'),
  (6, 15, 5, 3, 1, 10, 1, 3, 1, 'after_public_resolved', 'shared')
on conflict (player_count) do nothing;

-- 3) pixel_games — 세션별 스냅샷 + 민감 퍼즐 데이터 + 최종 결과
create table if not exists public.pixel_games (
  session_id uuid primary key references public.game_sessions(id) on delete cascade,
  player_count int not null,
  seed bigint not null,
  rules_snapshot jsonb not null,
  -- puzzle: { cards:[{id,mask}], rounds:[{round,targets:[{digit,mask,hidden}]}],
  --          solutions:[[[cardId...], ...], ...] }
  -- 정답 조합을 포함한다. service_role만 접근 허용.
  puzzle jsonb not null,
  final_scores jsonb,
  started_at timestamptz not null default now(),
  ended_at timestamptz
);

-- 4) pixel_rounds — 라운드별 최종 결과(각 target별 승자/숫자)
create table if not exists public.pixel_rounds (
  session_id uuid not null references public.game_sessions(id) on delete cascade,
  round_index int not null,
  targets jsonb not null,
  created_at timestamptz not null default now(),
  primary key (session_id, round_index)
);

-- 5) pixel_actions — 액션 로그(리플레이/치팅분석)
create table if not exists public.pixel_actions (
  id bigserial primary key,
  session_id uuid not null references public.game_sessions(id) on delete cascade,
  round_index int not null,
  action_seq int not null,
  user_id uuid references public.profiles(id),
  action_kind text not null check (
    action_kind in ('round_started','round_ended','buzz','submit','wrong','timeout','hidden_revealed')
  ),
  payload jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_pixel_actions_session on public.pixel_actions(session_id, round_index, action_seq);

-- ================================================================
-- RLS
-- ================================================================
alter table public.pixel_rules    enable row level security;
alter table public.pixel_games    enable row level security;
alter table public.pixel_rounds   enable row level security;
alter table public.pixel_actions  enable row level security;

-- pixel_rules: 모든 로그인 사용자가 SELECT(방 생성 UI에서 참고용). 쓰기는 service_role.
drop policy if exists "pr select auth" on public.pixel_rules;
create policy "pr select auth" on public.pixel_rules
  for select using (auth.role() = 'authenticated');

-- pixel_games: 정답 조합 포함 → SELECT 금지. 쓰기/읽기 모두 service_role 전용.
-- (RLS enable + 정책 없음 = authenticated 접근 전면 차단)

-- pixel_rounds: 참가자 SELECT.
drop policy if exists "prd select participants" on public.pixel_rounds;
create policy "prd select participants" on public.pixel_rounds
  for select using (
    exists (
      select 1 from public.game_sessions gs
      where gs.id = pixel_rounds.session_id
        and (
          gs.player_order ? auth.uid()::text
          or exists (
            select 1 from public.game_session_results gsr
            where gsr.session_id = gs.id and gsr.user_id = auth.uid()
          )
        )
    )
  );

-- pixel_actions: 참가자 SELECT.
drop policy if exists "pa select participants" on public.pixel_actions;
create policy "pa select participants" on public.pixel_actions
  for select using (
    exists (
      select 1 from public.game_sessions gs
      where gs.id = pixel_actions.session_id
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
