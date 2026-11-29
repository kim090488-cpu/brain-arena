import { describe, expect, it } from "vitest";
import { applyRoundResult, checkWinner, finalRanking } from "../scoring";

describe("applyRoundResult", () => {
  const scores = [
    { userId: "a", score: 3 },
    { userId: "b", score: 1 },
  ];

  it("성공: 해당 플레이어만 +scoreSuccess", () => {
    const next = applyRoundResult(scores, "a", true, 1, -1);
    expect(next).toEqual([
      { userId: "a", score: 4 },
      { userId: "b", score: 1 },
    ]);
  });

  it("실패: 해당 플레이어만 +scoreFail", () => {
    const next = applyRoundResult(scores, "b", false, 1, -1);
    expect(next).toEqual([
      { userId: "a", score: 3 },
      { userId: "b", score: 0 },
    ]);
  });

  it("원본 불변", () => {
    applyRoundResult(scores, "a", true, 1, -1);
    expect(scores[0].score).toBe(3);
  });
});

describe("checkWinner", () => {
  it("목표 점수 도달자 있음 → 승자", () => {
    const scores = [
      { userId: "a", score: 7 },
      { userId: "b", score: 5 },
    ];
    expect(checkWinner(scores, 7)).toBe("a");
  });

  it("아무도 도달 안 함 → null", () => {
    const scores = [
      { userId: "a", score: 5 },
      { userId: "b", score: 3 },
    ];
    expect(checkWinner(scores, 7)).toBeNull();
  });

  it("음수 score 처리 OK", () => {
    const scores = [
      { userId: "a", score: -2 },
      { userId: "b", score: 7 },
    ];
    expect(checkWinner(scores, 7)).toBe("b");
  });
});

describe("finalRanking", () => {
  it("score desc 정렬", () => {
    const scores = [
      { userId: "a", score: 3 },
      { userId: "b", score: 7 },
      { userId: "c", score: 5 },
    ];
    const r = finalRanking(scores);
    expect(r.map((x) => x.userId)).toEqual(["b", "c", "a"]);
    expect(r.map((x) => x.rank)).toEqual([1, 2, 3]);
  });

  it("동률 시 userId 사전순", () => {
    const scores = [
      { userId: "z", score: 5 },
      { userId: "a", score: 5 },
      { userId: "m", score: 5 },
    ];
    const r = finalRanking(scores);
    expect(r.map((x) => x.userId)).toEqual(["a", "m", "z"]);
  });
});
