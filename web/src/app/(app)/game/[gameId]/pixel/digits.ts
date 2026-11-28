/**
 * 클라이언트 렌더용 그리드 상수 + 유틸.
 * 서버 `server/src/pixel/rules/digits.ts`와 동일한 5×7 레이아웃을 공유한다.
 * 숫자 비트마스크 자체는 클라가 몰라도 되고(= 서버가 state로 내려줌), 셀 렌더링을 위한
 * 좌표 변환만 제공한다.
 */

export const GRID_COLS = 5;
export const GRID_ROWS = 7;
export const GRID_CELLS = GRID_COLS * GRID_ROWS; // 35

export function cellRC(index: number): { row: number; col: number } {
  return { row: Math.floor(index / GRID_COLS), col: index % GRID_COLS };
}

export function maskHas(mask: ReadonlyArray<number>, index: number): boolean {
  return mask.includes(index);
}

export function unionMasks(masks: ReadonlyArray<ReadonlyArray<number>>): number[] {
  const s = new Set<number>();
  for (const m of masks) for (const v of m) s.add(v);
  return [...s].sort((a, b) => a - b);
}
