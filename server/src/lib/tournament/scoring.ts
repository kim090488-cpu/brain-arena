/**
 * 포인트 공식 공용 상수 + 함수.
 *
 * **선형 분포 공식** (2026-12-13 어뷰징 방지 재설계):
 *   - 1위 = +100
 *   - 꼴등 (N위) = -50
 *   - 중간 = 선형 보간
 *   - 공식: `100 - (rank - 1) × 150 / (N - 1)`
 *
 * 예시:
 *   N=2: +100 / -50
 *   N=3: +100 /  +25 /  -50
 *   N=4: +100 /  +50 /    0 / -50
 *   N=5: +100 /  +62 /  +25 / -12 / -50
 *   N=6: +100 /  +70 /  +40 / +10 / -20 / -50
 *
 * **무승부 (공동 1위)**: 1v1 에서 양쪽 다 1위 → 둘 다 0점. 2계정 어뷰징 방지.
 * **중도 포기**: rank 와 무관하게 `FORFEIT_PENALTY_POINTS` 고정 (-20).
 */

export const FORFEIT_PENALTY_POINTS = -20;

/** 공동 1위(무승부) 시 지급 점수. 어뷰징 방지로 0점 고정. */
export const POINTS_TIED_AT_FIRST = 0;

/**
 * 연습 세션 여부 (AI 봇이 1명이라도 포함되면 연습).
 * 연습 세션에서는 모든 참가자의 pointsAwarded 를 0 으로 override 하고
 * profiles 의 total_points/wins/losses/games_played 업데이트를 skip 한다.
 */
export function isPracticeSession(userIds: ReadonlyArray<string>): boolean {
  return userIds.some((uid) => typeof uid === "string" && uid.startsWith("b0000"));
}

/**
 * 선형 분포 점수 계산.
 *
 * @param rank  1 부터 시작하는 순위
 * @param playerCount 전체 플레이어 수 (≥ 1)
 * @param opts.tiedAtFirst  공동 1위(= 무승부) 여부. true 면 POINTS_TIED_AT_FIRST 반환.
 */
export function pointsForRank(
  rank: number,
  playerCount: number,
  opts?: { tiedAtFirst?: boolean },
): number {
  if (opts?.tiedAtFirst) return POINTS_TIED_AT_FIRST;
  if (playerCount <= 1) return 100;
  const raw = 100 - (rank - 1) * (150 / (playerCount - 1));
  return Math.round(raw);
}
