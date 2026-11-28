/**
 * 포인트 오목 비공개 배팅 로직.
 *   - 각 플레이어가 세 위치에 int 배팅.
 *   - 각 위치별 최고가 승자가 돌 획득.
 *   - 동점 처리 규칙에 따라 분기.
 *
 * tieRule:
 *   - 'rotating'     : 순환 우선순위 (priorityOrder 를 매 라운드 shift). 1:1 모드에서는 "선택자 아닌 쪽" 우선과 동일 결과.
 *   - 'chooser'      : 해당 라운드 선택자 우선
 *   - 'not_chooser'  : 선택자 제외한 사람 중 priorityOrder 순
 *   - 'none'         : 아무 돌도 놓지 않음
 *   - 'rebid'        : 동점자끼리 재배팅 (서버에서 별도 흐름으로 처리, 순수 함수 반환은 'rebid_needed')
 */

export type Bid = {
  userId: string;
  amounts: number[]; // 길이 = positions 수. 각 int ≥ minBidPerPosition.
};

export type BidValidation =
  | { ok: true }
  | { ok: false; reason: string };

/**
 * 배팅 유효성 검증.
 *   - 길이 = positionsCount
 *   - 각 원소 정수 ≥ minBid
 *   - 합계 ≤ availablePoints
 */
export function validateBid(
  amounts: ReadonlyArray<number>,
  positionsCount: number,
  minBidPerPosition: number,
  availablePoints: number,
): BidValidation {
  if (amounts.length !== positionsCount) return { ok: false, reason: "length_mismatch" };
  let sum = 0;
  for (const a of amounts) {
    if (!Number.isFinite(a) || !Number.isInteger(a)) return { ok: false, reason: "not_integer" };
    if (a < minBidPerPosition) return { ok: false, reason: "below_min" };
    sum += a;
  }
  if (sum > availablePoints) return { ok: false, reason: "exceeds_available" };
  return { ok: true };
}

export type TieRule = "rotating" | "chooser" | "not_chooser" | "none" | "rebid";

export type ResolveContext = {
  chooserUserId: string;
  priorityOrder: ReadonlyArray<string>; // 게임 시작 셔플 순서. 앞쪽 = 더 높은 우선순위.
  tieRule: TieRule;
};

export type PositionResult =
  | { winnerUserId: string | null; tied: false }                      // 최고가 단독 승자, 또는 아무도 배팅 안 함
  | { winnerUserId: string | null; tied: true; tiedUserIds: string[] }; // 동점 발생(규칙에 따른 승자 결정 or null)

/**
 * 한 위치의 승자를 결정.
 *   - 가장 높은 금액을 낸 플레이어들 중 tie-break 규칙 적용.
 *   - 'rebid' 는 null 승자 + tied=true 반환. 상위 로직이 재배팅 세션으로 분기.
 *
 *   bidsByUser: { userId: amount }  해당 위치 금액만
 */
export function resolvePosition(
  bidsByUser: ReadonlyMap<string, number>,
  ctx: ResolveContext,
): PositionResult {
  if (bidsByUser.size === 0) return { winnerUserId: null, tied: false };

  let maxAmount = -1;
  for (const v of bidsByUser.values()) if (v > maxAmount) maxAmount = v;
  if (maxAmount < 0) return { winnerUserId: null, tied: false };

  const top: string[] = [];
  for (const [uid, v] of bidsByUser) if (v === maxAmount) top.push(uid);

  if (top.length === 1) return { winnerUserId: top[0], tied: false };

  // 동점 발생
  let winner: string | null = null;
  switch (ctx.tieRule) {
    case "rotating": {
      // priorityOrder 에서 top 중 index 가장 작은 (우선순위 높은) 플레이어
      winner = pickByPriority(top, ctx.priorityOrder);
      break;
    }
    case "chooser": {
      winner = top.includes(ctx.chooserUserId) ? ctx.chooserUserId : pickByPriority(top, ctx.priorityOrder);
      break;
    }
    case "not_chooser": {
      const filtered = top.filter((u) => u !== ctx.chooserUserId);
      if (filtered.length === 0) {
        // 선택자만 동점자. 돌 안 놓음.
        winner = null;
      } else {
        winner = pickByPriority(filtered, ctx.priorityOrder);
      }
      break;
    }
    case "none":
      winner = null;
      break;
    case "rebid":
      winner = null;
      break;
  }
  return { winnerUserId: winner, tied: true, tiedUserIds: top };
}

function pickByPriority(candidates: string[], order: ReadonlyArray<string>): string {
  let best = candidates[0];
  let bestIdx = order.indexOf(best);
  if (bestIdx === -1) bestIdx = Number.MAX_SAFE_INTEGER;
  for (let i = 1; i < candidates.length; i++) {
    const uid = candidates[i];
    let idx = order.indexOf(uid);
    if (idx === -1) idx = Number.MAX_SAFE_INTEGER;
    if (idx < bestIdx) {
      best = uid;
      bestIdx = idx;
    }
  }
  return best;
}

/**
 * 1:1 전용 동점 규칙 — "세 위치를 선택하지 않은 플레이어가 승". chooser 가 아닌 쪽.
 * 서버에서 mode='1v1' 이면 tieRule 을 'not_chooser' 로 강제. 이 함수는 참고용 헬퍼.
 */
export function oneVsOneTieWinner(chooserUserId: string, allUserIds: ReadonlyArray<string>): string | null {
  const other = allUserIds.filter((u) => u !== chooserUserId);
  return other.length === 1 ? other[0] : null;
}
