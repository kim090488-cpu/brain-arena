/**
 * 과녁 생성기.
 *
 * 과녁 구조 (바깥 → 중앙):
 *   ring 0 = white  (1pt, 12칸)
 *   ring 1 = black  (2pt, 10칸)
 *   ring 2 = blue   (3pt,  8칸)
 *   ring 3 = red    (4pt,  6칸)
 *   ring 4 = yellow (5pt,  4칸)
 *
 * 타깃 숫자는 각 링별로 큐레이션된 "안전한" 풀에서 PRNG(mulberry32 + seed)로 샘플.
 *   큐레이션 기준: 1~6 중 어떤 4-장 조합(중복 허용)으로든 적어도 하나로 만들 수 있는 수.
 *   (test/reachability.test.ts 가 이 풀을 검증한다.)
 */

export const RING_SIZES: ReadonlyArray<number> = [12, 10, 8, 6, 4];
export const RING_POINTS: ReadonlyArray<number> = [1, 2, 3, 4, 5];
export const RING_NAMES: ReadonlyArray<string> = ["white", "black", "blue", "red", "yellow"];
export const RING_COUNT = RING_SIZES.length;

export type RingColor = "white" | "black" | "blue" | "red" | "yellow";

/**
 * 각 링의 후보 풀. 바깥 → 중앙 순.
 * 모든 수는 1~6 4-multiset 중 하나로 만들 수 있어야 한다(test에서 보장).
 */
export const RING_POOLS: ReadonlyArray<ReadonlyArray<number>> = [
  // white (바깥)
  [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30],
  // black
  [20, 24, 25, 27, 28, 30, 32, 35, 36, 40, 42, 45, 48, 49, 50, 54, 56, 60, 63, 64],
  // blue
  [40, 48, 54, 60, 64, 70, 72, 80, 81, 90, 96, 100, 108, 120, 125, 128, 144],
  // red
  [100, 120, 125, 128, 144, 150, 180, 200, 216, 240, 250, 288, 300, 360, 400, 432, 500],
  // yellow (중앙)
  [360, 432, 500, 576, 625, 720, 729, 1000, 1024],
];

function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type TargetCell = {
  ring: number;
  index: number;
  value: number;
};

export type TargetBoard = {
  seed: number;
  cells: TargetCell[]; // length = sum(RING_SIZES) = 40
};

/**
 * 각 링별로 중복 없이 샘플링.
 * 인접 칸은 가능하면 큰 값/작은 값이 섞이게 섞음.
 */
export function generateBoard(seed: number): TargetBoard {
  const rng = mulberry32(seed);
  const cells: TargetCell[] = [];

  for (let r = 0; r < RING_COUNT; r++) {
    const pool = [...RING_POOLS[r]];
    const size = RING_SIZES[r];
    // Fisher-Yates
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const picked = pool.slice(0, size);
    if (picked.length < size) {
      // 안전장치: 풀이 모자라면 rotate로 채움 (이론상 발생 X)
      while (picked.length < size) picked.push(pool[picked.length % pool.length] ?? pool[0]);
    }
    for (let i = 0; i < size; i++) {
      cells.push({ ring: r, index: i, value: picked[i] });
    }
  }

  return { seed, cells };
}

export function cellByRingIndex(board: TargetBoard, ring: number, index: number): TargetCell | null {
  return (
    board.cells.find((c) => c.ring === ring && c.index === index) ?? null
  );
}
