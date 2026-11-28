/**
 * 픽셀 넘버 — 숫자 0~9의 5열 × 7행 비트마스크.
 *
 * 그리드 좌표: row 0..6, col 0..4. 셀 인덱스 = row*5 + col (0..34).
 * 카드/정답/합성은 모두 "ON 셀 인덱스 집합"(Set<number>)으로 표현한다.
 * JS 비트 연산은 32비트까지만 안전해서 bitmask 대신 Set을 쓴다.
 */

export const GRID_COLS = 5;
export const GRID_ROWS = 7;
export const GRID_CELLS = GRID_COLS * GRID_ROWS; // 35

export type Mask = ReadonlySet<number>;

/** 문자열(. 또는 #)로 그린 패턴을 셀 인덱스 집합으로 변환. */
function parsePattern(lines: string[]): Mask {
  if (lines.length !== GRID_ROWS) {
    throw new Error(`pattern must be ${GRID_ROWS} rows`);
  }
  const s = new Set<number>();
  for (let r = 0; r < GRID_ROWS; r++) {
    const line = lines[r];
    if (line.length !== GRID_COLS) {
      throw new Error(`pattern row ${r} must be ${GRID_COLS} cols, got ${line.length}`);
    }
    for (let c = 0; c < GRID_COLS; c++) {
      if (line[c] === "#") s.add(r * GRID_COLS + c);
    }
  }
  return s;
}

export const DIGIT_MASKS: ReadonlyArray<Mask> = [
  // 0
  parsePattern([
    ".###.",
    "#...#",
    "#...#",
    "#...#",
    "#...#",
    "#...#",
    ".###.",
  ]),
  // 1
  parsePattern([
    "..#..",
    ".##..",
    "..#..",
    "..#..",
    "..#..",
    "..#..",
    ".###.",
  ]),
  // 2
  parsePattern([
    ".###.",
    "#...#",
    "....#",
    "..##.",
    ".#...",
    "#....",
    "#####",
  ]),
  // 3
  parsePattern([
    ".###.",
    "#...#",
    "....#",
    "..##.",
    "....#",
    "#...#",
    ".###.",
  ]),
  // 4
  parsePattern([
    "...#.",
    "..##.",
    ".#.#.",
    "#..#.",
    "#####",
    "...#.",
    "...#.",
  ]),
  // 5
  parsePattern([
    "#####",
    "#....",
    "####.",
    "....#",
    "....#",
    "#...#",
    ".###.",
  ]),
  // 6
  parsePattern([
    ".###.",
    "#...#",
    "#....",
    "####.",
    "#...#",
    "#...#",
    ".###.",
  ]),
  // 7
  parsePattern([
    "#####",
    "....#",
    "...#.",
    "..#..",
    "..#..",
    ".#...",
    ".#...",
  ]),
  // 8
  parsePattern([
    ".###.",
    "#...#",
    "#...#",
    ".###.",
    "#...#",
    "#...#",
    ".###.",
  ]),
  // 9
  parsePattern([
    ".###.",
    "#...#",
    "#...#",
    ".####",
    "....#",
    "#...#",
    ".###.",
  ]),
];

export function maskToArray(mask: Mask): number[] {
  const arr = [...mask];
  arr.sort((a, b) => a - b);
  return arr;
}

export function arrayToMask(arr: ReadonlyArray<number>): Mask {
  return new Set(arr);
}

export function maskUnion(masks: ReadonlyArray<Mask>): Set<number> {
  const out = new Set<number>();
  for (const m of masks) for (const v of m) out.add(v);
  return out;
}

export function maskEquals(a: Mask, b: Mask): boolean {
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

/** a ⊆ b */
export function maskSubset(a: Mask, b: Mask): boolean {
  if (a.size > b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}
