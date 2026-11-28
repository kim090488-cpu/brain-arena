/**
 * 언노운 큐브 회전 엔진.
 *
 * 큐브 6면 색 — 데블스플랜 S2 데스룸 원작 기반.
 * 실제 주사위처럼 대면쌍 유지:
 *   top ↔ bottom
 *   north ↔ south
 *   east ↔ west
 *
 * 표준 매핑 (게임 시작 시 모든 플레이어 동일):
 *   top    = white
 *   bottom = purple
 *   north  = red
 *   south  = yellow
 *   east   = blue
 *   west   = green
 *
 * 추방 등으로 "유지" 하는 것은 이 전체 orientation 을 그대로 보존한다.
 */

export type CubeColor = "red" | "yellow" | "blue" | "green" | "purple" | "white";
export type Direction = "up" | "down" | "left" | "right";

export type Cube = {
  top: CubeColor;
  bottom: CubeColor;
  north: CubeColor;
  south: CubeColor;
  east: CubeColor;
  west: CubeColor;
};

/** 표준 초기 큐브. 모든 플레이어 공통. */
export function initialCube(): Cube {
  return {
    top: "white",
    bottom: "purple",
    north: "red",
    south: "yellow",
    east: "blue",
    west: "green",
  };
}

/**
 * 한 방향으로 한 칸 굴린다.
 *
 * 좌표 규약:
 *   보드 좌표 (r, c). up = r-1, down = r+1, left = c-1, right = c+1.
 *   north = r 감소 방향 (up), south = r 증가 방향 (down).
 *   east = c 증가 방향 (right), west = c 감소 방향 (left).
 *
 * right 로 굴리면 큐브가 오른쪽으로 쓰러진다:
 *   새 top ← 이전 west
 *   새 east ← 이전 top
 *   새 bottom ← 이전 east
 *   새 west ← 이전 bottom
 *   (north/south 는 축이라 유지)
 *
 * left 로 굴리면 반대:
 *   새 top ← 이전 east
 *   새 west ← 이전 top
 *   새 bottom ← 이전 west
 *   새 east ← 이전 bottom
 *
 * down 으로 굴리면 (r+1, south 방향):
 *   새 top ← 이전 north
 *   새 south ← 이전 top
 *   새 bottom ← 이전 south
 *   새 north ← 이전 bottom
 *
 * up 으로 굴리면 반대:
 *   새 top ← 이전 south
 *   새 north ← 이전 top
 *   새 bottom ← 이전 north
 *   새 south ← 이전 bottom
 */
export function rollCube(c: Cube, dir: Direction): Cube {
  switch (dir) {
    case "right":
      return { top: c.west, east: c.top, bottom: c.east, west: c.bottom, north: c.north, south: c.south };
    case "left":
      return { top: c.east, west: c.top, bottom: c.west, east: c.bottom, north: c.north, south: c.south };
    case "down":
      return { top: c.north, south: c.top, bottom: c.south, north: c.bottom, east: c.east, west: c.west };
    case "up":
      return { top: c.south, north: c.top, bottom: c.north, south: c.bottom, east: c.east, west: c.west };
  }
}

/** 큐브 6면 색 집합 유효성 — 중복 없는 6색이어야 함. */
export function validateCube(c: Cube): boolean {
  const faces = [c.top, c.bottom, c.north, c.south, c.east, c.west];
  const uniq = new Set(faces);
  if (uniq.size !== 6) return false;
  // 대면쌍 체크
  const PAIRS: Array<[CubeColor, CubeColor]> = [
    ["red", "yellow"],
    ["blue", "green"],
    ["purple", "white"],
  ];
  for (const [a, b] of PAIRS) {
    const pair = pairOf(c, a);
    if (pair !== b) return false;
  }
  return true;
}

function pairOf(c: Cube, color: CubeColor): CubeColor | null {
  if (c.top === color) return c.bottom;
  if (c.bottom === color) return c.top;
  if (c.north === color) return c.south;
  if (c.south === color) return c.north;
  if (c.east === color) return c.west;
  if (c.west === color) return c.east;
  return null;
}
