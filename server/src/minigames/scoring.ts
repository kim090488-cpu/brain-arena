/**
 * 미니게임 공통 점수 계산. 기획서 2.5 / 4.6.
 *
 *   final = base * difficultyMul * speedMul
 *
 *   speedMul: 제한시간 대비 경과 비율
 *     0  ~ 50%   → 1.5x
 *     50 ~ 80%   → 1.2x
 *     80 ~ 100%  → 1.0x
 *     초과       → 1.0x (grade 쪽에서 timeout 처리하므로 여기 안 옴)
 */
export function speedMultiplier(elapsedMs: number, totalMs: number): number {
  if (totalMs <= 0) return 1.0;
  const ratio = elapsedMs / totalMs;
  if (ratio <= 0.5) return 1.5;
  if (ratio <= 0.8) return 1.2;
  return 1.0;
}

export function computeScore(
  basePoints: number,
  difficultyMul: number,
  elapsedMs: number,
  totalMs: number,
): number {
  const s = basePoints * difficultyMul * speedMultiplier(elapsedMs, totalMs);
  return Math.max(0, Math.round(s));
}
