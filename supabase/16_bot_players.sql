-- ================================================================
-- 봇 플레이어 풀 (2026-12-14)
-- ================================================================
-- profiles.id 가 auth.users.id 를 참조하는 FK 라서 auth.users 에 먼저 봇 유저를 넣어야 함.
-- 봇 유저는 실제 로그인 불가 (encrypted_password = NULL), 단순히 row 만 존재.
-- 서버 Room 측에서는 "clients 집합에는 없지만 players 맵에는 있는" 플레이어가 봇.
-- ================================================================

-- 1) profiles.is_bot 플래그
alter table public.profiles add column if not exists is_bot boolean not null default false;

-- 2) auth.users 에 봇 10개 upsert
--    instance_id/aud/role 은 Supabase 기본값. email 은 unique 필요해서 각자 다르게.
insert into auth.users (
  instance_id, id, aud, role, email,
  created_at, updated_at, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data
) values
  ('00000000-0000-0000-0000-000000000000', 'b0000001-0000-0000-0000-000000000001', 'authenticated', 'authenticated', 'bot-01@brain-arena.local', now(), now(), now(), '{"provider":"bot"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'b0000002-0000-0000-0000-000000000002', 'authenticated', 'authenticated', 'bot-02@brain-arena.local', now(), now(), now(), '{"provider":"bot"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'b0000003-0000-0000-0000-000000000003', 'authenticated', 'authenticated', 'bot-03@brain-arena.local', now(), now(), now(), '{"provider":"bot"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'b0000004-0000-0000-0000-000000000004', 'authenticated', 'authenticated', 'bot-04@brain-arena.local', now(), now(), now(), '{"provider":"bot"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'b0000005-0000-0000-0000-000000000005', 'authenticated', 'authenticated', 'bot-05@brain-arena.local', now(), now(), now(), '{"provider":"bot"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'b0000006-0000-0000-0000-000000000006', 'authenticated', 'authenticated', 'bot-06@brain-arena.local', now(), now(), now(), '{"provider":"bot"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'b0000007-0000-0000-0000-000000000007', 'authenticated', 'authenticated', 'bot-07@brain-arena.local', now(), now(), now(), '{"provider":"bot"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'b0000008-0000-0000-0000-000000000008', 'authenticated', 'authenticated', 'bot-08@brain-arena.local', now(), now(), now(), '{"provider":"bot"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'b0000009-0000-0000-0000-000000000009', 'authenticated', 'authenticated', 'bot-09@brain-arena.local', now(), now(), now(), '{"provider":"bot"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'b000000a-0000-0000-0000-00000000000a', 'authenticated', 'authenticated', 'bot-10@brain-arena.local', now(), now(), now(), '{"provider":"bot"}', '{}')
on conflict (id) do nothing;

-- 3) profiles 에 봇 10개 upsert
insert into public.profiles (id, username, avatar_url, is_bot)
values
  ('b0000001-0000-0000-0000-000000000001', 'AI 센세이',   '🤖', true),
  ('b0000002-0000-0000-0000-000000000002', 'AI 코이노',   '👾', true),
  ('b0000003-0000-0000-0000-000000000003', 'AI 메카도',   '🦾', true),
  ('b0000004-0000-0000-0000-000000000004', 'AI 시로이',   '🤖', true),
  ('b0000005-0000-0000-0000-000000000005', 'AI 쿠로이',   '👾', true),
  ('b0000006-0000-0000-0000-000000000006', 'AI 히카루',   '🦾', true),
  ('b0000007-0000-0000-0000-000000000007', 'AI 카가야키', '🤖', true),
  ('b0000008-0000-0000-0000-000000000008', 'AI 야미',     '👾', true),
  ('b0000009-0000-0000-0000-000000000009', 'AI 테츠',     '🦾', true),
  ('b000000a-0000-0000-0000-00000000000a', 'AI 호시',     '🤖', true)
on conflict (id) do update set
  username   = excluded.username,
  avatar_url = excluded.avatar_url,
  is_bot     = true;

-- 4) 빠른 조회 인덱스
create index if not exists idx_profiles_is_bot on public.profiles(is_bot) where is_bot = true;
