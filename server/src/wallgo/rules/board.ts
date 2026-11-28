import { DIRS, Orient, Point, WallKey, cellKey, wallKey } from "./types";

export function inBounds(size: number, r: number, c: number): boolean {
  return r >= 0 && r < size && c >= 0 && c < size;
}

/** 직교 4방향 — 영역(연결성) 판정 전용. 대각선으로 영역이 합쳐지면 보드가 왜곡된다. */
export const DIRS_ORTHO: ReadonlyArray<Point> = DIRS;

/** 이동용 8방향(직교 + 대각선). 1칸 이동 규칙. */
export const DIRS_ALL: ReadonlyArray<Point> = [
  ...DIRS,
  { r: -1, c: -1 },
  { r: -1, c: 1 },
  { r: 1, c: -1 },
  { r: 1, c: 1 },
];

/**
 * from → to 1칸 이동(직교 또는 대각선)이 벽으로 차단되는지.
 *   - 직교: 공유 edge에 벽이 있으면 차단.
 *   - 대각선: L자 두 경로 중 적어도 한 쪽이 뚫려 있어야 통과(= 두 경로 모두 막혀야 차단).
 *     (Quoridor류 보드게임의 자연스러운 규칙. 더 엄격한 변형을 원하면 `&&` → `||`로 변경.)
 */
export function edgeBlocked(
  walls: Set<WallKey>,
  from: Point,
  to: Point,
): boolean {
  const dr = to.r - from.r;
  const dc = to.c - from.c;
  const adr = Math.abs(dr);
  const adc = Math.abs(dc);

  if (adr + adc === 1) {
    if (dr === 1) return walls.has(wallKey("h", from.r, from.c));
    if (dr === -1) return walls.has(wallKey("h", to.r, from.c));
    if (dc === 1) return walls.has(wallKey("v", from.r, from.c));
    return walls.has(wallKey("v", from.r, to.c));
  }

  if (adr === 1 && adc === 1) {
    // 수직 먼저 경로: from → (to.r, from.c) → to
    const path1 =
      walls.has(wallKey("h", Math.min(from.r, to.r), from.c)) ||
      walls.has(wallKey("v", to.r, Math.min(from.c, to.c)));
    // 수평 먼저 경로: from → (from.r, to.c) → to
    const path2 =
      walls.has(wallKey("v", from.r, Math.min(from.c, to.c))) ||
      walls.has(wallKey("h", Math.min(from.r, to.r), to.c));
    return path1 && path2;
  }

  return true;
}

export function occupiedSet(pieces: ReadonlyArray<Point>): Set<string> {
  const s = new Set<string>();
  for (const p of pieces) s.add(cellKey(p.r, p.c));
  return s;
}

/** 말 종류. 이동 규칙이 다르다. */
export type PieceKind = "circle" | "square";

/**
 * 이동 모드:
 *   step — 단계마다 방향을 바꿀 수 있음(BFS). 원형 말처럼 1칸만 이동하면 의미 차이가 없다.
 *   line — 한 방향으로 직선 연속 이동(체스의 룩). 중간에 방향 전환 불가 → 사각형이 L자로
 *          대각선 칸에 도달하는 것을 차단한다.
 */
export type MoveSpec = {
  mode: "step" | "line";
  dirs: ReadonlyArray<Point>;
  range: number;
};

/**
 * 말 종류별 이동 규격.
 *   circle: 8방향 1칸(대각선 포함)
 *   square: 상하좌우 2칸, 한 방향 직선만 — 중간 칸의 벽/장애물이 통과를 막는다.
 */
export const MOVE_SPEC: Record<PieceKind, MoveSpec> = {
  circle: { mode: "step", dirs: DIRS_ALL, range: 1 },
  square: { mode: "line", dirs: DIRS_ORTHO, range: 2 },
};

export { DIRS, Orient, Point, WallKey, cellKey, wallKey };
