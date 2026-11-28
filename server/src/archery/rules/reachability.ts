/**
 * "1~6 중 중복 허용 4-조합"으로 특정 정수를 만들 수 있는지 판정하는 유틸.
 *   - subset(크기 1..4) × permutation × 이분할 재귀로 가능한 Rational 결과를 열거.
 *   - factorial(≤12) 과 √(정확 유리수)도 결과에 변형 추가.
 *   - 과녁 숫자 풀이 **실제로 만들 수 있는 수만 포함하는지** 테스트에 쓴다.
 *
 * 비용: 1~6에서 뽑는 4-multiset은 126개, 각 multiset별 체크는 수십 ms. pool 확인용이라 OK.
 */

import { Rational, factorialBig } from "../../lib/formula/rational";

const POW_LIMIT = 20n;
const MAG_LIMIT = 1_000_000n; // target range에 쓰이는 수는 ≤ 1000 정도라 충분

function cap(r: Rational): Rational | null {
  const abs = r.n < 0n ? -r.n : r.n;
  if (abs > MAG_LIMIT || r.d > MAG_LIMIT) return null;
  return r;
}

function computeAll(arr: ReadonlyArray<number>): Rational[] {
  if (arr.length === 1) return [new Rational(BigInt(arr[0]))];
  const out: Rational[] = [];
  for (let i = 1; i < arr.length; i++) {
    const left = computeAll(arr.slice(0, i));
    const right = computeAll(arr.slice(i));
    for (const a of left) {
      for (const b of right) {
        push(out, a.add(b));
        push(out, a.sub(b));
        push(out, a.mul(b));
        try {
          push(out, a.div(b));
        } catch {
          /* ignore div0 */
        }
        if (b.isInteger()) {
          const absExp = b.n < 0n ? -b.n : b.n;
          if (absExp <= POW_LIMIT) {
            try {
              push(out, a.powInt(b.n));
            } catch {
              /* ignore */
            }
          }
        }
      }
    }
  }
  return out;
}

function push(out: Rational[], r: Rational) {
  const c = cap(r);
  if (c) out.push(c);
}

function permutations<T>(arr: ReadonlyArray<T>): T[][] {
  if (arr.length <= 1) return [[...arr]];
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i++) {
    const rest = [...arr.slice(0, i), ...arr.slice(i + 1)];
    for (const p of permutations(rest)) out.push([arr[i], ...p]);
  }
  return out;
}

function nonEmptySubsets<T>(arr: ReadonlyArray<T>): T[][] {
  const n = arr.length;
  const out: T[][] = [];
  for (let mask = 1; mask < 1 << n; mask++) {
    const s: T[] = [];
    for (let i = 0; i < n; i++) if (mask & (1 << i)) s.push(arr[i]);
    out.push(s);
  }
  return out;
}

/** 특정 target이 cards 일부(1~ cards.length 개)로 만들 수 있는지. unary(!, √)까지 1단계 적용. */
export function canMake(target: number, cards: ReadonlyArray<number>): boolean {
  const T = BigInt(target);
  for (const sub of nonEmptySubsets(cards)) {
    for (const perm of permutations(sub)) {
      const results = computeAll(perm);
      for (const r of results) {
        if (r.isInteger() && r.n === T) return true;
        // factorial
        const k = r.toNonNegativeInt();
        if (k !== null && k <= 12n) {
          if (factorialBig(k) === T) return true;
        }
        // sqrt
        try {
          const s = r.sqrt();
          if (s.isInteger() && s.n === T) return true;
        } catch {
          /* ignore */
        }
      }
    }
  }
  return false;
}

let REACHABLE_CACHE: Set<number> | null = null;

/** 1~6 중복 허용 4-multiset을 모두 돌려 생성 가능한 양의 정수(≤2000)를 전부 모은다. */
function computeReachable(): Set<number> {
  const s = new Set<number>();
  const UPPER = 2000n;
  for (let a = 1; a <= 6; a++) {
    for (let b = a; b <= 6; b++) {
      for (let c = b; c <= 6; c++) {
        for (let d = c; d <= 6; d++) {
          const cards = [a, b, c, d];
          for (const sub of nonEmptySubsets(cards)) {
            for (const perm of permutations(sub)) {
              const results = computeAll(perm);
              for (const r of results) {
                if (r.isInteger() && r.n >= 1n && r.n <= UPPER) s.add(Number(r.n));
                const k = r.toNonNegativeInt();
                if (k !== null && k <= 12n) {
                  const f = factorialBig(k);
                  if (f >= 1n && f <= UPPER) s.add(Number(f));
                }
                try {
                  const sq = r.sqrt();
                  if (sq.isInteger() && sq.n >= 1n && sq.n <= UPPER) s.add(Number(sq.n));
                } catch {
                  /* ignore */
                }
              }
            }
          }
        }
      }
    }
  }
  return s;
}

/**
 * target이 1~6 중복 허용 **4-multiset 어느 하나** 로라도 만들 수 있는지.
 * pool 큐레이션 검증용. 첫 호출 시 전체 reachable 집합을 precompute하고 이후는 O(1) lookup.
 */
export function isReachableByAnyFourCards(target: number): boolean {
  if (!REACHABLE_CACHE) REACHABLE_CACHE = computeReachable();
  return REACHABLE_CACHE.has(target);
}
