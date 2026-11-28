/**
 * 흑과 백 — 라운드 판정 및 다음 선 결정.
 * 순수 함수. 네트워크/스토리지 의존성 없음.
 */

import type { Tile } from "./tiles";

export type RoundResult = "a_win" | "b_win" | "draw";

/** 두 숫자 비교. 큰 쪽이 이기고, 같으면 무승부. */
export function judge(a: Tile, b: Tile): RoundResult {
  if (a > b) return "a_win";
  if (b > a) return "b_win";
  return "draw";
}

/**
 * 다음 라운드의 선 플레이어.
 *   - a_win → "a"
 *   - b_win → "b"
 *   - draw  → 이전 선 플레이어 유지
 */
export function nextLeader(prevLeader: "a" | "b", result: RoundResult): "a" | "b" {
  if (result === "a_win") return "a";
  if (result === "b_win") return "b";
  return prevLeader;
}

/**
 * 조기 종료 판정: 남은 라운드를 상대가 전부 이겨도 따라잡을 수 없으면 true.
 * 조건: |scoreA - scoreB| > remainingRounds.
 *   diff == remaining 이면 상대가 전부 이기면 동률이 가능하므로 종료 X.
 */
export function isEarlyEnd(
  scoreA: number,
  scoreB: number,
  remainingRounds: number,
): boolean {
  return Math.abs(scoreA - scoreB) > remainingRounds;
}

/** 9라운드 소진 혹은 조기 종료 모두 이 함수로 판단. */
export function isGameOver(
  scoreA: number,
  scoreB: number,
  completedRounds: number,
  totalRounds: number,
): boolean {
  if (completedRounds >= totalRounds) return true;
  return isEarlyEnd(scoreA, scoreB, totalRounds - completedRounds);
}

/** 최종 승자. 동점이면 "draw". */
export function finalWinner(scoreA: number, scoreB: number): "a" | "b" | "draw" {
  if (scoreA > scoreB) return "a";
  if (scoreB > scoreA) return "b";
  return "draw";
}
