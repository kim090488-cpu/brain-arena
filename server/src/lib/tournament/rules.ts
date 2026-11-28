/**
 * 대회(tournament) 순수 로직 — 서버 복사본.
 * web/src/lib/tournament/rules.ts 와 1:1 동기화 유지.
 */

import { GAME_LIMITS, type GameType } from "./games";

export type SplitResult =
  | { ok: true; sizes: number[]; byes: number }
  | { ok: false; reason: "too_few" | "no_game_fit" };

export function splitIntoGroups(n: number, game: GameType): SplitResult {
  const { min, max } = GAME_LIMITS[game];
  if (n < min) return { ok: false, reason: "too_few" };

  let g = Math.max(1, Math.ceil(n / max));
  while (g >= 1) {
    const sizes: number[] = [];
    const base = Math.floor(n / g);
    const extra = n % g;
    for (let i = 0; i < g; i++) sizes.push(base + (i < extra ? 1 : 0));
    const allInRange = sizes.every((s) => s >= min && s <= max);
    if (allInRange) return { ok: true, sizes, byes: 0 };
    g -= 1;
  }

  // 1:1 전용 게임 + 홀수 → 1명 부전승
  if (min === 2 && max === 2 && n % 2 === 1 && n >= 3) {
    const pairCount = (n - 1) / 2;
    const sizes = Array.from({ length: pairCount }, () => 2);
    return { ok: true, sizes, byes: 1 };
  }

  return { ok: false, reason: "no_game_fit" };
}

export function assignToGroups(userIds: string[], sizes: number[]): string[][] {
  const out: string[][] = [];
  let cursor = 0;
  for (const s of sizes) {
    out.push(userIds.slice(cursor, cursor + s));
    cursor += s;
  }
  return out;
}

export type RoundResultInput = {
  userId: string;
  groupIndex: number;
  rankInGroup: number;
  pointsThisRound: number;
  prevCumulative: number;
};

export type RoundResultOutput = {
  userId: string;
  groupIndex: number;
  rankInGroup: number;
  points: number;
  newCumulative: number;
  eliminated: boolean;
};

export function resolveRound(
  inputs: ReadonlyArray<RoundResultInput>,
  eliminationPerRound: number,
): RoundResultOutput[] {
  const base: RoundResultOutput[] = inputs.map((r) => ({
    userId: r.userId,
    groupIndex: r.groupIndex,
    rankInGroup: r.rankInGroup,
    points: r.pointsThisRound,
    newCumulative: r.prevCumulative + r.pointsThisRound,
    eliminated: false,
  }));

  const sorted = [...base].sort((a, b) => {
    if (a.newCumulative !== b.newCumulative) return a.newCumulative - b.newCumulative;
    if (a.rankInGroup !== b.rankInGroup) return b.rankInGroup - a.rankInGroup;
    return a.userId.localeCompare(b.userId);
  });
  const nElim = Math.min(eliminationPerRound, Math.max(0, inputs.length - 1));
  const eliminatedIds = new Set(sorted.slice(0, nElim).map((r) => r.userId));
  for (const r of base) if (eliminatedIds.has(r.userId)) r.eliminated = true;
  return base;
}

export type DeathmatchInput = {
  userId: string;
  cumulative: number;
};
export type DeathmatchSelection =
  | { ok: true; userIds: string[] }
  | { ok: false; reason: "too_few" };

/**
 * 데스매치 대상 선정 — 직전 main 라운드 집계 후 cumulative 하위 (elim*2)명.
 * 반환 순서: cumulative 오름차순(하위1→하위2→...). 짝 매칭 그대로 쓰면 "하위끼리".
 */
export function selectDeathmatchCandidates(
  survivors: ReadonlyArray<DeathmatchInput>,
  eliminationPerRound: number,
): DeathmatchSelection {
  const needed = eliminationPerRound * 2;
  if (survivors.length < needed) return { ok: false, reason: "too_few" };
  const sorted = [...survivors].sort((a, b) => {
    if (a.cumulative !== b.cumulative) return a.cumulative - b.cumulative;
    return a.userId.localeCompare(b.userId);
  });
  return { ok: true, userIds: sorted.slice(0, needed).map((s) => s.userId) };
}
