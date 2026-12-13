import { describe, expect, it } from "vitest";
import {
  applyFlip,
  applyMove,
  canFlip,
  canMove,
  isValidFormulaStructure,
  makeBoard,
  towerBlocks,
  type Block,
} from "../blocks";

function mkDigit(id: number, v: number): Block {
  return { id, kind: "digit", value: v };
}
function mkOp(id: number, op: "+" | "-" | "*" | "/", v: number): Block {
  return { id, kind: "op", op, value: v };
}

describe("canMove / applyMove", () => {
  it("빈 타워에서 이동 불가", () => {
    const board = makeBoard([mkDigit(1, 7)], [[1], []]);
    expect(canMove(board, 1, 0)).toBe(false);
  });

  it("같은 타워로 이동 불가", () => {
    const board = makeBoard([mkDigit(1, 7)], [[1], []]);
    expect(canMove(board, 0, 0)).toBe(false);
  });

  it("범위 밖 타워 이동 불가", () => {
    const board = makeBoard([mkDigit(1, 7)], [[1], []]);
    expect(canMove(board, 0, 5)).toBe(false);
    expect(canMove(board, -1, 0)).toBe(false);
  });

  it("맨 위 블록만 이동", () => {
    const blocks = [mkDigit(1, 7), mkOp(2, "+", 3), mkDigit(3, 5)];
    const board = makeBoard(blocks, [[1, 2], [3]]);
    const next = applyMove(board, 0, 1);
    // 타워 0 맨 위(1)가 타워 1 맨 위로
    expect(next.towers[0]).toEqual([2]);
    expect(next.towers[1]).toEqual([1, 3]);
  });

  it("원본 board 는 불변", () => {
    const board = makeBoard([mkDigit(1, 7), mkDigit(2, 5)], [[1, 2], []]);
    applyMove(board, 0, 1);
    expect(board.towers[0]).toEqual([1, 2]);
    expect(board.towers[1]).toEqual([]);
  });
});

describe("canFlip / applyFlip", () => {
  it("좌표 1개면 뒤집기 불가", () => {
    const board = makeBoard([mkDigit(1, 7), mkDigit(2, 5)], [[1, 2], []]);
    expect(canFlip(board, [{ tower: 0, index: 0 }])).toBe(false);
  });

  it("중복 좌표 금지", () => {
    const board = makeBoard([mkDigit(1, 7), mkDigit(2, 5)], [[1, 2], []]);
    expect(
      canFlip(board, [
        { tower: 0, index: 0 },
        { tower: 0, index: 0 },
      ]),
    ).toBe(false);
  });

  it("범위 밖 좌표 금지", () => {
    const board = makeBoard([mkDigit(1, 7), mkDigit(2, 5)], [[1, 2], []]);
    expect(
      canFlip(board, [
        { tower: 0, index: 0 },
        { tower: 0, index: 5 },
      ]),
    ).toBe(false);
  });

  it("단일 타워 내 역순 재배치", () => {
    // 타워 0: [1, 2, 3] (위→아래)
    const blocks = [mkDigit(1, 7), mkOp(2, "+", 3), mkOp(3, "*", 5)];
    const board = makeBoard(blocks, [[1, 2, 3], []]);
    const flipped = applyFlip(board, [
      { tower: 0, index: 1 },
      { tower: 0, index: 2 },
    ]);
    // 좌표 (0,1), (0,2) 의 블록 ID [2, 3] → 역순 [3, 2]
    expect(flipped.towers[0]).toEqual([1, 3, 2]);
  });

  it("여러 타워에 걸친 뒤집기는 거부", () => {
    const blocks = [
      mkDigit(1, 7),
      mkOp(2, "+", 3),
      mkOp(3, "*", 5),
      mkOp(4, "-", 2),
    ];
    const board = makeBoard(blocks, [[1, 2], [3, 4]]);
    expect(
      canFlip(board, [
        { tower: 0, index: 1 },
        { tower: 1, index: 0 },
      ]),
    ).toBe(false);
  });

  it("연속되지 않은 index 는 거부 (hole 금지)", () => {
    const blocks = [mkDigit(1, 7), mkOp(2, "+", 3), mkOp(3, "*", 5)];
    const board = makeBoard(blocks, [[1, 2, 3], []]);
    expect(
      canFlip(board, [
        { tower: 0, index: 0 },
        { tower: 0, index: 2 },
      ]),
    ).toBe(false);
  });

  it("선택 순서가 임의여도 결과는 같음 (index 기준 반전)", () => {
    const blocks = [mkDigit(1, 7), mkOp(2, "+", 3), mkOp(3, "*", 5)];
    const board = makeBoard(blocks, [[1, 2, 3], []]);
    const ordered = applyFlip(board, [
      { tower: 0, index: 0 },
      { tower: 0, index: 1 },
      { tower: 0, index: 2 },
    ]);
    const shuffled = applyFlip(board, [
      { tower: 0, index: 2 },
      { tower: 0, index: 0 },
      { tower: 0, index: 1 },
    ]);
    expect(ordered.towers[0]).toEqual([3, 2, 1]); // 상하 반전
    expect(shuffled.towers[0]).toEqual([3, 2, 1]);
  });

  it("같은 좌표 두 번 뒤집기 → 원상복구", () => {
    const blocks = [mkDigit(1, 7), mkOp(2, "+", 3), mkOp(3, "*", 5)];
    const board = makeBoard(blocks, [[1, 2, 3], []]);
    const coords = [
      { tower: 0, index: 0 },
      { tower: 0, index: 1 },
      { tower: 0, index: 2 },
    ];
    const once = applyFlip(board, coords);
    const twice = applyFlip(once, coords);
    expect(twice.towers[0]).toEqual([1, 2, 3]);
  });
});

describe("towerBlocks / isValidFormulaStructure", () => {
  it("유효 구조: digit + op*", () => {
    const blocks = [mkDigit(1, 7), mkOp(2, "+", 3), mkOp(3, "*", 5)];
    const board = makeBoard(blocks, [[1, 2, 3]]);
    const list = towerBlocks(board, 0);
    expect(isValidFormulaStructure(list)).toBe(true);
  });

  it("빈 타워는 무효", () => {
    const board = makeBoard([], [[]]);
    expect(isValidFormulaStructure(towerBlocks(board, 0))).toBe(false);
  });

  it("op 로 시작하면 무효", () => {
    const blocks = [mkOp(1, "+", 3), mkDigit(2, 7)];
    const board = makeBoard(blocks, [[1, 2]]);
    expect(isValidFormulaStructure(towerBlocks(board, 0))).toBe(false);
  });

  it("중간에 digit 이 또 나오면 무효", () => {
    const blocks = [mkDigit(1, 7), mkOp(2, "+", 3), mkDigit(3, 5)];
    const board = makeBoard(blocks, [[1, 2, 3]]);
    expect(isValidFormulaStructure(towerBlocks(board, 0))).toBe(false);
  });
});
