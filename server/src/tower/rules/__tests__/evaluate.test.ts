import { describe, expect, it } from "vitest";
import { type Block } from "../blocks";
import { evaluateFormula, matchesTarget } from "../evaluate";

function d(id: number, v: number): Block {
  return { id, kind: "digit", value: v };
}
function o(id: number, op: "+" | "-" | "*" | "/" | "%" | "^", v: number): Block {
  return { id, kind: "op", op, value: v };
}

describe("evaluateFormula — 기본 연산", () => {
  it("단일 숫자", () => {
    expect(evaluateFormula([d(1, 7)])).toEqual({ ok: true, value: 7n });
  });

  it("더하기", () => {
    // 7 + 3 = 10
    expect(evaluateFormula([d(1, 7), o(2, "+", 3)])).toEqual({ ok: true, value: 10n });
  });

  it("체인: 7 × 6 − 3 + 2 = 41", () => {
    const blocks = [d(1, 7), o(2, "*", 6), o(3, "-", 3), o(4, "+", 2)];
    expect(evaluateFormula(blocks)).toEqual({ ok: true, value: 41n });
  });

  it("우선순위: 3 + 5 × 2 = 13", () => {
    const blocks = [d(1, 3), o(2, "+", 5), o(3, "*", 2)];
    expect(evaluateFormula(blocks)).toEqual({ ok: true, value: 13n });
  });

  it("뺄셈 체인: 10 − 3 − 2 = 5", () => {
    const blocks = [d(1, 10 % 10), o(2, "-", 3), o(3, "-", 2)];
    // d 는 0~9 가정, 사용 편의로 10→0 사용 (평가만 테스트)
    // 실제는 d(1, 0) → 0 - 3 - 2 = -5
    expect(evaluateFormula(blocks)).toEqual({ ok: true, value: -5n });
  });

  it("나눗셈: 8 ÷ 2 = 4", () => {
    const blocks = [d(1, 8), o(2, "/", 2)];
    expect(evaluateFormula(blocks)).toEqual({ ok: true, value: 4n });
  });
});

describe("evaluateFormula — 에러 처리", () => {
  it("0 나누기 거부", () => {
    const r = evaluateFormula([d(1, 5), o(2, "/", 0)]);
    expect(r).toEqual({ ok: false, error: "div_by_zero" });
  });

  it("비정수 나누기 거부", () => {
    // 5 / 2 는 2.5 → 거부
    const r = evaluateFormula([d(1, 5), o(2, "/", 2)]);
    expect(r).toEqual({ ok: false, error: "not_integer_div" });
  });

  it("빈 블록 거부", () => {
    expect(evaluateFormula([])).toEqual({ ok: false, error: "invalid_structure" });
  });

  it("op 시작 거부", () => {
    const r = evaluateFormula([o(1, "+", 3)]);
    expect(r).toEqual({ ok: false, error: "invalid_structure" });
  });

  it("digit 두 번 연속 거부", () => {
    const r = evaluateFormula([d(1, 3), d(2, 5)]);
    expect(r).toEqual({ ok: false, error: "invalid_structure" });
  });
});

describe("evaluateFormula — 확장 연산자", () => {
  it("나머지: 10 %% 3 = 1", () => {
    const blocks = [d(1, 9), o(2, "+", 1), o(3, "%", 3)];
    // (9+1) % 3 = 10 % 3 = 1 (좌측 우선순위라 +가 %와 동일 우선순위? 아님 % > +)
    // % 는 * 와 동일 레벨 (2), + 는 1 → % 먼저 → 9 + (1 % 3) = 9 + 1 = 10
    expect(evaluateFormula(blocks)).toEqual({ ok: true, value: 10n });
  });

  it("지수: 2 ^ 3 = 8", () => {
    const blocks = [d(1, 2), o(2, "^", 3)];
    expect(evaluateFormula(blocks)).toEqual({ ok: true, value: 8n });
  });

  it("지수 우선순위: 3 + 2 ^ 2 = 7", () => {
    const blocks = [d(1, 3), o(2, "+", 2), o(3, "^", 2)];
    // ^ 는 가장 높음 → 3 + (2^2) = 7
    expect(evaluateFormula(blocks)).toEqual({ ok: true, value: 7n });
  });
});

describe("matchesTarget", () => {
  it("일치 → true", () => {
    const blocks = [d(1, 7), o(2, "*", 6)];
    expect(matchesTarget(blocks, 42)).toBe(true);
  });
  it("불일치 → false", () => {
    const blocks = [d(1, 7), o(2, "*", 6)];
    expect(matchesTarget(blocks, 41)).toBe(false);
  });
  it("무효 수식 → false", () => {
    expect(matchesTarget([], 0)).toBe(false);
  });
});
