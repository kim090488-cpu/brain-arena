import { describe, expect, it } from "vitest";
import {
  countFives,
  createEmptyBoard,
  validateContiguousTriple,
} from "../board";

// 정사각형 보드 생성. rows 를 그대로 쓰되 col 수를 보장.
const squareBoard = (size: number, rows: string[]): Array<Array<string | null>> => {
  const grid: Array<Array<string | null>> = Array.from({ length: size }, () =>
    Array<string | null>(size).fill(null),
  );
  for (let r = 0; r < Math.min(size, rows.length); r++) {
    const row = rows[r];
    for (let c = 0; c < Math.min(size, row.length); c++) {
      const ch = row[c];
      if (ch !== ".") grid[r][c] = ch;
    }
  }
  return grid;
};

describe("validateContiguousTriple", () => {
  const empty = createEmptyBoard(15);

  it("가로 3연속 OK", () => {
    const r = validateContiguousTriple(
      empty,
      [{ r: 5, c: 3 }, { r: 5, c: 4 }, { r: 5, c: 5 }],
      3,
    );
    expect(r).toEqual({ ok: true });
  });

  it("세로 3연속 OK", () => {
    const r = validateContiguousTriple(
      empty,
      [{ r: 1, c: 7 }, { r: 2, c: 7 }, { r: 3, c: 7 }],
      3,
    );
    expect(r).toEqual({ ok: true });
  });

  it("↘ 대각 OK", () => {
    const r = validateContiguousTriple(
      empty,
      [{ r: 1, c: 1 }, { r: 2, c: 2 }, { r: 3, c: 3 }],
      3,
    );
    expect(r).toEqual({ ok: true });
  });

  it("↙ 대각 OK", () => {
    const r = validateContiguousTriple(
      empty,
      [{ r: 1, c: 5 }, { r: 2, c: 4 }, { r: 3, c: 3 }],
      3,
    );
    expect(r).toEqual({ ok: true });
  });

  it("순서 뒤섞여도 OK", () => {
    const r = validateContiguousTriple(
      empty,
      [{ r: 5, c: 5 }, { r: 5, c: 3 }, { r: 5, c: 4 }],
      3,
    );
    expect(r).toEqual({ ok: true });
  });

  it("빈 칸 중간 사이의 3점은 거부", () => {
    const r = validateContiguousTriple(
      empty,
      [{ r: 5, c: 3 }, { r: 5, c: 5 }, { r: 5, c: 7 }],
      3,
    );
    expect(r.ok).toBe(false);
  });

  it("보드 밖 좌표 거부", () => {
    const r = validateContiguousTriple(
      empty,
      [{ r: 14, c: 14 }, { r: 15, c: 15 }, { r: 16, c: 16 }],
      3,
    );
    expect(r.ok).toBe(false);
  });

  it("점유된 칸 거부", () => {
    const b = createEmptyBoard(15);
    b[5][4] = "A";
    const r = validateContiguousTriple(
      b,
      [{ r: 5, c: 3 }, { r: 5, c: 4 }, { r: 5, c: 5 }],
      3,
    );
    expect(r.ok).toBe(false);
  });

  it("개수 불일치 거부", () => {
    const r = validateContiguousTriple(
      empty,
      [{ r: 5, c: 3 }, { r: 5, c: 4 }],
      3,
    );
    expect(r.ok).toBe(false);
  });

  it("중복 좌표 거부", () => {
    const r = validateContiguousTriple(
      empty,
      [{ r: 5, c: 3 }, { r: 5, c: 3 }, { r: 5, c: 4 }],
      3,
    );
    expect(r.ok).toBe(false);
  });

  it("L자(꺾임) 거부", () => {
    const r = validateContiguousTriple(
      empty,
      [{ r: 5, c: 3 }, { r: 5, c: 4 }, { r: 6, c: 4 }],
      3,
    );
    expect(r.ok).toBe(false);
  });
});

describe("countFives — 정확히 5목(exactFive=true)", () => {
  it("5목 정확히 하나 → A: 1", () => {
    const b = squareBoard(7, [
      ".......",
      ".......",
      ".AAAAA.",
      ".......",
      ".......",
    ]);
    const counts = countFives(b, true);
    expect(counts.get("A")).toBe(1);
  });

  it("6목 장목 → exactFive=true 에선 0", () => {
    const b = squareBoard(6, ["AAAAAA"]);
    const counts = countFives(b, true);
    expect(counts.get("A") ?? 0).toBe(0);
  });

  it("7목 장목 → 0", () => {
    const b = squareBoard(7, ["AAAAAAA"]);
    const counts = countFives(b, true);
    expect(counts.get("A") ?? 0).toBe(0);
  });

  it("서로 다른 방향 두 개 5목 → 2", () => {
    const grid = createEmptyBoard(7);
    // 가로 5목 row 2 col 0..4
    for (let c = 0; c < 5; c++) grid[2][c] = "A";
    // 세로 5목 col 6 row 0..4
    for (let r = 0; r < 5; r++) grid[r][6] = "A";
    const counts = countFives(grid, true);
    expect(counts.get("A")).toBe(2);
  });

  it("대각 5목 인정", () => {
    const grid = createEmptyBoard(5);
    for (let i = 0; i < 5; i++) grid[i][i] = "A";
    const counts = countFives(grid, true);
    expect(counts.get("A")).toBe(1);
  });
});

describe("countFives — 5목 이상(exactFive=false)", () => {
  it("6목도 인정 → A:1", () => {
    const b = squareBoard(6, ["AAAAAA"]);
    const counts = countFives(b, false);
    expect(counts.get("A")).toBe(1);
  });
  it("5목 정확히 → A:1", () => {
    const b = squareBoard(7, [".AAAAA."]);
    const counts = countFives(b, false);
    expect(counts.get("A")).toBe(1);
  });
  it("4목 → 0", () => {
    const b = squareBoard(7, [".AAAA.."]);
    const counts = countFives(b, false);
    expect(counts.get("A") ?? 0).toBe(0);
  });
});
