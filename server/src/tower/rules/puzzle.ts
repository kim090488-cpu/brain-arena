/**
 * Tower of Equations — 문제 자동 생성 (pure, seed 기반 결정적).
 *
 * 생성 전략:
 *   1) 숫자 블록 1 + 연산 블록 (N-1) 를 PRNG 로 생성.
 *   2) 그대로 [digit, op, op, ...] 순서로 평가 → target 결정.
 *   3) 블록들을 섞어 타워들에 분산 배치.
 *   4) target 이 평가 가능 & 적정 범위(±1000) 내면 채택, 아니면 재생성.
 *
 * 이로써 "하나 이상의 해가 존재" 를 보장한다. optimal_moves 계산은 solver.ts.
 */

import type { Block, Operator } from "./blocks";
import { ALL_OPS } from "./blocks";
import { evaluateFormula } from "./evaluate";

export type DifficultySpec = {
  blockCount: number;
  towersCount: number;
  towerHeightMax: number;
  allowedOps: ReadonlyArray<Operator>;
};

export type GeneratedPuzzle = {
  blocks: Block[];
  initialPlacement: number[][]; // towers[tower][index] = blockId (위→아래)
  target: number;
  solutionOrder: number[]; // 정답 중 하나(block ID 순서) — solver 힌트/디버깅용
};

/** mulberry32 PRNG — 다른 게임들과 동일 패턴. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TARGET_ABS_MAX = 1000;

export type GenerateOptions = {
  seed: number;
  spec: DifficultySpec;
  maxRetries?: number;
};

export function generatePuzzle(opts: GenerateOptions): GeneratedPuzzle | null {
  const retries = opts.maxRetries ?? 60;
  for (let attempt = 0; attempt < retries; attempt++) {
    const rng = mulberry32(opts.seed + attempt * 0x9e3779b1);
    const candidate = tryGenerate(rng, opts.spec);
    if (candidate) return candidate;
  }
  return null;
}

function tryGenerate(rng: () => number, spec: DifficultySpec): GeneratedPuzzle | null {
  const N = spec.blockCount;
  if (N < 2) return null;

  // 1) 숫자/연산 블록 생성
  const blocks: Block[] = [];
  blocks.push({ id: 0, kind: "digit", value: randInt(rng, 0, 9) });
  for (let i = 1; i < N; i++) {
    const op = pickOne(rng, spec.allowedOps);
    let v = randInt(rng, 0, 9);
    // 나눗셈 0, mod 0 은 생성 시점에 애초에 피하는 게 재시도 줄어듦
    if ((op === "/" || op === "%") && v === 0) v = randInt(rng, 1, 9);
    blocks.push({ id: i, kind: "op", op, value: v });
  }

  // 2) target 평가 (원본 순서)
  const evalResult = evaluateFormula(blocks);
  if (!evalResult.ok) return null;
  const target = Number(evalResult.value);
  if (!Number.isFinite(target)) return null;
  if (Math.abs(target) > TARGET_ABS_MAX) return null;

  // 3) 블록을 랜덤 분산 배치 (각 타워 height <= towerHeightMax 보장)
  const towers: number[][] = Array.from({ length: spec.towersCount }, () => []);
  const shuffled = [...blocks].map((b) => b.id);
  shuffle(rng, shuffled);
  for (const id of shuffled) {
    // 가장 "덜 찬" 타워 중 랜덤
    const minHeight = Math.min(...towers.map((t) => t.length));
    const candIdx = towers
      .map((t, i) => ({ t, i }))
      .filter((o) => o.t.length === minHeight && o.t.length < spec.towerHeightMax)
      .map((o) => o.i);
    if (candIdx.length === 0) return null;
    const pick = candIdx[Math.floor(rng() * candIdx.length)];
    towers[pick].push(id);
  }

  // 초기 배치는 shuffled 순서라 digit 블록이 아무 위치에 올 수 있다.
  // 플레이어가 어느 타워든 "정답 타워" 로 선택할 수 있으므로 OK.
  // 단, 초기 상태에서 어떤 타워도 "유효 수식" 이 되지 않도록 하면 더 좋음 (너무 쉬운 문제 배제).
  // 간단한 필터: 모든 타워에 대해 "digit 하나만, op 하나만" 처럼 자명한 단일 수식이면 리젝.
  if (isTrivial(blocks, towers, target)) return null;

  return {
    blocks,
    initialPlacement: towers,
    target,
    solutionOrder: blocks.map((b) => b.id),
  };
}

function isTrivial(blocks: Block[], towers: number[][], target: number): boolean {
  // 타워 중 하나가 이미 target 과 일치하는 유효 수식이면 자명.
  const byId = new Map(blocks.map((b) => [b.id, b]));
  for (const tw of towers) {
    const bl = tw.map((id) => byId.get(id)!);
    const r = evaluateFormula(bl);
    if (r.ok && Number(r.value) === target) return true;
  }
  return false;
}

function randInt(rng: () => number, lo: number, hi: number): number {
  return lo + Math.floor(rng() * (hi - lo + 1));
}

function pickOne<T>(rng: () => number, arr: ReadonlyArray<T>): T {
  return arr[Math.floor(rng() * arr.length)];
}

function shuffle<T>(rng: () => number, arr: T[]): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

export const DIFFICULTY_SPECS: Record<"easy" | "normal" | "hard" | "expert", DifficultySpec> = {
  easy: {
    blockCount: 5,
    towersCount: 3,
    towerHeightMax: 5,
    allowedOps: ["+", "-", "*", "/"] as ReadonlyArray<Operator>,
  },
  normal: {
    blockCount: 6,
    towersCount: 4,
    towerHeightMax: 6,
    allowedOps: ["+", "-", "*", "/"] as ReadonlyArray<Operator>,
  },
  hard: {
    blockCount: 8,
    towersCount: 5,
    towerHeightMax: 8,
    allowedOps: ["+", "-", "*", "/"] as ReadonlyArray<Operator>,
  },
  expert: {
    blockCount: 10,
    towersCount: 6,
    towerHeightMax: 10,
    allowedOps: ALL_OPS,
  },
};
