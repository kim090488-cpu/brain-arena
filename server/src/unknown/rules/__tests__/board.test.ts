import { describe, expect, it } from "vitest";
import type { CubeColor } from "../cube";
import {
  boardSizeForPlayers,
  countColorIn3x3,
  generateBoard,
  hasThreeInLine,
  neighborhood3x3,
  perimeterCells,
  uniqueColorsIn3x3,
  type BoardGrid,
  type CellColor,
} from "../board";

const B = (rows: string[]): BoardGrid => {
  const mapCh = (ch: string): CellColor => {
    switch (ch) {
      case "R": return "red";
      case "Y": return "yellow";
      case "B": return "blue";
      case "G": return "green";
      case "P": return "purple";
      case "W": return "white";
      case "*": return "goal";
      default: return "white";
    }
  };
  return rows.map((row) => row.split("").map(mapCh));
};

describe("boardSizeForPlayers", () => {
  it("4명=5, 5명=6, 6명=7", () => {
    expect(boardSizeForPlayers(4)).toBe(5);
    expect(boardSizeForPlayers(5)).toBe(6);
    expect(boardSizeForPlayers(6)).toBe(7);
  });
});

describe("generateBoard", () => {
  it("중앙이 goal", () => {
    const { cells, goal } = generateBoard(5, 42);
    expect(goal).toEqual({ r: 2, c: 2 });
    expect(cells[2][2]).toBe("goal");
  });
  it("같은 seed → 같은 보드", () => {
    const a = generateBoard(5, 42);
    const b = generateBoard(5, 42);
    expect(a.cells).toEqual(b.cells);
  });
});

describe("perimeterCells", () => {
  it("5x5 → 16칸", () => {
    expect(perimeterCells(5).length).toBe(16);
  });
  it("7x7 → 24칸", () => {
    expect(perimeterCells(7).length).toBe(24);
  });
});

describe("neighborhood3x3 — 외부 처리", () => {
  const cells = B([
    "RGBYW",
    "YPRGB",
    "BW*BY",
    "GRBWP",
    "YPGRW",
  ]);
  it("중앙(2,2)=goal 기준 9칸 — goal 제외하면 색만", () => {
    const n = neighborhood3x3(cells, { r: 2, c: 2 }, "white", () => null);
    expect(n.length).toBe(9);
    // goal 은 color 'goal' 그대로 포함
    expect(n.find((x) => x.r === 2 && x.c === 2)?.color).toBe("goal");
  });
  it("경계 (0,0) → 밖은 outsideColor", () => {
    const n = neighborhood3x3(cells, { r: 0, c: 0 }, "white", () => null);
    // 외부 5칸(위3 + 왼쪽2)은 white
    const outside = n.filter((x) => x.r < 0 || x.c < 0);
    expect(outside.length).toBe(5);
    for (const o of outside) expect(o.color).toBe("white");
  });
  it("playerColorAt 가 셀 색을 덮어씀", () => {
    const n = neighborhood3x3(cells, { r: 1, c: 1 }, "white", (r, c) =>
      r === 1 && c === 2 ? "purple" : null,
    );
    const over = n.find((x) => x.r === 1 && x.c === 2);
    expect(over?.color).toBe("purple");
  });
});

describe("hasThreeInLine — 룰 8 일직선 3목", () => {
  const cells = B([
    "RRRYW",
    "YPRGB",
    "BW*BY",
    "GRBWP",
    "YPGRW",
  ]);
  const topColor: CubeColor = "red";
  const outside: CubeColor = "white";

  it("가로 3연속 (0,0~0,2 모두 R, 중심 0,1)", () => {
    expect(hasThreeInLine(cells, { r: 0, c: 1 }, topColor, outside, () => null)).toBe(true);
  });

  it("세로 3연속 — 1,2가 R 이지만 (0,2),(1,2),(2,2)는 R,R,goal 이라 불성립", () => {
    expect(hasThreeInLine(cells, { r: 1, c: 2 }, topColor, outside, () => null)).toBe(false);
  });

  it("중심 색과 다른 색만 연속 → false", () => {
    // topColor=blue 일 때, 중심(0,0)의 색은 'blue' (내 top), 주변엔 R... → 3연속 안됨
    expect(hasThreeInLine(cells, { r: 0, c: 0 }, "blue", outside, () => null)).toBe(false);
  });

  it("L자는 거부", () => {
    const grid = B([
      "RRYYY",
      "RYYYY",
      "YYYYY",
      "YYYYY",
      "YYYYY",
    ]);
    // (0,0)=R, (0,1)=R, (1,0)=R — L자. 중심 (0,0), topColor=red.
    // 가로: (0,-1),(0,0),(0,1) → outside=white, R, R → no.
    // 세로: (-1,0),(0,0),(1,0) → outside=white, R, R → no.
    // 대각: 다양한 조합 X.
    expect(hasThreeInLine(grid, { r: 0, c: 0 }, "red", "white", () => null)).toBe(false);
  });

  it("대각 ↘ 3목", () => {
    const grid = B([
      "RYYYY",
      "YRYYY",
      "YYRYY",
      "YYYYY",
      "YYYYY",
    ]);
    expect(hasThreeInLine(grid, { r: 1, c: 1 }, "red", "white", () => null)).toBe(true);
  });

  it("외부 색상(white)과 조합", () => {
    const grid = B([
      "WWWWW",
      "WRWWW",
      "WWWWW",
      "WWWWW",
      "WWWWW",
    ]);
    // topColor=white 일 때 (1,1)은 큐브가 덮으므로 white. 주변 모두 W → 여러 3목 성립.
    expect(hasThreeInLine(grid, { r: 1, c: 1 }, "white", "white", () => null)).toBe(true);
  });
});

describe("countColorIn3x3 / uniqueColorsIn3x3", () => {
  const cells = B([
    "RRYYY",
    "RYYYY",
    "YYYYY",
    "YYYYY",
    "YYYYY",
  ]);
  it("(1,1) 3x3 내 yellow 수", () => {
    const n = countColorIn3x3(cells, { r: 1, c: 1 }, "yellow", "white", () => null);
    // 9칸 중 R 3개 + Y 6개
    expect(n).toBe(6);
  });
  it("(0,0) 3x3 내 unique colors — R, Y, white(외부)", () => {
    const cs = uniqueColorsIn3x3(cells, { r: 0, c: 0 }, "white", () => null);
    expect(cs.sort()).toEqual(["red", "white", "yellow"]);
  });
});
