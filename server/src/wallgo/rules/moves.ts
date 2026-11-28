import {
  MoveSpec,
  Point,
  WallKey,
  cellKey,
  edgeBlocked,
  inBounds,
} from "./board";

/**
 * (from)에서 spec 조건으로 도달 가능한 셀 목록.
 *   - mode='step' : BFS, depth ≤ range. 각 단계마다 방향 전환 가능.
 *   - mode='line' : 각 방향으로 1..range 직선 연속. 중간에 방향 전환 불가 → 사각형이 L자로
 *                   대각선 칸에 가는 것을 차단.
 * 공통:
 *   - 벽으로 막힌 edge는 통과 불가
 *   - 다른 말이 있는 셀은 지나갈 수도, 도착할 수도 없음
 *   - 출발 셀 자신은 결과에 포함하지 않음
 */
export function reachableCells(
  size: number,
  walls: Set<WallKey>,
  occupied: Set<string>,
  from: Point,
  spec: MoveSpec,
): Point[] {
  if (spec.mode === "line") return reachableLine(size, walls, occupied, from, spec);
  return reachableStep(size, walls, occupied, from, spec);
}

function reachableStep(
  size: number,
  walls: Set<WallKey>,
  occupied: Set<string>,
  from: Point,
  spec: MoveSpec,
): Point[] {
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

function reachableLine(
  size: number,
  walls: Set<WallKey>,
  occupied: Set<string>,
  from: Point,
  spec: MoveSpec,
): Point[] {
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

export function pieceCanMove(
  size: number,
  walls: Set<WallKey>,
  occupied: Set<string>,
  from: Point,
  spec: MoveSpec,
): boolean {
  for (const dir of spec.dirs) {
    const np = { r: from.r + dir.r, c: from.c + dir.c };
    if (!inBounds(size, np.r, np.c)) continue;
    if (edgeBlocked(walls, from, np)) continue;
    if (occupied.has(cellKey(np.r, np.c))) continue;
    return true;
  }
  return false;
}

export function pickRandomReachable(
  size: number,
  walls: Set<WallKey>,
  occupied: Set<string>,
  from: Point,
  spec: MoveSpec,
  rng: () => number = Math.random,
): Point | null {
  const all = reachableCells(size, walls, occupied, from, spec);
  if (all.length === 0) return null;
  return all[Math.floor(rng() * all.length)];
}
