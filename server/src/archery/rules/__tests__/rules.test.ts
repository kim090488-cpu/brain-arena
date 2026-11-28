import { describe, expect, it } from "vitest";
import {
  RING_COUNT,
  RING_POOLS,
  RING_SIZES,
  generateBoard,
} from "../target";
import { canMake, isReachableByAnyFourCards } from "../reachability";
import { computeBonuses, offsetOf, totalScore, type Ownership } from "../bonus";

describe("과녁 생성기", () => {
  it("총 칸 수 = 12+10+8+6+4 = 40", () => {
    const b = generateBoard(42);
    expect(b.cells).toHaveLength(40);
  });
  it("각 링 구성원 수가 RING_SIZES와 일치", () => {
    const b = generateBoard(42);
    for (let r = 0; r < RING_COUNT; r++) {
      const inRing = b.cells.filter((c) => c.ring === r);
      expect(inRing).toHaveLength(RING_SIZES[r]);
    }
  });
  it("같은 seed는 결정적", () => {
    const b1 = generateBoard(123);
    const b2 = generateBoard(123);
    expect(b1.cells).toEqual(b2.cells);
  });
  it("다른 seed는 다른 결과", () => {
    const b1 = generateBoard(1);
    const b2 = generateBoard(2);
    // 모든 셀이 똑같지는 않음
    const same = b1.cells.every((c, i) => c.value === b2.cells[i].value);
    expect(same).toBe(false);
  });
});

describe("과녁 풀 reachability (불가능한 숫자 금지)", () => {
  it("모든 ring pool의 수가 1~6 4-장 조합으로 만들 수 있다", () => {
    for (let r = 0; r < RING_COUNT; r++) {
      for (const v of RING_POOLS[r]) {
        expect(
          isReachableByAnyFourCards(v),
          `ring ${r} value ${v} is unreachable`,
        ).toBe(true);
      }
    }
  }, 60_000); // bruteforce — 넉넉한 timeout
});

describe("canMake (수식 가능성)", () => {
  it("1+2+3+4 = 10 은 [1,2,3,4]로 가능", () => {
    expect(canMake(10, [1, 2, 3, 4])).toBe(true);
  });
  it("6×6 = 36 은 [6,6]으로 가능", () => {
    expect(canMake(36, [6, 6])).toBe(true);
  });
  it("매우 큰 수(999999)는 [1,2,3,4]로 불가", () => {
    expect(canMake(999999, [1, 2, 3, 4])).toBe(false);
  });
});

describe("보너스 (같은 링 3칸 연속)", () => {
  function emptyOwnership(): (("a" | "b" | null)[]) {
    const total = RING_SIZES.reduce((s, n) => s + n, 0);
    return new Array(total).fill(null);
  }
  function setRing(
    own: ("a" | "b" | null)[],
    ring: number,
    pattern: ReadonlyArray<"a" | "b" | null>,
  ) {
    const off = offsetOf(ring);
    for (let i = 0; i < RING_SIZES[ring]; i++) own[off + i] = pattern[i] ?? null;
  }

  it("white 링에 a가 연속 3칸이면 보너스 1개", () => {
    const own = emptyOwnership();
    setRing(own, 0, ["a", "a", "a", null, null, null, null, null, null, null, null, null]);
    const bonuses = computeBonuses(own as Ownership);
    expect(bonuses).toHaveLength(1);
    expect(bonuses[0].owner).toBe("a");
    expect(bonuses[0].ring).toBe(0);
    expect(bonuses[0].indices).toEqual([0, 1, 2]);
  });

  it("연속 6칸이면 보너스 2개 (중복 없이)", () => {
    const own = emptyOwnership();
    setRing(own, 0, ["a", "a", "a", "a", "a", "a", null, null, null, null, null, null]);
    const bonuses = computeBonuses(own as Ownership);
    expect(bonuses).toHaveLength(2);
    // non-overlap: [0,1,2] + [3,4,5]
    expect(bonuses[0].indices).toEqual([0, 1, 2]);
    expect(bonuses[1].indices).toEqual([3, 4, 5]);
  });

  it("4칸 연속이면 보너스 1개 (1칸 남음)", () => {
    const own = emptyOwnership();
    setRing(own, 0, ["a", "a", "a", "a", null, null, null, null, null, null, null, null]);
    const bonuses = computeBonuses(own as Ownership);
    expect(bonuses).toHaveLength(1);
    expect(bonuses[0].indices).toEqual([0, 1, 2]);
  });

  it("원형 wrap: 마지막 2 + 첫 1", () => {
    const own = emptyOwnership();
    // yellow ring (4칸) — 모든 칸이 a
    setRing(own, 4, ["a", "a", "a", "a"]);
    const bonuses = computeBonuses(own as Ownership).filter((b) => b.ring === 4);
    // 4칸에서 3칸 비중복 1개 → non-overlapping greedy로 [0,1,2] 선택
    expect(bonuses.length).toBe(1);
    expect(bonuses[0].indices).toEqual([0, 1, 2]);
  });

  it("다른 팀 섞이면 보너스 없음", () => {
    const own = emptyOwnership();
    setRing(own, 0, ["a", "a", "b", null, null, null, null, null, null, null, null, null]);
    const bonuses = computeBonuses(own as Ownership).filter((b) => b.ring === 0);
    expect(bonuses).toHaveLength(0);
  });

  it("totalScore: 소유 칸 기본점수 + 보너스", () => {
    const own = emptyOwnership();
    // white ring 3칸 a → 기본 3점 + 보너스 2 = 5
    setRing(own, 0, ["a", "a", "a", null, null, null, null, null, null, null, null, null]);
    // yellow ring 1칸 b → 5점, 보너스 없음
    setRing(own, 4, ["b", null, null, null]);
    const r = totalScore(own as Ownership, [1, 2, 3, 4, 5]);
    expect(r.a).toBe(3 + 2); // white 3칸(각 1점) + 보너스 2
    expect(r.b).toBe(5); // yellow 1칸(5점)
    expect(r.bonuses).toHaveLength(1);
  });
});
