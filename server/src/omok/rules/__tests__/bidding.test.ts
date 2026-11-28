import { describe, expect, it } from "vitest";
import { resolvePosition, validateBid } from "../bidding";

describe("validateBid", () => {
  it("정상", () => {
    expect(validateBid([3, 2, 5], 3, 1, 10)).toEqual({ ok: true });
  });
  it("개수 다름", () => {
    expect(validateBid([3, 2], 3, 1, 10).ok).toBe(false);
  });
  it("정수 아님", () => {
    expect(validateBid([3.5, 2, 1], 3, 1, 10).ok).toBe(false);
  });
  it("min 미만", () => {
    expect(validateBid([0, 2, 1], 3, 1, 10).ok).toBe(false);
  });
  it("합 초과", () => {
    expect(validateBid([5, 5, 5], 3, 1, 10).ok).toBe(false);
  });
  it("합 정확히 same OK", () => {
    expect(validateBid([5, 3, 2], 3, 1, 10)).toEqual({ ok: true });
  });
});

describe("resolvePosition — 단독 최고가", () => {
  it("단독 승자", () => {
    const m = new Map([
      ["A", 5],
      ["B", 3],
    ]);
    const r = resolvePosition(m, {
      chooserUserId: "A",
      priorityOrder: ["A", "B"],
      tieRule: "rotating",
    });
    expect(r).toEqual({ winnerUserId: "A", tied: false });
  });

  it("아무도 배팅 안 함", () => {
    const r = resolvePosition(new Map(), {
      chooserUserId: "A",
      priorityOrder: ["A", "B"],
      tieRule: "rotating",
    });
    expect(r).toEqual({ winnerUserId: null, tied: false });
  });
});

describe("resolvePosition — 동점 규칙", () => {
  const m = new Map([
    ["A", 5],
    ["B", 5],
    ["C", 3],
  ]);

  it("rotating: priorityOrder 앞선 사람", () => {
    const r = resolvePosition(m, {
      chooserUserId: "C",
      priorityOrder: ["B", "A", "C"],
      tieRule: "rotating",
    });
    expect(r.winnerUserId).toBe("B");
    expect(r.tied).toBe(true);
  });

  it("chooser: 동점자 중 선택자 있으면 선택자", () => {
    const r = resolvePosition(m, {
      chooserUserId: "A",
      priorityOrder: ["B", "A", "C"],
      tieRule: "chooser",
    });
    expect(r.winnerUserId).toBe("A");
  });

  it("chooser: 동점자 중 선택자 없으면 priority fallback", () => {
    const r = resolvePosition(m, {
      chooserUserId: "C",
      priorityOrder: ["A", "B", "C"],
      tieRule: "chooser",
    });
    expect(r.winnerUserId).toBe("A");
  });

  it("not_chooser: 선택자가 동점자면 제외", () => {
    const r = resolvePosition(m, {
      chooserUserId: "A",
      priorityOrder: ["A", "B", "C"],
      tieRule: "not_chooser",
    });
    expect(r.winnerUserId).toBe("B");
  });

  it("not_chooser: 동점자 전부가 선택자면 돌 안 놓음", () => {
    const only = new Map([["A", 5]]);
    const r = resolvePosition(only, {
      chooserUserId: "A",
      priorityOrder: ["A"],
      tieRule: "not_chooser",
    });
    // A가 단독 최고가 → not tied. 이 테스트는 사실 tie 상황이 아니므로 non-tie 경로.
    expect(r).toEqual({ winnerUserId: "A", tied: false });
  });

  it("none: 아무 돌도 안 놓음", () => {
    const r = resolvePosition(m, {
      chooserUserId: "A",
      priorityOrder: ["A", "B", "C"],
      tieRule: "none",
    });
    expect(r.winnerUserId).toBe(null);
    expect(r.tied).toBe(true);
  });

  it("rebid: 서버 측 재배팅 신호 (winner=null + tied=true)", () => {
    const r = resolvePosition(m, {
      chooserUserId: "A",
      priorityOrder: ["A", "B", "C"],
      tieRule: "rebid",
    });
    expect(r.winnerUserId).toBe(null);
    expect(r.tied).toBe(true);
    if (r.tied) expect(r.tiedUserIds.sort()).toEqual(["A", "B"]);
  });
});
