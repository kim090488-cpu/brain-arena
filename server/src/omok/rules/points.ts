/**
 * 포인트 이월 계산.
 *   - 각 플레이어의 "라운드 지급 포인트 - 사용 포인트" 중 carryRatio 만큼 다음 라운드 이월.
 *   - 소수점은 floor 로 버림.
 *   - 기본 carryRatio = 1/2.
 */

export function carryOver(unused: number, num: number, den: number): number {
  if (den === 0) return 0;
  if (unused <= 0) return 0;
  return Math.floor((unused * num) / den);
}

/**
 * 라운드 시작 시 지급 포인트 = base + 이전 carryover.
 */
export function pointsForRound(basePerRound: number, previousCarry: number): number {
  return basePerRound + Math.max(0, previousCarry);
}

/**
 * 플레이어가 세 위치에 최소 min 씩 배팅할 수 있는 "자격" 체크.
 *   - available >= min * positions
 */
export function canBidThisRound(
  available: number,
  positions: number,
  minBidPerPosition: number,
): boolean {
  return available >= positions * minBidPerPosition;
}
