/**
 * Tower of Equations — 점수 계산 (pure).
 *
 * 성공: scoreSuccess 획득 (기본 +1)
 * 실패: scoreFail 획득 (기본 -1, 음수)
 * 승리 조건: 먼저 targetScore 에 도달한 플레이어
 * 동률 승리: 같은 라운드에 복수 플레이어가 targetScore 도달 가능성 → 미발생 (라운드당 도전자는 1명)
 */

export type PlayerScore = { userId: string; score: number };

export function applyRoundResult(
  scores: PlayerScore[],
  challengerId: string,
  success: boolean,
  scoreSuccess: number,
  scoreFail: number,
): PlayerScore[] {
  const delta = success ? scoreSuccess : scoreFail;
  return scores.map((s) =>
    s.userId === challengerId ? { ...s, score: s.score + delta } : s,
  );
}

/** targetScore 에 도달한 플레이어가 있으면 승자 userId, 없으면 null. */
export function checkWinner(scores: PlayerScore[], targetScore: number): string | null {
  // 여러 명 동시 도달 가능성 — 라운드당 1명만 점수 변경되므로 발생 안 함.
  // 만약 발생하면 score 가장 높은 쪽.
  let winner: PlayerScore | null = null;
  for (const s of scores) {
    if (s.score >= targetScore) {
      if (!winner || s.score > winner.score) winner = s;
    }
  }
  return winner?.userId ?? null;
}

/** 최종 랭킹: score desc, 동률 시 userId 사전순. */
export function finalRanking(
  scores: PlayerScore[],
): Array<{ userId: string; score: number; rank: number }> {
  const sorted = [...scores].sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    return a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0;
  });
  return sorted.map((s, i) => ({ userId: s.userId, score: s.score, rank: i + 1 }));
}
