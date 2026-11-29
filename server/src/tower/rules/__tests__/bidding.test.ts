import { describe, expect, it } from "vitest";
import {
  currentMinBid,
  isBiddingDone,
  selectChallenger,
  validateBid,
  type BidEntry,
} from "../bidding";

describe("validateBid", () => {
  const passed = new Set<string>();
  const bounds = { lower: 2, upper: 20 };

  it("범위 하한 미만 거부", () => {
    const r = validateBid(1, [], passed, "a", bounds.lower, bounds.upper);
    expect(r).toEqual({ ok: false, reason: "below_lower" });
  });

  it("범위 상한 초과 거부", () => {
    const r = validateBid(21, [], passed, "a", bounds.lower, bounds.upper);
    expect(r).toEqual({ ok: false, reason: "above_upper" });
  });

  it("빈 선언 리스트에서는 범위 내면 OK", () => {
    const r = validateBid(10, [], passed, "a", bounds.lower, bounds.upper);
    expect(r).toEqual({ ok: true });
  });

  it("현재 최저 이상이면 거부", () => {
    const bids: BidEntry[] = [{ userId: "b", value: 5, seq: 1 }];
    const r = validateBid(5, bids, passed, "a", bounds.lower, bounds.upper);
    expect(r).toEqual({ ok: false, reason: "not_lower_than_current" });
  });

  it("현재 최저보다 낮으면 OK", () => {
    const bids: BidEntry[] = [{ userId: "b", value: 5, seq: 1 }];
    const r = validateBid(4, bids, passed, "a", bounds.lower, bounds.upper);
    expect(r).toEqual({ ok: true });
  });

  it("패스한 플레이어는 선언 불가", () => {
    const passed = new Set(["a"]);
    const r = validateBid(3, [], passed, "a", bounds.lower, bounds.upper);
    expect(r).toEqual({ ok: false, reason: "passed_already" });
  });

  it("정수 아님 거부", () => {
    const r = validateBid(3.5, [], passed, "a", bounds.lower, bounds.upper);
    expect(r.ok).toBe(false);
  });
});

describe("currentMinBid", () => {
  it("빈 배열 → null", () => {
    expect(currentMinBid([])).toBeNull();
  });
  it("여러 선언 중 최소", () => {
    const bids: BidEntry[] = [
      { userId: "a", value: 8, seq: 1 },
      { userId: "b", value: 5, seq: 2 },
      { userId: "c", value: 7, seq: 3 },
    ];
    expect(currentMinBid(bids)).toBe(5);
  });
});

describe("selectChallenger", () => {
  it("최저 선언자 선택", () => {
    const bids: BidEntry[] = [
      { userId: "a", value: 8, seq: 1 },
      { userId: "b", value: 5, seq: 2 },
    ];
    expect(selectChallenger(bids)?.userId).toBe("b");
  });

  it("동률 시 먼저 선언한 쪽 (seq 작음)", () => {
    const bids: BidEntry[] = [
      { userId: "a", value: 5, seq: 2 },
      { userId: "b", value: 5, seq: 1 },
    ];
    expect(selectChallenger(bids)?.userId).toBe("b");
  });

  it("빈 배열 → null", () => {
    expect(selectChallenger([])).toBeNull();
  });
});

describe("isBiddingDone", () => {
  it("전원 pass → true", () => {
    const activeUsers = ["a", "b"];
    const passed = new Set(["a", "b"]);
    expect(isBiddingDone(activeUsers, passed, [])).toBe(true);
  });

  it("1명 남고 그 사람이 선언했으면 → true", () => {
    const activeUsers = ["a", "b"];
    const passed = new Set(["b"]);
    const bids: BidEntry[] = [{ userId: "a", value: 5, seq: 1 }];
    expect(isBiddingDone(activeUsers, passed, bids)).toBe(true);
  });

  it("1명 남았지만 선언 안 했으면 → false", () => {
    const activeUsers = ["a", "b"];
    const passed = new Set(["b"]);
    expect(isBiddingDone(activeUsers, passed, [])).toBe(false);
  });

  it("2명 이상 아직 활성이면 → false", () => {
    const activeUsers = ["a", "b", "c"];
    const passed = new Set<string>();
    expect(isBiddingDone(activeUsers, passed, [])).toBe(false);
  });
});
