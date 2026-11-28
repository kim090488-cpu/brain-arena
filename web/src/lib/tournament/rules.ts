/**
 * 대회(tournament) 순수 로직.
 *   - 생존자 N명 → 해당 라운드 게임의 min/max에 맞춰 그룹 분할
 *   - 라운드 집계 결과로 꼴찌 탈락 판정
 */

import { GAME_LIMITS, type GameType } from "../games";

export type SplitResult =
  | { ok: true; sizes: number[]; byes: number } // 각 그룹 크기 + 부전승 인원(1:1 전용 게임 + 홀수일 때만 > 0)
  | { ok: false; reason: "too_few" | "no_game_fit" };

/**
 * N명을 game의 [min, max] 범위에 맞춰 그룹으로 분할한다.
 * 균등 분할 전략: g = ceil(N / max), 각 그룹 크기 = floor(N/g) + (나머지 분배).
 * 최소 크기가 min 미만이면 g를 줄여서 재시도. 1그룹까지 내려와도 안 되면 fail.
 *
 * 특수 케이스 — 1:1 전용 게임 (min=max=2) + 홀수 N:
 *   N=7, 흑과백(2,2) → [2,2,2] + byes=1 (랜덤 1명 부전승)
 *   짝수 N은 bye 없음(byes=0).
 *
 * 예:
 *   N=8, 흑과백(2,2) → [2,2,2,2] byes=0
 *   N=7, 흑과백(2,2) → [2,2,2]   byes=1
 *   N=8, 러시안(4,6) → [4,4]     byes=0
 *   N=3, 러시안(4,6) → too_few
 */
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

  // 1:1 전용 게임 + 홀수 → 1명 부전승으로 짝수 매칭 가능
  if (min === 2 && max === 2 && n % 2 === 1 && n >= 3) {
    const pairCount = (n - 1) / 2;
    const sizes = Array.from({ length: pairCount }, () => 2);
    return { ok: true, sizes, byes: 1 };
  }

  return { ok: false, reason: "no_game_fit" };
}

/**
 * 생존자를 결정론적으로 그룹에 배정한다.
 *   - 입력: 생존 user_id 배열(랜덤 셔플된 상태로 넘기면 됨)
 *   - 출력: [[userIds in group 0], [userIds in group 1], ...]
 */
export function assignToGroups(userIds: string[], sizes: number[]): string[][] {
  const out: string[][] = [];
  let cursor = 0;
  for (const s of sizes) {
    out.push(userIds.slice(cursor, cursor + s));
    cursor += s;
  }
  return out;
}

/**
 * 라운드 집계 입력:
 *   - 각 그룹의 (userId, rank_in_group, points_awarded)
 *   - 플레이어의 current cumulative_points (새 라운드 반영 전)
 * 출력:
 *   - 각 플레이어의 new cumulative, 그룹 내 랭크
 *   - eliminationPerRound 명이 탈락 (cumulative 기준 하위)
 *   - tie-break: 그룹 내 rank 높은(=하위) → cumulative 낮은 → 그래도 같으면 userId 사전순(결정론)
 */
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
  points: number; // 이 라운드 획득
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

  // 탈락 선정: cumulative 낮은 순 → 그룹 내 랭크 큰(=하위) 순 → userId 사전순
  const sorted = [...base].sort((a, b) => {
    if (a.newCumulative !== b.newCumulative) return a.newCumulative - b.newCumulative;
    if (a.rankInGroup !== b.rankInGroup) return b.rankInGroup - a.rankInGroup;
    return a.userId.localeCompare(b.userId);
  });
  const nElim = Math.min(eliminationPerRound, Math.max(0, inputs.length - 1));
  // "생존자 ≥ 1 유지"가 아니라 "탈락 후 ≥ 1 남음"을 보장.
  const eliminatedIds = new Set(sorted.slice(0, nElim).map((r) => r.userId));
  for (const r of base) if (eliminatedIds.has(r.userId)) r.eliminated = true;
  return base;
}

/**
 * 데스매치 대상 선정 — 직전 main 라운드 집계 후 cumulative 하위 (eliminationPerRound * 2)명.
 *   - tie-break: cumulative 낮은 순 → userId 사전순 (결정론)
 *   - 생존자 < needed → { ok: false } (fallback으로 즉시 탈락 적용)
 *   - needed > 0 && 짝수 보장 (needed = elim*2)
 *
 * 반환 순서: cumulative 낮은 순(하위 1 → 하위 2 → ...). 이 순서대로 짝 매칭하면 "하위끼리" 성립.
 */
export type DeathmatchInput = {
  userId: string;
  cumulative: number;
};
export type DeathmatchSelection =
  | { ok: true; userIds: string[] }           // 길이 = elim*2, cumulative 오름차순
  | { ok: false; reason: "too_few" };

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

/** `[rank, points]` 순서가 보장된 game_session_results에서 user→rank_in_group 맵 추출. */
export function rankMapFromSessionResults(
  rows: ReadonlyArray<{ user_id: string; rank: number; points_awarded: number }>,
): Map<string, { rank: number; points: number }> {
  const m = new Map<string, { rank: number; points: number }>();
  for (const r of rows) m.set(r.user_id, { rank: r.rank, points: r.points_awarded });
  return m;
}
