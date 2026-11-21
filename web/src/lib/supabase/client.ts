import { createBrowserClient } from "@supabase/ssr";

export function createClient() {
  // Next.js Turbopack이 브라우저 번들에 process polyfill을 넣으면서
  // @supabase/realtime-js가 "Node.js detected"로 오판 → WebSocket 생성 실패.
  // 브라우저에서는 window.WebSocket을 명시 전달하여 우회.
  // (window 접근은 모듈 레벨이 아니라 함수 호출 시점에 — SSR 안전)
  const realtimeTransport =
    typeof window !== "undefined" ? window.WebSocket : undefined;

  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    realtimeTransport
      ? {
          realtime: {
            transport: realtimeTransport as unknown as never,
          },
        }
      : undefined,
  );
}
