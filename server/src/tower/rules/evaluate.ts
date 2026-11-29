/**
 * Tower of Equations — 수식 평가 (pure).
 *
 * 수식 구조: [digit] [op][op]...[op]
 *   예: [7] [×6] [−3] [+2]  →  7 × 6 − 3 + 2 = 41
 *
 * 연산자 우선순위:
 *   ^           (지수, 우결합)
 *   * / %       (곱 나눗셈 나머지)
 *   + -         (덧셈 뺄셈)
 *
 * 모든 중간값은 정수로 다루기 위해 BigInt 사용.
 * 나누기는 "결과가 정수인 경우만" 허용 (수식 양궁과 동일한 안전 전략, Tower 는 더 단순).
 *
 * 0 으로 나누기 / 음수 지수 / %0 등은 Invalid.
 */

import type { Block, Operator } from "./blocks";
import { isValidFormulaStructure } from "./blocks";

export type EvalResult =
  | { ok: true; value: bigint }
  | { ok: false; error: string };

type Token =
  | { kind: "num"; value: bigint }
  | { kind: "op"; op: Operator };

function tokenize(blocks: Block[]): Token[] {
  const out: Token[] = [];
  for (const b of blocks) {
    if (b.kind === "digit") {
      out.push({ kind: "num", value: BigInt(b.value) });
    } else {
      out.push({ kind: "op", op: b.op });
      out.push({ kind: "num", value: BigInt(b.value) });
    }
  }
  return out;
}

const PREC: Record<Operator, number> = {
  "^": 3,
  "*": 2,
  "/": 2,
  "%": 2,
  "+": 1,
  "-": 1,
};

const RIGHT_ASSOC: Record<Operator, boolean> = {
  "^": true,
  "*": false,
  "/": false,
  "%": false,
  "+": false,
  "-": false,
};

/** Shunting-yard: infix → RPN. */
function toRPN(tokens: Token[]): Token[] {
  const output: Token[] = [];
  const ops: Token[] = [];
  for (const t of tokens) {
    if (t.kind === "num") {
      output.push(t);
      continue;
    }
    // op
    while (ops.length > 0) {
      const top = ops[ops.length - 1];
      if (top.kind !== "op") break;
      const topPrec = PREC[top.op];
      const curPrec = PREC[t.op];
      if (topPrec > curPrec || (topPrec === curPrec && !RIGHT_ASSOC[t.op])) {
        output.push(ops.pop()!);
      } else {
        break;
      }
    }
    ops.push(t);
  }
  while (ops.length > 0) output.push(ops.pop()!);
  return output;
}

/** 지수 가드: |exp| <= 20, exp >= 0. */
const MAX_EXP = 20;
/** 결과 절대값 가드: 10^12 (랜덤 문제 범위를 벗어나는 폭주 방지). */
const MAX_ABS = 1_000_000_000_000n;

function applyOp(a: bigint, b: bigint, op: Operator): EvalResult {
  switch (op) {
    case "+":
      return { ok: true, value: a + b };
    case "-":
      return { ok: true, value: a - b };
    case "*":
      return { ok: true, value: a * b };
    case "/": {
      if (b === 0n) return { ok: false, error: "div_by_zero" };
      if (a % b !== 0n) return { ok: false, error: "not_integer_div" };
      return { ok: true, value: a / b };
    }
    case "%": {
      if (b === 0n) return { ok: false, error: "mod_by_zero" };
      // bigint %: JS 는 truncated. 정수 나머지 그대로 사용.
      return { ok: true, value: a % b };
    }
    case "^": {
      if (b < 0n) return { ok: false, error: "negative_exponent" };
      if (b > BigInt(MAX_EXP)) return { ok: false, error: "exponent_too_large" };
      // 0^0 은 1 로 정의 (JS 관례).
      let result = 1n;
      let base = a;
      let exp = b;
      while (exp > 0n) {
        if (exp % 2n === 1n) {
          result *= base;
          if (abs(result) > MAX_ABS) return { ok: false, error: "overflow" };
        }
        exp /= 2n;
        if (exp > 0n) {
          base *= base;
          if (abs(base) > MAX_ABS) return { ok: false, error: "overflow" };
        }
      }
      return { ok: true, value: result };
    }
  }
}

function abs(x: bigint): bigint {
  return x < 0n ? -x : x;
}

function evalRPN(rpn: Token[]): EvalResult {
  const stack: bigint[] = [];
  for (const t of rpn) {
    if (t.kind === "num") {
      stack.push(t.value);
      continue;
    }
    const b = stack.pop();
    const a = stack.pop();
    if (a === undefined || b === undefined) {
      return { ok: false, error: "malformed" };
    }
    const r = applyOp(a, b, t.op);
    if (!r.ok) return r;
    if (abs(r.value) > MAX_ABS) return { ok: false, error: "overflow" };
    stack.push(r.value);
  }
  if (stack.length !== 1) return { ok: false, error: "malformed" };
  return { ok: true, value: stack[0] };
}

/**
 * 블록 열(위→아래 순서)을 평가해 결과 반환.
 * 구조 검증 + 평가 + 범위 체크 포함.
 */
export function evaluateFormula(blocks: Block[]): EvalResult {
  if (!isValidFormulaStructure(blocks)) {
    return { ok: false, error: "invalid_structure" };
  }
  const tokens = tokenize(blocks);
  const rpn = toRPN(tokens);
  return evalRPN(rpn);
}

/**
 * 결과가 target 과 일치하는지 체크.
 */
export function matchesTarget(blocks: Block[], target: number): boolean {
  const r = evaluateFormula(blocks);
  if (!r.ok) return false;
  return r.value === BigInt(target);
}
