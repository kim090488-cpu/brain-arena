import { cache } from "react";
import { connection } from "next/server";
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
 *
 * Next.js 16: Supabase SDK가 내부적으로 Date.now()를 호출해서
 * 프리렌더가 막힌다. connection()으로 요청 시점까지 평가를 미룬다.
 * 이걸 호출하는 서버 컴포넌트는 반드시 export const instant = false 로
 * 블로킹 라우트로 선언해야 "uncached data" 에러도 함께 사라진다.
 */
export const getCurrentUser = cache(async () => {
  await connection();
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
