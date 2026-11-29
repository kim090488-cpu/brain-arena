/**
 * Tower of Equations — 최소 이동 횟수 솔버 (BFS).
 *
 * 전이:
 *   - move(from, to): 각 타워 쌍
 *   - flip(coords): 한 타워 내 연속 2~3개 (cap). 긴 묶음/여러 타워는 상태 공간 폭발 방지로 제외.
 *
 * 종료: 어느 한 타워가 target 수식(evaluateFormula 결과 == target) 이 되는 상태 도달.
 *
 * 한계:
 *   - 상태 수 > MAX_STATES → null 반환 (문제 폐기)
 *   - 깊이 > MAX_DEPTH → 더 깊이 가지 않음
 *   - flip 범위를 보수적으로 제한 → "진짜 최적" 보다 큰 값이 나올 수도 있음.
 *     이 게임에선 "선언 하한" 으로 쓰므로 안전 측 (과소 선언 유도).
 */

import {
  applyFlip,
  applyMove,
  type Block,
  type BoardState,
  makeBoard,
} from "./blocks";
import { evaluateFormula } from "./evaluate";

const MAX_STATES = 50_000;
const MAX_DEPTH = 15;
const MAX_FLIP_LEN = 3;

export type SolverResult = {
  optimalMoves: number;
  statesExplored: number;
};

export type SolveInput = {
  blocks: Block[];
  initialPlacement: number[][]; // towers[tower][index] = blockId
  target: number;
};

export function solvePuzzle(input: SolveInput): SolverResult | null {
  const initial = makeBoard(input.blocks, input.initialPlacement);

  // 이미 정답 상태?
  if (isGoal(initial, input.blocks, input.target)) {
    return { optimalMoves: 0, statesExplored: 1 };
  }

  const key0 = serialize(initial);
  const visited = new Set<string>();
  visited.add(key0);
  const queue: Array<{ state: BoardState; depth: number }> = [
    { state: initial, depth: 0 },
  ];

  while (queue.length > 0) {
    const { state, depth } = queue.shift()!;
    if (depth >= MAX_DEPTH) continue;

    for (const next of enumerateMoves(state)) {
      const k = serialize(next);
      if (visited.has(k)) continue;
      visited.add(k);
      if (isGoal(next, input.blocks, input.target)) {
        return { optimalMoves: depth + 1, statesExplored: visited.size };
      }
      if (visited.size > MAX_STATES) return null;
      queue.push({ state: next, depth: depth + 1 });
    }

    for (const next of enumerateFlips(state)) {
      const k = serialize(next);
      if (visited.has(k)) continue;
      visited.add(k);
      if (isGoal(next, input.blocks, input.target)) {
        return { optimalMoves: depth + 1, statesExplored: visited.size };
      }
      if (visited.size > MAX_STATES) return null;
      queue.push({ state: next, depth: depth + 1 });
    }
  }
  return null;
}

function isGoal(state: BoardState, blocks: Block[], target: number): boolean {
  const byId = new Map(blocks.map((b) => [b.id, b]));
  for (const tw of state.towers) {
    if (tw.length === 0) continue;
    const list = tw.map((id) => byId.get(id)!);
    const r = evaluateFormula(list);
    if (r.ok && Number(r.value) === target) return true;
  }
  return false;
}

function serialize(state: BoardState): string {
  return state.towers.map((t) => t.join(",")).join("|");
}

function* enumerateMoves(state: BoardState): Generator<BoardState> {
  const n = state.towers.length;
  for (let from = 0; from < n; from++) {
    if (state.towers[from].length === 0) continue;
    for (let to = 0; to < n; to++) {
      if (from === to) continue;
      yield applyMove(state, from, to);
    }
  }
}

function* enumerateFlips(state: BoardState): Generator<BoardState> {
  // 한 타워 내 연속 구간 (길이 2~MAX_FLIP_LEN)
  for (let tw = 0; tw < state.towers.length; tw++) {
    const n = state.towers[tw].length;
    for (let start = 0; start < n; start++) {
      for (let len = 2; len <= Math.min(MAX_FLIP_LEN, n - start); len++) {
        const coords = [];
        for (let k = 0; k < len; k++) {
          coords.push({ tower: tw, index: start + k });
        }
        yield applyFlip(state, coords);
      }
    }
  }
}
