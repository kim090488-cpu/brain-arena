"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

/**
 * 대회 상세 페이지의 Realtime 동기화.
 *   - tournament_participants, tournament_rounds, tournaments 변경 구독
 *   - 변경 발생 시 router.refresh() 로 서버 컴포넌트 재조회
 *
 * 로비 방 상세와 동일 패턴. 서버 사이드 렌더링을 유지하면서 변경만 push.
 */
export function RealtimeSync({ tournamentId }: { tournamentId: string }) {
  const router = useRouter();

  useEffect(() => {
    const supabase = createClient();
    const channel = supabase
      .channel(`tournament:${tournamentId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "tournament_participants",
          filter: `tournament_id=eq.${tournamentId}`,
        },
        () => router.refresh(),
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "tournament_rounds",
          filter: `tournament_id=eq.${tournamentId}`,
        },
        () => router.refresh(),
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "tournaments",
          filter: `id=eq.${tournamentId}`,
        },
        () => router.refresh(),
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [tournamentId, router]);

  return null;
}
