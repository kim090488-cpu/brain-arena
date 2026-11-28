/**
 * 스나이퍼 홀덤 클라이언트 공유 타입/상수.
 * 서버의 server/src/sniper/rules/hand.ts와 반드시 동기화.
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

export const RANK_LABEL_KR: Record<HandRankLabel, string> = {
  four_of_a_kind: "포카드",
  full_house: "풀하우스",
  straight: "스트레이트",
  three_of_a_kind: "트리플",
  two_pair: "투페어",
  one_pair: "원페어",
  high_card: "하이카드",
};

/** 플레이어 색상(세션 인덱스 기준). 테이블 배경과 어울리는 톤. */
export const PLAYER_ACCENT: Array<{ bg: string; ring: string; text: string }> = [
  { bg: "bg-cyan-500/10", ring: "ring-cyan-400/60", text: "text-cyan-300" },
  { bg: "bg-rose-500/10", ring: "ring-rose-400/60", text: "text-rose-300" },
  { bg: "bg-amber-500/10", ring: "ring-amber-400/60", text: "text-amber-300" },
  { bg: "bg-emerald-500/10", ring: "ring-emerald-400/60", text: "text-emerald-300" },
  { bg: "bg-purple-500/10", ring: "ring-purple-400/60", text: "text-purple-300" },
  { bg: "bg-pink-500/10", ring: "ring-pink-400/60", text: "text-pink-300" },
];

export function rankKr(label: HandRankLabel): string {
  return RANK_LABEL_KR[label];
}
