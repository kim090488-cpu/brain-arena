import { describe, expect, it } from "vitest";
import type { BoardGrid, CellColor } from "../board";
import {
  canPushLike,
  colorChangeCandidates,
  defaultExileDestination,
  exileCandidates,
  moveOtherTargets,
  pickDirectionToward,
  shouldExile,
  type PlayerSnapshot,
} from "../choice";
import type { CubeColor } from "../cube";

function mkPlayer(
  p: Partial<PlayerSnapshot> & { userId: string; r: number; c: number; top: CubeColor },
): PlayerSnapshot {
  return {
    userId: p.userId,
    r: p.r,
    c: p.c,
    top: p.top,
    finished: p.finished ?? false,
    turnOrder: p.turnOrder ?? 0,
  };
}

/** size×size 보드, 모든 셀 fill 색. 중앙만 goal. */
function mkBoard(size: number, fill: CubeColor): BoardGrid {
  const cells: BoardGrid = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => fill as CellColor),
  );
  const g = Math.floor(size / 2);
  cells[g][g] = "goal";
  return cells;
}

function setCell(cells: BoardGrid, r: number, c: number, color: CellColor) {
  cells[r][c] = color;
}

/** 다른 플레이어의 top 색을 셀 효과색으로 리턴하는 콜백 생성. */
function makeColorAt(players: PlayerSnapshot[], exceptUserId?: string) {
  return (r: number, c: number): CubeColor | null => {
    for (const p of players) {
      if (p.userId === exceptUserId) continue;
      if (p.finished) continue;
      if (p.r === r && p.c === c) return p.top;
    }
    return null;
  };
}

describe("shouldExile — 룰 1 트리거 판정", () => {
  const board = mkBoard(5, "red");

  it("top=white 면 추방", () => {
    const p = mkPlayer({ userId: "a", r: 0, c: 0, top: "white" });
    expect(shouldExile(p, board)).toBe(true);
  });

  it("현재 칸 색이 white 면 추방", () => {
    const b = mkBoard(5, "red");
    setCell(b, 1, 1, "white");
    const p = mkPlayer({ userId: "a", r: 1, c: 1, top: "blue" });
    expect(shouldExile(p, b)).toBe(true);
  });

  it("top 과 칸 모두 흰색 아니면 false", () => {
    const p = mkPlayer({ userId: "a", r: 0, c: 0, top: "red" });
    expect(shouldExile(p, board)).toBe(false);
  });

  it("finished 플레이어는 추방 대상 아님", () => {
    const p = mkPlayer({ userId: "a", r: 0, c: 0, top: "white", finished: true });
    expect(shouldExile(p, board)).toBe(false);
  });
});

describe("exileCandidates — 추방 목적지 후보", () => {
  it("외곽에서 다른 플레이어 점유 셀 제외", () => {
    const size = 5;
    const me = mkPlayer({ userId: "a", r: 2, c: 2, top: "white" });
    const others = [
      mkPlayer({ userId: "b", r: 0, c: 0, top: "red" }),
      mkPlayer({ userId: "c", r: 0, c: 4, top: "blue" }),
    ];
    const free = exileCandidates(me, [me, ...others], size, { r: 2, c: 2 });
    // perimeter length 16, goal 은 (2,2) (외곽 아님) — 2명 점유 → 14개
    expect(free).toHaveLength(14);
    expect(free).not.toContainEqual({ r: 0, c: 0 });
    expect(free).not.toContainEqual({ r: 0, c: 4 });
  });

  it("goal 이 외곽이면 goal 도 제외", () => {
    const size = 5;
    const me = mkPlayer({ userId: "a", r: 2, c: 2, top: "white" });
    const free = exileCandidates(me, [me], size, { r: 0, c: 0 });
    expect(free).not.toContainEqual({ r: 0, c: 0 });
  });

  it("본인 위치는 점유로 치지 않음 (본인이 추방 대상이므로)", () => {
    const size = 5;
    const me = mkPlayer({ userId: "a", r: 0, c: 0, top: "white" });
    const free = exileCandidates(me, [me], size, { r: 2, c: 2 });
    // 본인 포함 외곽 16칸 모두 후보
    expect(free).toHaveLength(16);
    expect(free).toContainEqual({ r: 0, c: 0 });
  });

  it("finished 플레이어는 점유 아님", () => {
    const size = 5;
    const me = mkPlayer({ userId: "a", r: 2, c: 2, top: "white" });
    const others = [mkPlayer({ userId: "b", r: 0, c: 0, top: "red", finished: true })];
    const free = exileCandidates(me, [me, ...others], size, { r: 2, c: 2 });
    expect(free).toContainEqual({ r: 0, c: 0 });
  });
});

describe("defaultExileDestination — 가장 먼 셀 선정", () => {
  it("Manhattan 거리 가장 큰 셀", () => {
    const candidates = [
      { r: 0, c: 0 },
      { r: 4, c: 4 },
      { r: 0, c: 4 },
    ];
    const dest = defaultExileDestination({ r: 0, c: 0 }, candidates);
    expect(dest).toEqual({ r: 4, c: 4 });
  });

  it("동률일 때 리스트 앞쪽 (탐색은 >, == 는 미대체)", () => {
    const candidates = [
      { r: 0, c: 4 },
      { r: 4, c: 0 },
    ];
    // (0,0) 기준 둘 다 거리 4. 앞쪽이 유지됨.
    const dest = defaultExileDestination({ r: 0, c: 0 }, candidates);
    expect(dest).toEqual({ r: 0, c: 4 });
  });

  it("후보 빈 배열이면 null", () => {
    expect(defaultExileDestination({ r: 0, c: 0 }, [])).toBeNull();
  });
});

describe("colorChangeCandidates — 룰 5 후보", () => {
  it("3×3 내 자기 top 색이 1개 이상이면 빈 배열 (트리거 안 됨)", () => {
    // 보드 전체 red, 본인 top=red → same count ≥ 1 (본인도 3x3 포함)
    const board = mkBoard(5, "red");
    const p = mkPlayer({ userId: "a", r: 2, c: 1, top: "red" });
    const result = colorChangeCandidates(p, board, () => null);
    expect(result).toEqual([]);
  });

  it("3×3 내 자기 top 색 0개 + 변경 가능 색 반환", () => {
    // 본인 top=blue, 주변 모두 red → same count 0
    const board = mkBoard(5, "red");
    const p = mkPlayer({ userId: "a", r: 2, c: 1, top: "blue" });
    const result = colorChangeCandidates(p, board, () => null);
    expect(result).toEqual(["red"]);
  });

  it("다른 플레이어 top 색이 주변에 섞여있으면 후보에 포함", () => {
    const board = mkBoard(5, "red");
    const me = mkPlayer({ userId: "a", r: 2, c: 1, top: "blue" });
    const other = mkPlayer({ userId: "b", r: 2, c: 2, top: "green" });
    const colorAt = makeColorAt([me, other], "a");
    const result = colorChangeCandidates(me, board, colorAt);
    expect(result).toContain("red");
    expect(result).toContain("green");
    expect(result).not.toContain("blue");
  });

  it("outside 가 white (기본) — 외곽에서는 white 가 후보로 포함", () => {
    const board = mkBoard(5, "red");
    const p = mkPlayer({ userId: "a", r: 0, c: 0, top: "blue" });
    const result = colorChangeCandidates(p, board, () => null);
    // 코너 — 3x3 중 5칸이 outside(white), 4칸 red
    expect(result).toContain("red");
    expect(result).toContain("white");
    expect(result).not.toContain("blue");
  });
});

describe("moveOtherTargets — 룰 6/7 대상", () => {
  it("3×3 same count 3 미만이면 none", () => {
    // 본인만 red, 주변 blue → sameCount=1 (본인만)
    const board = mkBoard(5, "blue");
    const me = mkPlayer({ userId: "a", r: 2, c: 2, top: "red" });
    const result = moveOtherTargets(
      me,
      ["a"],
      new Map([["a", me]]),
      board,
      () => null,
      { yellowSpecialEnabled: false },
    );
    expect(result.kind).toBe("none");
    expect(result.targets).toEqual([]);
  });

  it("룰 6 — 같은 top 색 가진 다른 플레이어만 대상", () => {
    const board = mkBoard(5, "red");
    const me = mkPlayer({ userId: "a", r: 2, c: 2, top: "red" });
    const b = mkPlayer({ userId: "b", r: 0, c: 0, top: "red" });
    const c = mkPlayer({ userId: "c", r: 0, c: 4, top: "blue" });
    const players = [me, b, c];
    const map = new Map(players.map((p) => [p.userId, p]));
    const result = moveOtherTargets(
      me,
      ["a", "b", "c"],
      map,
      board,
      makeColorAt(players, "a"),
      { yellowSpecialEnabled: false },
    );
    expect(result.kind).toBe("move_other");
    expect(result.targets).toEqual(["b"]);
  });

  it("룰 7 활성 + top=yellow → 색 무관 전체 다른 플레이어", () => {
    const board = mkBoard(5, "yellow");
    const me = mkPlayer({ userId: "a", r: 2, c: 2, top: "yellow" });
    const b = mkPlayer({ userId: "b", r: 0, c: 0, top: "red" });
    const c = mkPlayer({ userId: "c", r: 0, c: 4, top: "blue" });
    const d = mkPlayer({ userId: "d", r: 4, c: 4, top: "green", finished: true });
    const players = [me, b, c, d];
    const map = new Map(players.map((p) => [p.userId, p]));
    const result = moveOtherTargets(
      me,
      ["a", "b", "c", "d"],
      map,
      board,
      makeColorAt(players, "a"),
      { yellowSpecialEnabled: true },
    );
    expect(result.kind).toBe("move_other_yellow");
    expect(result.targets).toEqual(["b", "c"]);
    // finished 제외 확인
    expect(result.targets).not.toContain("d");
  });

  it("룰 7 비활성 + top=yellow → 같은 색만 (룰 6 동작)", () => {
    const board = mkBoard(5, "yellow");
    const me = mkPlayer({ userId: "a", r: 2, c: 2, top: "yellow" });
    const b = mkPlayer({ userId: "b", r: 0, c: 0, top: "red" });
    const players = [me, b];
    const map = new Map(players.map((p) => [p.userId, p]));
    const result = moveOtherTargets(
      me,
      ["a", "b"],
      map,
      board,
      makeColorAt(players, "a"),
      { yellowSpecialEnabled: false },
    );
    expect(result.kind).toBe("move_other");
    expect(result.targets).toEqual([]);
  });

  it("targets 순서는 playerSeats 순서 유지 (결정적)", () => {
    const board = mkBoard(5, "red");
    const me = mkPlayer({ userId: "me", r: 2, c: 2, top: "red" });
    const z = mkPlayer({ userId: "z", r: 0, c: 0, top: "red" });
    const a = mkPlayer({ userId: "a", r: 0, c: 4, top: "red" });
    const players = [me, z, a];
    const map = new Map(players.map((p) => [p.userId, p]));
    const result = moveOtherTargets(
      me,
      ["me", "z", "a"],
      map,
      board,
      makeColorAt(players, "me"),
      { yellowSpecialEnabled: false },
    );
    expect(result.targets).toEqual(["z", "a"]);
  });
});

describe("pickDirectionToward — 골 방향 선택", () => {
  it("아래쪽이 더 멀면 down", () => {
    expect(pickDirectionToward({ r: 0, c: 2 }, { r: 3, c: 3 })).toBe("down");
  });
  it("위쪽이 더 멀면 up", () => {
    expect(pickDirectionToward({ r: 3, c: 2 }, { r: 0, c: 2 })).toBe("up");
  });
  it("오른쪽이 더 멀면 right (세로축 동률 시 세로 우선이지만 가로가 크면 가로)", () => {
    expect(pickDirectionToward({ r: 2, c: 0 }, { r: 2, c: 4 })).toBe("right");
  });
  it("왼쪽", () => {
    expect(pickDirectionToward({ r: 2, c: 4 }, { r: 2, c: 0 })).toBe("left");
  });
  it("세로축 동률 시 세로 우선 (dr==dc 이면 dr 사용)", () => {
    // from=(0,0), to=(3,3). dr=dc=3. |dr|>=|dc| 통과 → down.
    expect(pickDirectionToward({ r: 0, c: 0 }, { r: 3, c: 3 })).toBe("down");
  });
  it("from === to 면 null", () => {
    expect(pickDirectionToward({ r: 2, c: 2 }, { r: 2, c: 2 })).toBeNull();
  });
});

describe("canPushLike — 가능 여부", () => {
  it("보드 밖이면 false", () => {
    const playerAt = () => false;
    expect(canPushLike({ r: 0, c: 0 }, "up", 5, playerAt)).toBe(false);
    expect(canPushLike({ r: 4, c: 4 }, "right", 5, playerAt)).toBe(false);
  });
  it("다른 플레이어 있으면 false", () => {
    const playerAt = (r: number, c: number) => r === 2 && c === 3;
    expect(canPushLike({ r: 2, c: 2 }, "right", 5, playerAt)).toBe(false);
  });
  it("정상 이동 가능", () => {
    const playerAt = () => false;
    expect(canPushLike({ r: 2, c: 2 }, "right", 5, playerAt)).toBe(true);
  });
});
