/**
 * 보너스: 같은 링에서 **원형 인접** 3칸을 한 팀이 모두 차지하면 +2점.
 * 같은 칸은 오직 하나의 보너스에만 쓰일 수 있다(겹침 금지).
 *
 * 알고리즘: 각 링에 대해 index 0부터 greedy로 스캔.
 *   [i, i+1, i+2] 셋이 같은 소유자이고 셋 다 아직 소비되지 않았다면 보너스 적용.
 *   원형이지만 greedy 왼쪽부터로 결정적 결과를 만든다.
 */

import { RING_COUNT, RING_SIZES } from "./target";

export type Team = "a" | "b";
export type Ownership = ReadonlyArray<Team | null>; // 길이 = sum(RING_SIZES) = 40, cell 순서

export type Bonus = {
  ring: number;
  owner: Team;
  indices: [number, number, number]; // cell 내 index (링 내부 인덱스)
};

export function offsetOf(ring: number): number {
  let off = 0;
  for (let r = 0; r < ring; r++) off += RING_SIZES[r];
  return off;
}

export function ownershipAt(
  ownership: Ownership,
  ring: number,
  idx: number,
): Team | null {
  const size = RING_SIZES[ring];
  const i = ((idx % size) + size) % size;
  return ownership[offsetOf(ring) + i] ?? null;
}

export function computeBonuses(ownership: Ownership): Bonus[] {
  const out: Bonus[] = [];
  for (let r = 0; r < RING_COUNT; r++) {
    const size = RING_SIZES[r];
    const off = offsetOf(r);
    const used = new Array<boolean>(size).fill(false);
    for (let start = 0; start < size; start++) {
      const i0 = start % size;
      const i1 = (start + 1) % size;
      const i2 = (start + 2) % size;
      if (used[i0] || used[i1] || used[i2]) continue;
      const a = ownership[off + i0];
      const b = ownership[off + i1];
      const c = ownership[off + i2];
      if (a && a === b && a === c) {
        out.push({ ring: r, owner: a, indices: [i0, i1, i2] });
        used[i0] = used[i1] = used[i2] = true;
      }
    }
  }
  return out;
}

/** 소유권 + 각 셀의 기본 점수 합산 → 팀별 총점. */
export function totalScore(
  ownership: Ownership,
  ringPoints: ReadonlyArray<number>,
): { a: number; b: number; bonuses: Bonus[] } {
  let a = 0;
  let b = 0;
  for (let r = 0; r < RING_COUNT; r++) {
    const off = offsetOf(r);
    for (let i = 0; i < RING_SIZES[r]; i++) {
      const owner = ownership[off + i];
      if (owner === "a") a += ringPoints[r];
      else if (owner === "b") b += ringPoints[r];
    }
  }
  const bonuses = computeBonuses(ownership);
  for (const bn of bonuses) {
    if (bn.owner === "a") a += 2;
    else b += 2;
  }
  return { a, b, bonuses };
}
