/**
 * AST → Rational 평가 + 안전 제한.
 *
 * 제한:
 *   - 팩토리얼: 0 이상 정수 ≤ 12
 *   - 거듭제곱 지수: 정수이고 |e| ≤ 20, 결과 |n|, |d| ≤ 10^12
 *   - 결과 크기 제한: 모든 중간값의 |n|, |d| ≤ 10^12 (오버플로우 방지)
 *   - 루트: 정확한 유리수일 때만 (Rational.sqrt)
 */

import { Ast } from "./parser";
import { Rational, RationalError, factorialBig } from "./rational";

export class EvalError extends Error {
  constructor(message: string, public code: string) {
    super(message);
    this.name = "EvalError";
  }
}

const MAX_FACTORIAL = 12n;
const MAX_POW_ABS = 20n;
const MAX_MAGNITUDE = 1_000_000_000_000n; // 10^12

export type EvalResult = {
  value: Rational;
  usedNumbers: number[]; // 평가 중 사용된 숫자 리터럴 (중복 포함)
};

export function evaluateAst(ast: Ast): EvalResult {
  const used: number[] = [];
  const value = evalNode(ast, used);
  return { value, usedNumbers: used };
}

function checkMag(r: Rational): Rational {
  const absN = r.n < 0n ? -r.n : r.n;
  if (absN > MAX_MAGNITUDE || r.d > MAX_MAGNITUDE) {
    throw new EvalError("중간값이 너무 큽니다.", "too_large");
  }
  return r;
}

function evalNode(ast: Ast, used: number[]): Rational {
  try {
    switch (ast.type) {
      case "num": {
        used.push(ast.value);
        return new Rational(BigInt(ast.value));
      }
      case "neg": {
        const v = evalNode(ast.expr, used);
        return checkMag(new Rational(-v.n, v.d));
      }
      case "bin": {
        const a = evalNode(ast.left, used);
        const b = evalNode(ast.right, used);
        let out: Rational;
        if (ast.op === "+") out = a.add(b);
        else if (ast.op === "-") out = a.sub(b);
        else if (ast.op === "*") out = a.mul(b);
        else if (ast.op === "/") out = a.div(b);
        else {
          // ^
          if (!b.isInteger()) throw new EvalError("지수는 정수여야 합니다.", "pow_non_integer");
          const expAbs = b.n < 0n ? -b.n : b.n;
          if (expAbs > MAX_POW_ABS) throw new EvalError("지수의 절댓값이 너무 큽니다.", "pow_too_large");
          out = a.powInt(b.n);
        }
        return checkMag(out);
      }
      case "sqrt": {
        const v = evalNode(ast.expr, used);
        return checkMag(v.sqrt());
      }
      case "fact": {
        const v = evalNode(ast.expr, used);
        const k = v.toNonNegativeInt();
        if (k === null) throw new EvalError("팩토리얼은 0 이상 정수에만 허용됩니다.", "factorial_non_integer");
        if (k > MAX_FACTORIAL) throw new EvalError("팩토리얼은 12 이하 정수에만 허용됩니다.", "factorial_too_large");
        return checkMag(new Rational(factorialBig(k)));
      }
    }
  } catch (e) {
    if (e instanceof RationalError) {
      throw new EvalError(e.message, e.code);
    }
    throw e;
  }
}
