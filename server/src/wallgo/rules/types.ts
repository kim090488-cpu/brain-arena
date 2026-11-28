/**
 * 벽바둑(Wall Go) 규칙 엔진 공통 타입.
 *
 * 좌표:
 *   - 셀 (r, c): r = row(0..size-1), c = col(0..size-1). r=0이 최상단.
 *   - 벽 두 종류:
 *       h (horizontal): (r, c)와 (r+1, c) 사이의 가로 벽. r∈[0,size-2], c∈[0,size-1]
 *       v (vertical):   (r, c)와 (r, c+1) 사이의 세로 벽. r∈[0,size-1], c∈[0,size-2]
 *     "수평벽은 셀 두 개를 세로로 가른다"는 혼동을 피하려 edge의 방향을 기준으로 함:
 *       h = 수평 선분(가로줄) → 위아래 셀 분리
 *       v = 수직 선분(세로줄) → 좌우 셀 분리
 */
export type Orient = "h" | "v";

export type Point = { r: number; c: number };

/** Set 저장용 벽 키. "h:r:c" / "v:r:c". */
export type WallKey = string;

export function wallKey(orient: Orient, r: number, c: number): WallKey {
  return `${orient}:${r}:${c}`;
}

export function cellKey(r: number, c: number): string {
  return `${r}:${c}`;
}

export const DIRS: ReadonlyArray<Point> = [
  { r: -1, c: 0 },
  { r: 1, c: 0 },
  { r: 0, c: -1 },
  { r: 0, c: 1 },
];
