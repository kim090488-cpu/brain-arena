import { describe, expect, it } from "vitest";
import { canBidThisRound, carryOver, pointsForRound } from "../points";

describe("carryOver — 기본 1/2 소수점 버림", () => {
  it("남은 5 → 2", () => {
    expect(carryOver(5, 1, 2)).toBe(2);
  });
  it("남은 0 → 0", () => {
    expect(carryOver(0, 1, 2)).toBe(0);
  });
  it("남은 1 → 0", () => {
    expect(carryOver(1, 1, 2)).toBe(0);
  });
  it("남은 10 → 5", () => {
    expect(carryOver(10, 1, 2)).toBe(5);
  });
  it("음수 → 0", () => {
    expect(carryOver(-3, 1, 2)).toBe(0);
  });
  it("1/3 비율 남은 10 → 3", () => {
    expect(carryOver(10, 1, 3)).toBe(3);
  });
});

describe("pointsForRound", () => {
  it("base + carry", () => {
    expect(pointsForRound(10, 2)).toBe(12);
  });
  it("음수 carry 보호", () => {
    expect(pointsForRound(10, -5)).toBe(10);
  });
});

describe("canBidThisRound", () => {
  it("최소 자격 통과", () => {
    expect(canBidThisRound(3, 3, 1)).toBe(true);
  });
  it("자격 미달", () => {
    expect(canBidThisRound(2, 3, 1)).toBe(false);
  });
});
