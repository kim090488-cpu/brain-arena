/**
 * Tower of Equations — 선언 시스템 (pure).
 *
 * 선언 규칙:
 *   - 공개: 모든 선언이 모두에게 노출.
 *   - "현재 최저 선언" 보다 **엄격히 낮은** 값만 유효.
 *   - 선언 가능 범위: [lowerBound, upperBound]. lowerBound = solver optimal, upperBound = 설정.
 *   - 이미 "패스" 한 플레이어는 더 이상 선언 불가.
 *
 * 도전자 결정:
 *   - deadline 도달 or 모든 (활성) 플레이어가 pass → 현재 최저 선언자가 도전자.
 *   - 선언한 사람이 없으면 "도전자 없음" (라운드 스킵).
 *   - 동률 최저가 여러 명이면 "먼저 선언한 쪽" 우선 (seq 작은 쪽).
 */

export type BidEntry = {
  userId: string;
  value: number;
  seq: number; // 같은 라운드 내 순차 번호
};

export type BidValidationResult =
  | { ok: true }
  | { ok: false; reason: "below_lower" | "above_upper" | "not_lower_than_current" | "passed_already" };

export function validateBid(
  value: number,
  prevBids: BidEntry[],
  passedUsers: Set<string>,
  userId: string,
  lowerBound: number,
  upperBound: number,
): BidValidationResult {
  if (passedUsers.has(userId)) return { ok: false, reason: "passed_already" };
  if (!Number.isInteger(value)) return { ok: false, reason: "above_upper" };
  if (value < lowerBound) return { ok: false, reason: "below_lower" };
  if (value > upperBound) return { ok: false, reason: "above_upper" };
  const curMin = currentMinBid(prevBids);
  if (curMin !== null && value >= curMin) {
    return { ok: false, reason: "not_lower_than_current" };
  }
  return { ok: true };
}

export function currentMinBid(bids: BidEntry[]): number | null {
  if (bids.length === 0) return null;
  let min = bids[0].value;
  for (const b of bids) if (b.value < min) min = b.value;
  return min;
}

/**
 * 도전자 선정 — 동률이면 seq 가 작은(먼저 선언한) 쪽.
 * 선언 없으면 null.
 */
export function selectChallenger(bids: BidEntry[]): BidEntry | null {
  if (bids.length === 0) return null;
  let best = bids[0];
  for (const b of bids) {
    if (b.value < best.value) best = b;
    else if (b.value === best.value && b.seq < best.seq) best = b;
  }
  return best;
}

/**
 * 비딩 라운드 종료 조건.
 *   - 전원 pass → done
 *   - 또는 "최저 선언자 1명 외 모두 pass" → done (자연 종료)
 */
export function isBiddingDone(
  activeUsers: string[],
  passedUsers: Set<string>,
  bids: BidEntry[],
): boolean {
  if (activeUsers.length === 0) return true;
  const notPassed = activeUsers.filter((u) => !passedUsers.has(u));
  if (notPassed.length === 0) return true;
  // 1명만 남고 그 사람이 선언했다면 종료
  if (notPassed.length === 1 && bids.some((b) => b.userId === notPassed[0])) {
    return true;
  }
  return false;
}
