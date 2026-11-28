import { describe, expect, it } from "vitest";
import {
  assignToGroups,
  resolveRound,
  selectDeathmatchCandidates,
  splitIntoGroups,
} from "../rules";

describe("splitIntoGroups (server mirror)", () => {
  it("8명 흑과 백(2,2) → [2,2,2,2]", () => {
    expect(splitIntoGroups(8, "blackwhite_v1")).toEqual({ ok: true, sizes: [2, 2, 2, 2], byes: 0 });
  });
  it("8명 러시안(4,6) → [4,4]", () => {
    expect(splitIntoGroups(8, "russian_v1")).toEqual({ ok: true, sizes: [4, 4], byes: 0 });
  });
  it("10명 러시안 → [5,5]", () => {
    expect(splitIntoGroups(10, "russian_v1")).toEqual({ ok: true, sizes: [5, 5], byes: 0 });
  });
  it("3명 러시안 → too_few", () => {
    expect(splitIntoGroups(3, "russian_v1")).toEqual({ ok: false, reason: "too_few" });
  });
  it("2명 archery(2,2) OK, bye 없음", () => {
    expect(splitIntoGroups(2, "archery_v1")).toEqual({ ok: true, sizes: [2], byes: 0 });
  });
  it("7명 흑과 백 → 3쌍 + 부전승 1", () => {
    expect(splitIntoGroups(7, "blackwhite_v1")).toEqual({
      ok: true,
      sizes: [2, 2, 2],
      byes: 1,
    });
  });
  it("3명 archery → 1쌍 + 부전승 1", () => {
    expect(splitIntoGroups(3, "archery_v1")).toEqual({ ok: true, sizes: [2], byes: 1 });
  });
});

describe("assignToGroups (server mirror)", () => {
  it("순서대로 사이즈만큼 배정", () => {
    const g = assignToGroups(["a", "b", "c", "d", "e"], [2, 3]);
    expect(g).toEqual([["a", "b"], ["c", "d", "e"]]);
  });
});

describe("resolveRound (server mirror)", () => {
  it("4명 1그룹 → cumulative 최하위 1명 탈락", () => {
    const inputs = [
      { userId: "a", groupIndex: 0, rankInGroup: 1, pointsThisRound: 100, prevCumulative: 50 },
      { userId: "b", groupIndex: 0, rankInGroup: 2, pointsThisRound: 70, prevCumulative: 40 },
      { userId: "c", groupIndex: 0, rankInGroup: 3, pointsThisRound: 50, prevCumulative: 30 },
      { userId: "d", groupIndex: 0, rankInGroup: 4, pointsThisRound: 30, prevCumulative: 10 },
    ];
    const out = resolveRound(inputs, 1);
    const elimIds = out.filter((r) => r.eliminated).map((r) => r.userId);
    expect(elimIds).toEqual(["d"]);
  });

  it("두 그룹 → 전체 cumulative 하위 1명 탈락", () => {
    const inputs = [
      { userId: "a", groupIndex: 0, rankInGroup: 1, pointsThisRound: 100, prevCumulative: 200 },
      { userId: "b", groupIndex: 0, rankInGroup: 2, pointsThisRound: 70, prevCumulative: 100 },
      { userId: "c", groupIndex: 1, rankInGroup: 1, pointsThisRound: 100, prevCumulative: 50 },
      { userId: "d", groupIndex: 1, rankInGroup: 2, pointsThisRound: 70, prevCumulative: 20 },
    ];
    const out = resolveRound(inputs, 1);
    const elim = out.filter((r) => r.eliminated);
    expect(elim.length).toBe(1);
    expect(elim[0].userId).toBe("d");
  });

  it("탈락 수가 생존-1 넘으면 1명은 남긴다", () => {
    const inputs = [
      { userId: "a", groupIndex: 0, rankInGroup: 1, pointsThisRound: 100, prevCumulative: 0 },
      { userId: "b", groupIndex: 0, rankInGroup: 2, pointsThisRound: 50, prevCumulative: 0 },
    ];
    const out = resolveRound(inputs, 5);
    const elim = out.filter((r) => r.eliminated);
    expect(elim.length).toBe(1);
    expect(elim[0].userId).toBe("b");
  });

  it("cumulative 동점 → 그룹 내 꼴찌 쪽이 먼저", () => {
    const inputs = [
      { userId: "a", groupIndex: 0, rankInGroup: 1, pointsThisRound: 50, prevCumulative: 50 },
      { userId: "b", groupIndex: 0, rankInGroup: 3, pointsThisRound: 50, prevCumulative: 50 },
      { userId: "c", groupIndex: 0, rankInGroup: 2, pointsThisRound: 50, prevCumulative: 50 },
    ];
    const out = resolveRound(inputs, 1);
    expect(out.find((r) => r.eliminated)!.userId).toBe("b");
  });
});

describe("selectDeathmatchCandidates (server mirror)", () => {
  it("elim=1, 4명 → 하위 2명 cumulative 오름차순", () => {
    const sel = selectDeathmatchCandidates(
      [
        { userId: "a", cumulative: 300 },
        { userId: "b", cumulative: 200 },
        { userId: "c", cumulative: 100 },
        { userId: "d", cumulative: 50 },
      ],
      1,
    );
    expect(sel).toEqual({ ok: true, userIds: ["d", "c"] });
  });

  it("생존자 < elim*2 → too_few", () => {
    const sel = selectDeathmatchCandidates([{ userId: "a", cumulative: 100 }], 1);
    expect(sel).toEqual({ ok: false, reason: "too_few" });
  });
});
