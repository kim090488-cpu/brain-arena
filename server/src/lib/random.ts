/**
 * 서버 사이드 RNG. Math.random으로 충분하지만 치팅 방지를 위해
 * 호출 지점을 한 군데로 모아둔다 (주사위, 보너스/패널티 수치, 랜덤 이벤트).
 */

export function rollDice(): number {
  return 1 + Math.floor(Math.random() * 6);
}

export function randInt(minInclusive: number, maxInclusive: number): number {
  const lo = Math.min(minInclusive, maxInclusive);
  const hi = Math.max(minInclusive, maxInclusive);
  return lo + Math.floor(Math.random() * (hi - lo + 1));
}

export function pickRandom<T>(arr: readonly T[]): T {
  if (arr.length === 0) throw new Error("pickRandom: empty array");
  return arr[Math.floor(Math.random() * arr.length)];
}
