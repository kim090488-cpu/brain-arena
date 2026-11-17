-- ================================================================
-- Phase 4 fix: games SELECT RLS 수정
-- ================================================================
-- 이전 정책: game_results에 자기 row가 있어야 games를 SELECT 가능.
-- 문제: 게임 시작 직후엔 game_results가 비어있어서 참가자도 조회 불가 → 404.
--
-- 수정: 참가자(games.player_order에 자기 uid 포함)도 조회 허용.
--
-- 적용 방법: Supabase SQL Editor 에 전체 복사해서 Run.
-- ================================================================

drop policy if exists "games select mine" on public.games;

create policy "games select mine" on public.games
  for select using (
    -- 1) 게임 중: player_order jsonb 배열에 내 uid가 포함
    games.player_order ? auth.uid()::text
    -- 2) 종료 후: game_results에 내 결과가 있음
    or exists (
      select 1 from public.game_results gr
      where gr.game_id = games.id and gr.user_id = auth.uid()
    )
  );

-- 주석:
-- jsonb ? 연산자는 top-level 키 또는 (배열의 경우) 요소 포함 여부 검사.
--   '["a","b","c"]'::jsonb ? 'a'  → true
-- player_order는 UUID 문자열 배열로 저장되어 있으므로 위 조건 성립.

-- ----------------------------------------------------------------
-- 같은 문제가 minigame_logs 조회에도 있어서 Phase 5에서 바로 터지므로
-- 미리 함께 고쳐둔다.
-- ----------------------------------------------------------------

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
