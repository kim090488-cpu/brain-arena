/**
 * BigInt 분자/분모 유리수.
 *   - 모든 수식 중간값을 오차 없이 표현하기 위함.
 *   - 분모는 항상 양수로 정규화하고 gcd로 약분.
 */

export class RationalError extends Error {
  constructor(message: string, public code: string) {
    super(message);
    this.name = "RationalError";
  }
}

function absBig(x: bigint): bigint {
  return x < 0n ? -x : x;
}

function gcdBig(a: bigint, b: bigint): bigint {
  a = absBig(a);
  b = absBig(b);
  while (b !== 0n) {
    [a, b] = [b, a % b];
  }
  return a === 0n ? 1n : a;
}

export class Rational {
  public n: bigint;
  public d: bigint;

  constructor(n: bigint | number, d: bigint | number = 1) {
    let nn = typeof n === "bigint" ? n : BigInt(n);
    let dd = typeof d === "bigint" ? d : BigInt(d);
    if (dd === 0n) throw new RationalError("0으로 나눌 수 없습니다.", "div_zero");
    if (dd < 0n) {
      nn = -nn;
      dd = -dd;
    }
    const g = gcdBig(nn, dd);
    this.n = nn / g;
    this.d = dd / g;
  }

  isZero(): boolean {
    return this.n === 0n;
  }

  isInteger(): boolean {
    return this.d === 1n;
  }

  isNegative(): boolean {
    return this.n < 0n;
  }

  add(o: Rational): Rational {
    return new Rational(this.n * o.d + o.n * this.d, this.d * o.d);
  }
  sub(o: Rational): Rational {
    return new Rational(this.n * o.d - o.n * this.d, this.d * o.d);
  }
  mul(o: Rational): Rational {
    return new Rational(this.n * o.n, this.d * o.d);
  }
  div(o: Rational): Rational {
    if (o.isZero()) throw new RationalError("0으로 나눌 수 없습니다.", "div_zero");
    return new Rational(this.n * o.d, this.d * o.n);
  }

  /** 정수 지수만. 지수 | e | ≤ 20 체크는 호출자(evaluator) 책임. */
  powInt(exp: bigint): Rational {
    if (exp === 0n) {
      if (this.isZero()) throw new RationalError("0^0은 정의되지 않습니다.", "pow_zero_zero");
      return new Rational(1n);
    }
    if (exp < 0n) {
      if (this.isZero()) throw new RationalError("0의 음수 거듭제곱은 불가.", "div_zero");
      return new Rational(this.d ** -exp, this.n ** -exp);
    }
    return new Rational(this.n ** exp, this.d ** exp);
  }

  /** √(this). this가 유리수 제곱수일 때만 정확한 Rational 반환. 아니면 throw. */
  sqrt(): Rational {
    if (this.isNegative()) throw new RationalError("음수의 제곱근은 허용되지 않습니다.", "sqrt_negative");
    const sn = isqrt(this.n);
    if (sn * sn !== this.n) throw new RationalError("무리수 결과가 나오는 √는 허용되지 않습니다.", "sqrt_irrational");
    const sd = isqrt(this.d);
    if (sd * sd !== this.d) throw new RationalError("무리수 결과가 나오는 √는 허용되지 않습니다.", "sqrt_irrational");
    return new Rational(sn, sd);
  }

  /** this에 해당하는 비음의 정수가 있으면 반환, 아니면 null. factorial 입력 체크용. */
  toNonNegativeInt(): bigint | null {
    if (!this.isInteger()) return null;
    if (this.n < 0n) return null;
    return this.n;
  }

  equals(o: Rational): boolean {
    return this.n === o.n && this.d === o.d;
  }

  toString(): string {
    if (this.d === 1n) return this.n.toString();
    return `${this.n}/${this.d}`;
  }
}

/** 정수 제곱근(floor). 음수 입력은 호출자가 보장. */
function isqrt(n: bigint): bigint {
  if (n < 0n) throw new RationalError("음수의 isqrt", "sqrt_negative");
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
}

export function factorialBig(k: bigint): bigint {
  if (k < 0n) throw new RationalError("팩토리얼은 0 이상 정수에만 허용됩니다.", "factorial_negative");
  let out = 1n;
  for (let i = 2n; i <= k; i++) out *= i;
  return out;
}
