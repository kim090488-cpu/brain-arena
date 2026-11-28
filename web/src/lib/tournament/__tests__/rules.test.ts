import { describe, expect, it } from "vitest";
import {
  assignToGroups,
  resolveRound,
  selectDeathmatchCandidates,
  splitIntoGroups,
} from "../rules";

describe("splitIntoGroups", () => {
  it("8명 흑과 백(2,2) → [2,2,2,2]", () => {
    expect(splitIntoGroups(8, "blackwhite_v1")).toEqual({ ok: true, sizes: [2, 2, 2, 2], byes: 0 });
  });
  it("8명 러시안(4,6) → [4,4]", () => {
    expect(splitIntoGroups(8, "russian_v1")).toEqual({ ok: true, sizes: [4, 4], byes: 0 });
  });
  it("10명 러시안 → [5,5]", () => {
    expect(splitIntoGroups(10, "russian_v1")).toEqual({ ok: true, sizes: [5, 5], byes: 0 });
  });
  it("12명 러시안 → [6,6]", () => {
    expect(splitIntoGroups(12, "russian_v1")).toEqual({ ok: true, sizes: [6, 6], byes: 0 });
  });
  it("5명 러시안(min 4) → 1그룹 [5]", () => {
    expect(splitIntoGroups(5, "russian_v1")).toEqual({ ok: true, sizes: [5], byes: 0 });
  });
  it("3명 러시안 → too_few", () => {
    expect(splitIntoGroups(3, "russian_v1")).toEqual({ ok: false, reason: "too_few" });
  });
  it("7명 흑과 백(2,2) → [2,2,2] + 부전승 1명", () => {
    expect(splitIntoGroups(7, "blackwhite_v1")).toEqual({
      ok: true,
      sizes: [2, 2, 2],
      byes: 1,
    });
  });
  it("3명 흑과 백 → [2] + 부전승 1명", () => {
    expect(splitIntoGroups(3, "blackwhite_v1")).toEqual({ ok: true, sizes: [2], byes: 1 });
  });
  it("5명 수식양궁 → [2,2] + 부전승 1명", () => {
    expect(splitIntoGroups(5, "archery_v1")).toEqual({ ok: true, sizes: [2, 2], byes: 1 });
  });
  it("6명 큐브세기(2,4) → ceil(6/4)=2, [3,3]", () => {
    expect(splitIntoGroups(6, "cubecount_v1")).toEqual({ ok: true, sizes: [3, 3], byes: 0 });
  });
  it("2명 어떤 게임도 min=2이면 통과, 부전승 없음", () => {
    expect(splitIntoGroups(2, "blackwhite_v1")).toEqual({ ok: true, sizes: [2], byes: 0 });
    expect(splitIntoGroups(2, "archery_v1")).toEqual({ ok: true, sizes: [2], byes: 0 });
  });
});

describe("assignToGroups", () => {
  it("순서대로 사이즈만큼 배정", () => {
    const g = assignToGroups(["a", "b", "c", "d", "e"], [2, 3]);
    expect(g).toEqual([["a", "b"], ["c", "d", "e"]]);
  });
  it("빈 사이즈 처리", () => {
    expect(assignToGroups(["a", "b"], [2])).toEqual([["a", "b"]]);
  });
});

describe("resolveRound (꼴찌 탈락)", () => {
  it("4명 1그룹 → cumulative 최하위 1명 탈락", () => {
    const inputs = [
      { userId: "a", groupIndex: 0, rankInGroup: 1, pointsThisRound: 100, prevCumulative: 50 },
      { userId: "b", groupIndex: 0, rankInGroup: 2, pointsThisRound: 70, prevCumulative: 40 },
      { userId: "c", groupIndex: 0, rankInGroup: 3, pointsThisRound: 50, prevCumulative: 30 },
      { userId: "d", groupIndex: 0, rankInGroup: 4, pointsThisRound: 30, prevCumulative: 10 }, // 꼴찌
    ];
    const out = resolveRound(inputs, 1);
    const elimIds = out.filter((r) => r.eliminated).map((r) => r.userId);
    expect(elimIds).toEqual(["d"]);
    const d = out.find((r) => r.userId === "d")!;
    expect(d.newCumulative).toBe(40);
  });

  it("두 그룹 → 각 그룹 꼴찌 중 cumulative 더 낮은 1명만 탈락", () => {
    const inputs = [
      // 그룹 0
      { userId: "a", groupIndex: 0, rankInGroup: 1, pointsThisRound: 100, prevCumulative: 200 },
      { userId: "b", groupIndex: 0, rankInGroup: 2, pointsThisRound: 70, prevCumulative: 100 }, // 그룹0 꼴찌
      // 그룹 1
      { userId: "c", groupIndex: 1, rankInGroup: 1, pointsThisRound: 100, prevCumulative: 50 },
      { userId: "d", groupIndex: 1, rankInGroup: 2, pointsThisRound: 70, prevCumulative: 20 }, // 그룹1 꼴찌, 전체 cumulative 하위
    ];
    const out = resolveRound(inputs, 1);
    const elim = out.filter((r) => r.eliminated);
    expect(elim.length).toBe(1);
    expect(elim[0].userId).toBe("d"); // cumulative 90 < b의 170
  });

  it("탈락자 수 N이 생존자-1 넘으면 생존자 1명은 남긴다", () => {
    const inputs = [
      { userId: "a", groupIndex: 0, rankInGroup: 1, pointsThisRound: 100, prevCumulative: 0 },
      { userId: "b", groupIndex: 0, rankInGroup: 2, pointsThisRound: 50, prevCumulative: 0 },
    ];
    const out = resolveRound(inputs, 5); // 2명밖에 없는데 5명 탈락은 무리
    const elim = out.filter((r) => r.eliminated);
    expect(elim.length).toBe(1); // a는 살아남음 (newCumulative 100 > 50)
    expect(elim[0].userId).toBe("b");
  });

  it("cumulative 동점이면 그룹 내 꼴찌 쪽이 먼저", () => {
    const inputs = [
      { userId: "a", groupIndex: 0, rankInGroup: 1, pointsThisRound: 50, prevCumulative: 50 },
      { userId: "b", groupIndex: 0, rankInGroup: 3, pointsThisRound: 50, prevCumulative: 50 }, // 그룹 꼴찌
      { userId: "c", groupIndex: 0, rankInGroup: 2, pointsThisRound: 50, prevCumulative: 50 },
    ];
    const out = resolveRound(inputs, 1);
    const elim = out.filter((r) => r.eliminated);
    expect(elim[0].userId).toBe("b");
  });
});

describe("selectDeathmatchCandidates (데스매치 포맷)", () => {
  it("elim=1, 생존자 4 → 하위 2명", () => {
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

  it("elim=2, 생존자 6 → 하위 4명 (cumulative 오름차순)", () => {
    const sel = selectDeathmatchCandidates(
      [
        { userId: "a", cumulative: 500 },
        { userId: "b", cumulative: 400 },
        { userId: "c", cumulative: 300 },
        { userId: "d", cumulative: 200 },
        { userId: "e", cumulative: 100 },
        { userId: "f", cumulative: 50 },
      ],
      2,
    );
    expect(sel).toEqual({ ok: true, userIds: ["f", "e", "d", "c"] });
  });

  it("생존자 < elim*2 → too_few", () => {
    const sel = selectDeathmatchCandidates(
      [
        { userId: "a", cumulative: 100 },
      ],
      1,
    );
    expect(sel).toEqual({ ok: false, reason: "too_few" });
  });

  it("cumulative 동점 → userId 사전순", () => {
    const sel = selectDeathmatchCandidates(
      [
        { userId: "a", cumulative: 100 },
        { userId: "b", cumulative: 100 },
        { userId: "c", cumulative: 100 },
      ],
      1,
    );
    expect(sel.ok && sel.userIds).toEqual(["a", "b"]);
  });
});
