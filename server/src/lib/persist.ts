import type { GameState, PlayerState } from "../schema/GameState";
import { getServiceClient } from "./supabase";

export type RankingEntry = {
  userId: string;
  nickname: string;
  rank: number;
  finalScore: number;
  expGained: number;
};

/**
 * 게임 종료 시 결과 영속화.
 *   - games.ended_at + winner_id
 *   - game_results insert
 *   - profiles 집계 업데이트 (total_points / wins / losses / games_played / exp)
 *   - rooms.status='finished'
 *
 * 실패해도 게임은 이미 끝난 상태이므로 로그만 남기고 삼킨다.
 */
export async function persistGameEnd(state: GameState): Promise<RankingEntry[]> {
  const players = Array.from(state.players.values());
  const rankings = computeRankings(players);

  const sb = getServiceClient();
  const gameId = state.gameId;
  const winner = rankings[0];

  try {
    // 1) games 마감
    const { error: gameErr } = await sb
      .from("games")
      .update({
        ended_at: new Date().toISOString(),
        winner_id: winner?.userId ?? null,
      })
      .eq("id", gameId);
    if (gameErr) console.error(`[persist] games update: ${gameErr.message}`);

    // 2) game_results bulk insert
    const rows = rankings.map((r) => ({
      game_id: gameId,
      user_id: r.userId,
      rank: r.rank,
      final_score: r.finalScore,
      minigames_correct: 0,          // Phase 5에서 집계
      minigames_total: 0,
      exp_gained: r.expGained,
    }));
    const { error: resErr } = await sb.from("game_results").insert(rows);
    if (resErr) console.error(`[persist] game_results insert: ${resErr.message}`);

    // 3) profiles 집계 — rpc로 묶는 게 이상적이지만 MVP는 개별 update
    for (const r of rankings) {
      const isWinner = r.rank === 1;
      const { data: prof } = await sb
        .from("profiles")
        .select("total_points, wins, losses, games_played, exp")
        .eq("id", r.userId)
        .maybeSingle();
      if (!prof) continue;

      const { error: profErr } = await sb
        .from("profiles")
        .update({
          total_points: prof.total_points + r.finalScore,
          wins: prof.wins + (isWinner ? 1 : 0),
          losses: prof.losses + (isWinner ? 0 : 1),
          games_played: prof.games_played + 1,
          exp: prof.exp + r.expGained,
        })
        .eq("id", r.userId);
      if (profErr) console.error(`[persist] profiles(${r.userId}) update: ${profErr.message}`);
    }

    // 4) rooms 마감
    const { error: roomErr } = await sb
      .from("rooms")
      .update({ status: "finished", finished_at: new Date().toISOString() })
      .eq("id", state.roomId);
    if (roomErr) console.error(`[persist] rooms update: ${roomErr.message}`);
  } catch (e) {
    console.error("[persist] unexpected:", e);
  }

  return rankings;
}

/**
 * 점수 내림차순으로 순위 부여. 동점은 같은 rank(공동), 다음 rank는 건너뜀.
 * 경험치는 간단히: 참가 20 + 점수의 10% + 1위 50 보너스.
 */
function computeRankings(players: PlayerState[]): RankingEntry[] {
  const sorted = players.slice().sort((a, b) => b.score - a.score);
  const result: RankingEntry[] = [];
  let currentRank = 0;
  let prevScore = Number.POSITIVE_INFINITY;

  sorted.forEach((p, i) => {
    if (p.score < prevScore) {
      currentRank = i + 1;
      prevScore = p.score;
    }
    const isWinner = currentRank === 1;
    const expGained = 20 + Math.floor(p.score / 10) + (isWinner ? 50 : 0);
    result.push({
      userId: p.userId,
      nickname: p.nickname,
      rank: currentRank,
      finalScore: p.score,
      expGained,
    });
  });

  return result;
}
