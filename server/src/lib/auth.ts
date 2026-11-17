import { jwtVerify } from "jose";

export type VerifiedUser = {
  userId: string;
  email?: string;
  exp: number;
};

/**
 * Supabase access_token(JWT)을 검증한다.
 * Supabase는 HS256 + 프로젝트 JWT secret으로 서명한다.
 */
export async function verifySupabaseJwt(token: string): Promise<VerifiedUser> {
  const secret = process.env.SUPABASE_JWT_SECRET;
  if (!secret) {
    throw new Error("SUPABASE_JWT_SECRET 가 설정되지 않았습니다. server/.env 확인.");
  }

  const key = new TextEncoder().encode(secret);
  const { payload } = await jwtVerify(token, key, {
    algorithms: ["HS256"],
  });

  const userId = payload.sub;
  if (!userId || typeof userId !== "string") {
    throw new Error("JWT sub(userId) 누락");
  }
  if (!payload.exp) {
    throw new Error("JWT exp 누락");
  }

  return {
    userId,
    email: typeof payload.email === "string" ? payload.email : undefined,
    exp: payload.exp,
  };
}
