-- ================================================================
-- Phase 2: Realtime 활성화
-- ================================================================
-- Supabase는 기본적으로 신규 테이블의 변경사항을 Realtime으로 브로드캐스트하지 않습니다.
-- 대기실에서 참가자 변동을 실시간으로 반영하려면 supabase_realtime publication에
-- 해당 테이블을 추가해야 합니다.
--
-- 사용 방법:
--   SQL Editor 에 이 파일 전체를 붙여넣고 Run.
--   이미 추가된 경우는 에러가 날 수 있는데, DO 블록으로 안전하게 처리합니다.
-- ================================================================

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'room_players'
  ) then
    alter publication supabase_realtime add table public.room_players;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'rooms'
  ) then
    alter publication supabase_realtime add table public.rooms;
  end if;
end $$;
