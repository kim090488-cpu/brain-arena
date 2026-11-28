/**
 * 벽바둑 클라이언트 측 보조 로직.
 * 서버가 권위 있는 검증을 수행하지만, UX(이동가능 셀 하이라이트 등)을 위해
 * 같은 규칙을 클라이언트에도 두어 부정확한 클릭을 서버 왕복 없이 거른다.
 */

export type Orient = "h" | "v";
export type Point = { r: number; c: number };

const DIRS_ORTHO: ReadonlyArray<Point> = [
  { r: -1, c: 0 },
  { r: 1, c: 0 },
  { r: 0, c: -1 },
  { r: 0, c: 1 },
];

const DIRS_ALL: ReadonlyArray<Point> = [
  ...DIRS_ORTHO,
  { r: -1, c: -1 },
  { r: -1, c: 1 },
  { r: 1, c: -1 },
  { r: 1, c: 1 },
];

export type PieceKind = "circle" | "square";

export type MoveSpec = {
  mode: "step" | "line";
  dirs: ReadonlyArray<Point>;
  range: number;
};

export const MOVE_SPEC: Record<PieceKind, MoveSpec> = {
  circle: { mode: "step", dirs: DIRS_ALL, range: 1 },
  square: { mode: "line", dirs: DIRS_ORTHO, range: 2 },
};

export const PIECE_KIND_LABEL: Record<PieceKind, string> = {
  circle: "원형",
  square: "사각형",
};

export function cellKey(r: number, c: number): string {
  return `${r}:${c}`;
}

export function wallKey(orient: Orient, r: number, c: number): string {
  return `${orient}:${r}:${c}`;
}

export function inBounds(size: number, r: number, c: number): boolean {
  return r >= 0 && r < size && c >= 0 && c < size;
}

/**
 * 1칸 이동(직교/대각선)이 벽에 차단되는지.
 * 서버 board.ts의 edgeBlocked와 규칙이 일치해야 한다.
 */
export function edgeBlocked(
  walls: ReadonlySet<string>,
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
    const path1 =
      walls.has(wallKey("h", Math.min(from.r, to.r), from.c)) ||
      walls.has(wallKey("v", to.r, Math.min(from.c, to.c)));
    const path2 =
      walls.has(wallKey("v", from.r, Math.min(from.c, to.c))) ||
      walls.has(wallKey("h", Math.min(from.r, to.r), to.c));
    return path1 && path2;
  }

  return true;
}

export function reachableCells(
  size: number,
  walls: ReadonlySet<string>,
  occupied: ReadonlySet<string>,
  from: Point,
  spec: MoveSpec,
): Point[] {
  if (spec.mode === "line") {
    const out: Point[] = [];
    const seen = new Set<string>();
    for (const dir of spec.dirs) {
      let cur = from;
      for (let step = 1; step <= spec.range; step++) {
        const nxt: Point = { r: cur.r + dir.r, c: cur.c + dir.c };
        if (!inBounds(size, nxt.r, nxt.c)) break;
        if (edgeBlocked(walls, cur, nxt)) break;
        const nk = cellKey(nxt.r, nxt.c);
        if (occupied.has(nk)) break;
        if (!seen.has(nk)) {
          seen.add(nk);
          out.push(nxt);
        }
        cur = nxt;
      }
    }
    return out;
  }

  const visited = new Set<string>();
  visited.add(cellKey(from.r, from.c));
  const queue: Array<{ p: Point; d: number }> = [{ p: from, d: 0 }];
  const out: Point[] = [];

  while (queue.length > 0) {
    const { p, d } = queue.shift()!;
    if (d === spec.range) continue;
    for (const dir of spec.dirs) {
      const np: Point = { r: p.r + dir.r, c: p.c + dir.c };
      if (!inBounds(size, np.r, np.c)) continue;
      const nk = cellKey(np.r, np.c);
      if (visited.has(nk)) continue;
      if (edgeBlocked(walls, p, np)) continue;
      if (occupied.has(nk)) continue;
      visited.add(nk);
      out.push(np);
      queue.push({ p: np, d: d + 1 });
    }
  }
  return out;
}

export function canPlaceWall(
  size: number,
  walls: ReadonlySet<string>,
  orient: Orient,
  r: number,
  c: number,
): boolean {
  if (orient === "h") {
    if (r < 0 || r >= size - 1 || c < 0 || c >= size) return false;
  } else {
    if (r < 0 || r >= size || c < 0 || c >= size - 1) return false;
  }
  return !walls.has(wallKey(orient, r, c));
}

export const PLAYER_COLORS: Array<{
  name: string;
  piece: string;
  wall: string;
  bg: string;
  text: string;
}> = [
  { name: "파랑", piece: "#3b82f6", wall: "#60a5fa", bg: "bg-blue-500/10", text: "text-blue-300" },
  { name: "빨강", piece: "#ef4444", wall: "#f87171", bg: "bg-red-500/10", text: "text-red-300" },
  { name: "노랑", piece: "#eab308", wall: "#facc15", bg: "bg-amber-500/10", text: "text-amber-300" },
  { name: "초록", piece: "#22c55e", wall: "#4ade80", bg: "bg-green-500/10", text: "text-green-300" },
];
