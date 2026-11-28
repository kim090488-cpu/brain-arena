/**
 * 큐브 세기 맵 생성기 (서버 복제본).
 * 클라이언트 `web/src/app/(app)/game/[gameId]/cube-count/map.ts`와 동일한 결정적 생성기.
 * 서버는 heightmap/correct 산출을 담당하고, 클라엔 heightmap만 broadcast한다.
 */

export const DEFAULT_TOTAL_STAGES = 10;
export const MAX_STAGE_FOR_DIFFICULTY = 30;

export function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type DifficultyConfig = {
  size: number;
  maxHeight: number;
  emptyRatio: number;
  tallClusterBias: number;
};

export function difficultyFor(stage: number): DifficultyConfig {
  const s = Math.max(1, Math.min(MAX_STAGE_FOR_DIFFICULTY, stage));
  const size = Math.min(8, 3 + Math.floor((s - 1) / 5));
  const maxHeight = Math.min(8, 3 + Math.floor((s - 1) / 5));
  const emptyRatio = Math.min(0.35, (s - 1) * 0.015);
  const tallClusterBias = Math.min(0.6, s * 0.02);
  return { size, maxHeight, emptyRatio, tallClusterBias };
}

export function generateMap(seed: number, stage: number): number[][] {
  const cfg = difficultyFor(stage);
  const rng = mulberry32(seed ^ (stage * 2654435761));
  const map: number[][] = [];
  const c = (cfg.size - 1) / 2;
  const maxDist = Math.max(0.0001, Math.hypot(c, c));

  for (let x = 0; x < cfg.size; x++) {
    const row: number[] = [];
    for (let z = 0; z < cfg.size; z++) {
      if (rng() < cfg.emptyRatio) {
        row.push(0);
        continue;
      }
      const dist = Math.hypot(x - c, z - c);
      const centerWeight = 1 - dist / maxDist;
      const biased =
        rng() * (1 - cfg.tallClusterBias) +
        centerWeight * cfg.tallClusterBias;
      const h = Math.max(1, Math.min(cfg.maxHeight, 1 + Math.floor(biased * cfg.maxHeight)));
      row.push(h);
    }
    map.push(row);
  }
  return map;
}

export function totalCubes(map: number[][]): number {
  let sum = 0;
  for (const row of map) for (const h of row) sum += h;
  return sum;
}

export function flattenMap(map: number[][]): { size: number; flat: number[] } {
  const size = map.length;
  const flat: number[] = [];
  for (let x = 0; x < size; x++) {
    for (let z = 0; z < size; z++) flat.push(map[x][z]);
  }
  return { size, flat };
}

export function makeRandomSeed(): number {
  return ((Date.now() & 0x7fffffff) ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0;
}

export function lockSecondsFor(stage: number): number {
  return Math.min(10, 5 + Math.floor(stage / 5));
}
