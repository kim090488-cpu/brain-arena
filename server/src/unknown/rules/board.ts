/**
 * 언노운 보드 — 가변 크기 격자.
 *   - 4명 → 5x5
 *   - 5명 → 6x6
 *   - 6명 → 7x7
 *
 * 각 칸은 6색 중 하나로 칠해진다 (seed 기반 랜덤).
 * 중앙 1칸은 'goal' (별도 마커, 색 아님).
 * 플레이어는 외곽 테두리에서 시작.
 *
 * 보드 외부는 'white' 처럼 취급 (관리자 설정 outside_color 에서 결정; 여기선 default 'white').
 */

import type { CubeColor } from "./cube";

export type CellColor = CubeColor | "goal";
export type BoardGrid = CellColor[][];

const COLORS: ReadonlyArray<CubeColor> = ["red", "yellow", "blue", "green", "purple", "white"];

export function boardSizeForPlayers(n: number): number {
  if (n <= 4) return 5;
  if (n === 5) return 6;
  return 7;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateBoard(size: number, seed: number): {
  cells: BoardGrid;
  goal: { r: number; c: number };
} {
  const rng = mulberry32(seed);
  const cells: BoardGrid = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => COLORS[Math.floor(rng() * 6)] as CellColor),
  );
  const gr = Math.floor(size / 2);
  const gc = Math.floor(size / 2);
  cells[gr][gc] = "goal";
  return { cells, goal: { r: gr, c: gc } };
}

/** 외곽(테두리) 칸 목록 — 시작 위치 후보. goal 은 제외. */
export function perimeterCells(size: number): Array<{ r: number; c: number }> {
  const out: Array<{ r: number; c: number }> = [];
  for (let c = 0; c < size; c++) out.push({ r: 0, c });
  for (let r = 1; r < size; r++) out.push({ r, c: size - 1 });
  for (let c = size - 2; c >= 0; c--) out.push({ r: size - 1, c });
  for (let r = size - 2; r > 0; r--) out.push({ r, c: 0 });
  return out;
}

export function inBounds(size: number, r: number, c: number): boolean {
  return r >= 0 && r < size && c >= 0 && c < size;
}

export type Direction = "up" | "down" | "left" | "right";

export function stepOf(dir: Direction): { dr: number; dc: number } {
  switch (dir) {
    case "up": return { dr: -1, dc: 0 };
    case "down": return { dr: 1, dc: 0 };
    case "left": return { dr: 0, dc: -1 };
    case "right": return { dr: 0, dc: 1 };
  }
}

/**
 * 3x3 이웃 셀의 색 목록 (중심 포함).
 *   - cells[r][c] 색 수집
 *   - 다른 플레이어의 큐브 top 색도 "colorAt" 에 포함돼 들어오는 구조는 상위에서 처리.
 *   - 보드 외부는 outsideColor 로 취급.
 */
export function neighborhood3x3(
  cells: BoardGrid,
  center: { r: number; c: number },
  outsideColor: CubeColor,
  playerColorAt: (r: number, c: number) => CubeColor | null,
): Array<{ r: number; c: number; color: CellColor }> {
  const out: Array<{ r: number; c: number; color: CellColor }> = [];
  const size = cells.length;
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      const r = center.r + dr;
      const c = center.c + dc;
      let cellColor: CellColor;
      if (!inBounds(size, r, c)) cellColor = outsideColor;
      else cellColor = cells[r][c];
      // 다른 플레이어의 top 색이 그 칸 색을 덮어씀 (히든 룰 4/6은 "주변 색상"에 다른 말 top 포함)
      const pc = playerColorAt(r, c);
      const finalColor: CellColor = pc ?? cellColor;
      out.push({ r, c, color: finalColor });
    }
  }
  return out;
}

/**
 * 히든 룰 8 — 일직선 3목 판정 (중심 포함).
 *   가로/세로/대각선 두 방향, 중심 포함 연속 3칸이 같은 색이면 true.
 *   L자 형태는 인정 안 함.
 *   "같은 색" 비교는 cells + playerColorAt 로 합성된 효과색 기준.
 */
const LINE_DIRS: ReadonlyArray<[number, number]> = [
  [0, 1],
  [1, 0],
  [1, 1],
  [1, -1],
];

export function hasThreeInLine(
  cells: BoardGrid,
  center: { r: number; c: number },
  topColor: CubeColor,
  outsideColor: CubeColor,
  playerColorAt: (r: number, c: number) => CubeColor | null,
): boolean {
  const size = cells.length;
  const colorAt = (r: number, c: number): CellColor => {
    if (!inBounds(size, r, c)) return outsideColor;
    const pc = playerColorAt(r, c);
    return pc ?? cells[r][c];
  };
  // 중심 셀에는 실제로 내 큐브가 있으므로 topColor 를 사용.
  const centerColor: CellColor = topColor;

  for (const [dr, dc] of LINE_DIRS) {
    // 중심 위치를 포함해 3개 연속 — 양 방향 조합 (offset -2, -1, 0 / -1, 0, 1 / 0, 1, 2)
    for (let offset = -2; offset <= 0; offset++) {
      const triple: CellColor[] = [];
      for (let k = 0; k < 3; k++) {
        const r = center.r + dr * (offset + k);
        const c = center.c + dc * (offset + k);
        triple.push(r === center.r && c === center.c ? centerColor : colorAt(r, c));
      }
      if (triple.every((t) => t === centerColor)) return true;
    }
  }
  return false;
}

/** 3x3 내 특정 색 개수. */
export function countColorIn3x3(
  cells: BoardGrid,
  center: { r: number; c: number },
  color: CubeColor,
  outsideColor: CubeColor,
  playerColorAt: (r: number, c: number) => CubeColor | null,
): number {
  const neigh = neighborhood3x3(cells, center, outsideColor, playerColorAt);
  return neigh.filter((n) => n.color === color).length;
}

/** 3x3 내에서 나타나는 색 목록 (중복 제거). goal 은 제외. */
export function uniqueColorsIn3x3(
  cells: BoardGrid,
  center: { r: number; c: number },
  outsideColor: CubeColor,
  playerColorAt: (r: number, c: number) => CubeColor | null,
): CubeColor[] {
  const neigh = neighborhood3x3(cells, center, outsideColor, playerColorAt);
  const set = new Set<CubeColor>();
  for (const n of neigh) {
    if (n.color !== "goal") set.add(n.color);
  }
  return Array.from(set);
}
