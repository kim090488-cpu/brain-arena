import { DIRS_ORTHO, Point, WallKey, cellKey, inBounds, edgeBlocked } from "./board";

export type Region = {
  id: number;
  cells: Point[];
  /** 해당 영역에 포함된 말들의 playerIndex 집합. 비어있으면 중립. */
  owners: Set<number>;
};

/**
 * 벽을 기준으로 보드를 connected component로 분할.
 *   - 각 셀을 flood-fill, 벽이 없는 edge로만 전파.
 *   - 각 영역에 포함된 말들의 playerIndex를 수집.
 */
export function computeRegions(
  size: number,
  walls: Set<WallKey>,
  piecesAtCell: ReadonlyMap<string, number>,
): Region[] {
  const compId = new Int32Array(size * size).fill(-1);
  const regions: Region[] = [];

  for (let r0 = 0; r0 < size; r0++) {
    for (let c0 = 0; c0 < size; c0++) {
      const start = r0 * size + c0;
      if (compId[start] !== -1) continue;
      const id = regions.length;
      const cells: Point[] = [];
      const owners = new Set<number>();
      const queue: Point[] = [{ r: r0, c: c0 }];
      compId[start] = id;
      while (queue.length > 0) {
        const p = queue.shift()!;
        cells.push(p);
        const owner = piecesAtCell.get(cellKey(p.r, p.c));
        if (owner !== undefined) owners.add(owner);
        for (const dir of DIRS_ORTHO) {
          const np: Point = { r: p.r + dir.r, c: p.c + dir.c };
          if (!inBounds(size, np.r, np.c)) continue;
          const nIdx = np.r * size + np.c;
          if (compId[nIdx] !== -1) continue;
          if (edgeBlocked(walls, p, np)) continue;
          compId[nIdx] = id;
          queue.push(np);
        }
      }
      regions.push({ id, cells, owners });
    }
  }
  return regions;
}

/**
 * area_rule = 'own_only' : 한 색만 있는 영역의 cells.length를 그 소유자에게.
 * 혼합 영역(2색 이상) 또는 중립(0색)은 0점.
 */
export function scoreRegions(regions: ReadonlyArray<Region>): Map<number, number> {
  const scores = new Map<number, number>();
  for (const r of regions) {
    if (r.owners.size !== 1) continue;
    const [owner] = r.owners;
    scores.set(owner, (scores.get(owner) ?? 0) + r.cells.length);
  }
  return scores;
}

/** 종료 조건: 혼합 영역이 하나도 없음(= 모든 영역이 단색 또는 중립). */
export function isTerminal(regions: ReadonlyArray<Region>): boolean {
  for (const r of regions) if (r.owners.size >= 2) return false;
  return true;
}
