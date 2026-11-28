import { Orient, WallKey, wallKey } from "./types";

export function canPlaceWall(
  size: number,
  walls: Set<WallKey>,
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

export function allAvailableWalls(
  size: number,
  walls: Set<WallKey>,
): Array<{ orient: Orient; r: number; c: number }> {
  const out: Array<{ orient: Orient; r: number; c: number }> = [];
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size; c++) {
      if (!walls.has(wallKey("h", r, c))) out.push({ orient: "h", r, c });
    }
  }
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size - 1; c++) {
      if (!walls.has(wallKey("v", r, c))) out.push({ orient: "v", r, c });
    }
  }
  return out;
}

export function pickRandomWall(
  size: number,
  walls: Set<WallKey>,
  rng: () => number = Math.random,
): { orient: Orient; r: number; c: number } | null {
  const all = allAvailableWalls(size, walls);
  if (all.length === 0) return null;
  return all[Math.floor(rng() * all.length)];
}
