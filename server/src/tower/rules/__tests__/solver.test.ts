import { describe, expect, it } from "vitest";
import type { Block } from "../blocks";
import { solvePuzzle } from "../solver";

function d(id: number, v: number): Block {
  return { id, kind: "digit", value: v };
}
function o(id: number, op: "+" | "-" | "*" | "/", v: number): Block {
  return { id, kind: "op", op, value: v };
}

describe("solvePuzzle — 기본 케이스", () => {
  it("이미 정답 상태 → 0 move", () => {
    // 타워 0 에 [d7, +3] = 10, target = 10
    const blocks = [d(0, 7), o(1, "+", 3)];
    const r = solvePuzzle({
      blocks,
      initialPlacement: [[0, 1], []],
      target: 10,
    });
    expect(r?.optimalMoves).toBe(0);
  });

  it("1회 move 로 해결", () => {
    // 타워 0: [d7], 타워 1: [+3]
    // 타워 1 → 타워 0 이동하면 [d7, +3] = 10
    const blocks = [d(0, 7), o(1, "+", 3)];
    const r = solvePuzzle({
      blocks,
      initialPlacement: [[0], [1]],
      target: 10,
    });
    expect(r?.optimalMoves).toBe(1);
  });

  it("2회 move 로 해결 (우선순위: + < ×)", () => {
    // 타워 0: [d7], 타워 1: [+3], 타워 2: [*2]
    // 모두 타워 0 으로 모으면 [d7, +3, *2] = 7 + 3×2 = 13
    const blocks = [d(0, 7), o(1, "+", 3), o(2, "*", 2)];
    const r = solvePuzzle({
      blocks,
      initialPlacement: [[0], [1], [2]],
      target: 13,
    });
    expect(r).not.toBeNull();
    expect(r!.optimalMoves).toBeLessThanOrEqual(2);
  });

  it("flip 이 필요한 상황 — BFS 가 찾아냄", () => {
    // 타워 0: [d7, +3] = 10
    // 타워 1: []
    // 블록을 뒤집어서 [d7, +3] 로 만들 필요는 없음 (이미 그 상태). 다른 상황:
    // 타워 0: [+3, d7] → 이건 invalid structure
    // flip (0,0)(0,1) 하면 [d7, +3] → valid.
    // 이걸 발견해야 함.
    const blocks = [d(0, 7), o(1, "+", 3)];
    const r = solvePuzzle({
      blocks,
      initialPlacement: [[1, 0], []],
      target: 10,
    });
    expect(r?.optimalMoves).toBe(1); // flip 1회
  });
});

describe("solvePuzzle — 풀리지 않는 경우", () => {
  it("target 이 도달 불가면 null (혹은 매우 오래 걸림, 깊이 cap 걸림)", () => {
    // d0, +1 만 있는데 target 999
    const blocks = [d(0, 0), o(1, "+", 1)];
    const r = solvePuzzle({
      blocks,
      initialPlacement: [[0, 1], []],
      target: 999,
    });
    // 깊이 cap 까지 못 찾으면 null
    expect(r).toBeNull();
  });
});
