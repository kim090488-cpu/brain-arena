import { cache } from "react";
import { createClient } from "./server";

export type Profile = {
  id: string;
  username: string;
  avatar_url: string | null;
  level: number;
  total_points: number;
};

/**
 * 현재 로그인한 유저와 프로필을 함께 반환.
 * React cache로 요청당 1회만 실행됨.
 */
export const getCurrentUser = cache(async () => {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return null;

  const { data: profile } = await supabase
    .from("profiles")
    .select("id, username, avatar_url, level, total_points")
    .eq("id", user.id)
    .maybeSingle<Profile>();

  return { user, profile };
});
