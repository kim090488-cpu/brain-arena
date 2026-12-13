/**
 * 공용 AI 봇 유틸.
 *
 * 봇 user_id 는 `b0000` prefix UUID (`b0000001-0000-0000-0000-000000000001` 등).
 * `supabase/16_bot_players.sql` 에서 미리 생성됨.
 *
 * 서버 Room 측에서는 봇이 `clients` 집합에는 없지만 `state.players` 맵에는 있음.
 * `onCreate` 에서 `player_order` 중 봇 ID 들은 자동으로 player state 생성 + connected=true.
 */

import { getServiceClient } from "./supabase";

export const BOT_UUID_PREFIX = "b0000";

export function isBotUserId(userId: string): boolean {
  return typeof userId === "string" && userId.startsWith(BOT_UUID_PREFIX);
}

export type BotProfile = {
  id: string;
  username: string;
  avatar_url: string | null;
};

/** 여러 봇 ID → profile 벌크 조회 */
export async function loadBotProfiles(botIds: string[]): Promise<BotProfile[]> {
  if (botIds.length === 0) return [];
  const sb = getServiceClient();
  const { data } = await sb
    .from("profiles")
    .select("id, username, avatar_url")
    .in("id", botIds);
  return (data ?? []) as BotProfile[];
}

/** 봇 사고 시간 (사람처럼 잠깐 뜸들이는 느낌) — 최소~최대 ms 사이 랜덤 */
export function botThinkDelay(minMs = 900, maxMs = 1800): number {
  return minMs + Math.floor(Math.random() * (maxMs - minMs));
}
