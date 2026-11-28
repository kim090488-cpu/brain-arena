/**
 * 스나이퍼 홀덤 족보 평가.
 *
 * 입력: 6장(개인 2 + 공용 4), 각 카드는 숫자 1~10.
 * 평가 원칙:
 *   - 플러시/스트레이트 플러시 없음(무늬 없음).
 *   - 가능한 최고의 족보를 반환.
 *   - 동점 비교를 위해 tiebreakers 배열 제공.
 */

export type HandRankLabel =
  | "four_of_a_kind"
  | "full_house"
  | "straight"
  | "three_of_a_kind"
  | "two_pair"
  | "one_pair"
  | "high_card";

export const HAND_RANK_LABELS: HandRankLabel[] = [
  "four_of_a_kind",
  "full_house",
  "straight",
  "three_of_a_kind",
  "two_pair",
  "one_pair",
  "high_card",
];

export const RANK_ORDER: Record<HandRankLabel, number> = {
  high_card: 0,
  one_pair: 1,
  two_pair: 2,
  three_of_a_kind: 3,
  straight: 4,
  full_house: 5,
  four_of_a_kind: 6,
};

export const RANK_LABEL_KR: Record<HandRankLabel, string> = {
  four_of_a_kind: "포카드",
  full_house: "풀하우스",
  straight: "스트레이트",
  three_of_a_kind: "트리플",
  two_pair: "투페어",
  one_pair: "원페어",
  high_card: "하이카드",
};

export type HandRank = {
  label: HandRankLabel;
  rank: number;
  /** 동점 비교용. 앞 요소일수록 비중이 크다(내림차순). */
  tiebreakers: number[];
};

/**
 * 6장 카드에서 최적 족보를 평가한다.
 */
export function evaluateHand(cards: number[]): HandRank {
  const counts = new Map<number, number>();
  for (const c of cards) counts.set(c, (counts.get(c) ?? 0) + 1);

  /** (num, count) 쌍을 count 내림차순 → 같으면 num 내림차순으로 정렬. */
  const entries = [...counts.entries()].sort(
    (a, b) => b[1] - a[1] || b[0] - a[0],
  );

  const triples = entries.filter(([, cnt]) => cnt === 3);
  const pairs = entries.filter(([, cnt]) => cnt === 2);

  // 포카드
  const four = entries.find(([, cnt]) => cnt === 4);
  if (four) {
    const [fourNum] = four;
    const kicker = Math.max(0, ...cards.filter((c) => c !== fourNum));
    return { label: "four_of_a_kind", rank: 6, tiebreakers: [fourNum, kicker] };
  }

  // 풀하우스: 트리플 1개 + (페어 1개 또는 다른 트리플)
  if (triples.length >= 1 && (pairs.length >= 1 || triples.length >= 2)) {
    const tripleNum = triples[0][0];
    // 두 번째 트리플이 있으면 그걸 "페어"로 사용(= 2장만 활용) → 더 유리한 숫자 쪽을 트리플로.
    const pairNum = triples.length >= 2 ? triples[1][0] : pairs[0][0];
    return { label: "full_house", rank: 5, tiebreakers: [tripleNum, pairNum] };
  }

  // 스트레이트: unique numbers 중 연속 5개
  const uniqueNums = [...new Set(cards)].sort((a, b) => a - b);
  const straightTop = findStraightTop(uniqueNums);
  if (straightTop !== null) {
    return { label: "straight", rank: 4, tiebreakers: [straightTop] };
  }

  // 트리플
  if (triples.length >= 1) {
    const tripleNum = triples[0][0];
    const kickers = cards
      .filter((c) => c !== tripleNum)
      .sort((a, b) => b - a);
    return {
      label: "three_of_a_kind",
      rank: 3,
      tiebreakers: [tripleNum, kickers[0] ?? 0, kickers[1] ?? 0],
    };
  }

  // 투페어
  if (pairs.length >= 2) {
    const pairNums = pairs.map(([n]) => n).sort((a, b) => b - a);
    const [p1, p2] = pairNums;
    const kicker = Math.max(
      0,
      ...cards.filter((c) => c !== p1 && c !== p2),
    );
    return { label: "two_pair", rank: 2, tiebreakers: [p1, p2, kicker] };
  }

  // 원페어
  if (pairs.length === 1) {
    const pairNum = pairs[0][0];
    const kickers = cards
      .filter((c) => c !== pairNum)
      .sort((a, b) => b - a);
    return {
      label: "one_pair",
      rank: 1,
      tiebreakers: [pairNum, kickers[0] ?? 0, kickers[1] ?? 0, kickers[2] ?? 0],
    };
  }

  // 하이카드
  const sorted = [...cards].sort((a, b) => b - a);
  return { label: "high_card", rank: 0, tiebreakers: sorted.slice(0, 5) };
}

/**
 * 오름차순 unique numbers에서 연속 5개의 가장 높은 top을 반환.
 * 1-2-3-4-5가 가능한 최저 스트레이트, 6-7-8-9-10이 최고.
 * wrap-around(10-1-2-3-4) 없음.
 */
function findStraightTop(uniqueNums: number[]): number | null {
  if (uniqueNums.length < 5) return null;
  let bestTop: number | null = null;
  for (let i = 0; i + 4 < uniqueNums.length; i++) {
    const seq = uniqueNums.slice(i, i + 5);
    if (seq[4] - seq[0] === 4) {
      // 연속 5개. 더 높은 top으로 갱신.
      if (bestTop === null || seq[4] > bestTop) bestTop = seq[4];
    }
  }
  return bestTop;
}

/** a > b면 양수, a < b면 음수, 같으면 0. */
export function compareHands(a: HandRank, b: HandRank): number {
  if (a.rank !== b.rank) return a.rank - b.rank;
  const len = Math.max(a.tiebreakers.length, b.tiebreakers.length);
  for (let i = 0; i < len; i++) {
    const av = a.tiebreakers[i] ?? 0;
    const bv = b.tiebreakers[i] ?? 0;
    if (av !== bv) return av - bv;
  }
  return 0;
}
