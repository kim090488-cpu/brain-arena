import {
  createRemoteJWKSet,
  decodeProtectedHeader,
  jwtVerify,
  type JWTPayload,
} from "jose";

export type VerifiedUser = {
  userId: string;
  email?: string;
  exp: number;
};

let jwksCache: ReturnType<typeof createRemoteJWKSet> | null = null;
let hsKeyCache: Uint8Array | null = null;

function getJwks() {
  if (jwksCache) return jwksCache;
  const url = process.env.SUPABASE_URL;
  if (!url) {
    throw new Error(
      "SUPABASE_URL 가 설정되지 않았습니다 (비대칭 JWT 검증에 필요). server/.env 확인.",
    );
  }
  jwksCache = createRemoteJWKSet(
    new URL(`${url.replace(/\/$/, "")}/auth/v1/.well-known/jwks.json`),
  );
  return jwksCache;
}

function getHsKey(): Uint8Array {
  if (hsKeyCache) return hsKeyCache;
  const secret = process.env.SUPABASE_JWT_SECRET;
  if (!secret) {
    throw new Error(
      "SUPABASE_JWT_SECRET 가 설정되지 않았습니다 (HS256 JWT 검증에 필요). server/.env 확인.",
    );
  }
  hsKeyCache = new TextEncoder().encode(secret);
  return hsKeyCache;
}

/**
 * Supabase access_token(JWT) 검증.
 *   - HS256 (레거시 대칭): SUPABASE_JWT_SECRET 사용
 *   - RS256/ES256 (비대칭): SUPABASE_URL 의 JWKS endpoint 사용
 *
 * 헤더의 alg를 먼저 읽고 자동 분기한다.
 */
export async function verifySupabaseJwt(token: string): Promise<VerifiedUser> {
  const header = decodeProtectedHeader(token);
  const alg = header.alg;
  if (!alg) throw new Error("JWT header 에 alg 누락");

  let payload: JWTPayload;
  if (alg === "HS256") {
    const result = await jwtVerify(token, getHsKey(), { algorithms: ["HS256"] });
    payload = result.payload;
  } else if (alg === "RS256" || alg === "ES256") {
    const result = await jwtVerify(token, getJwks(), { algorithms: [alg] });
    payload = result.payload;
  } else {
    throw new Error(`unsupported JWT alg: ${alg}`);
  }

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
