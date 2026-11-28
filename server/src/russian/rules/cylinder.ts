/**
 * 러시안 룰렛 실린더 유틸.
 *   실린더는 boolean[] (true = 총알, false = 빈칸).
 *   포인터는 다음에 격발될 칸 인덱스.
 */

export function createCylinder(
  slots: number,
  bullets: number,
  rng: () => number = Math.random,
): boolean[] {
  if (bullets < 0 || bullets > slots) {
    throw new Error(`invalid bullets=${bullets} slots=${slots}`);
  }
  const cyl = new Array<boolean>(slots).fill(false);
  let placed = 0;
  while (placed < bullets) {
    const idx = Math.floor(rng() * slots);
    if (!cyl[idx]) {
      cyl[idx] = true;
      placed += 1;
    }
  }
  return cyl;
}

export function shuffleCylinder(
  cyl: boolean[],
  rng: () => number = Math.random,
): boolean[] {
  const a = [...cyl];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function swapSlots(cyl: boolean[], a: number, b: number): boolean[] {
  const r = [...cyl];
  [r[a], r[b]] = [r[b], r[a]];
  return r;
}
