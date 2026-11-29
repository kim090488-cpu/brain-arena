/**
 * 언노운 — 턴 효과 체인에서 발생하는 "선택 분기" 산출 함수.
 *
 * UnknownRoom 에서 호출. pure function 이므로 Room state 없이 유닛 테스트 가능.
 *
 * 다루는 선택:
 *   - 룰 1 흰색 추방: 본인이 추방 조건 충족 시 외곽 빈 셀 중 선택 (플레이어 선택 UI 트리거: free.length ≥ 2)
 *   - 룰 5 윗면 색상 변경: 3×3 same count=0 이고 변경 가능 색 중 선택 (트리거: candidates.length ≥ 2)
 *   - 룰 6/7 다른 말 이동: 3×3 same ≥ 3 조건 충족 시 대상 플레이어 중 선택 (트리거: targets.length ≥ 2)
 *
 * 선택 UI 트리거 판정은 호출측(UnknownRoom)에서:
 *   - candidates.length === 0 → 효과 없음 (skip)
 *   - candidates.length === 1 → 자동 적용
 *   - candidates.length ≥ 2 → 선택 UI 세팅
 */

import type { BoardGrid } from "./board";
import {
  countColorIn3x3,
  inBounds,
  perimeterCells,
  uniqueColorsIn3x3,
} from "./board";
import type { CubeColor, Direction } from "./cube";

export type PlayerSnapshot = {
  userId: string;
  r: number;
  c: number;
  top: CubeColor;
  finished: boolean;
  /** turn 순서. 동점 tie-break 또는 노랑 특수 이동에서 활용. */
  turnOrder: number;
};

// ---------------------------------------------------------------
// 룰 1 — 흰색 추방
// ---------------------------------------------------------------

/**
 * 플레이어가 흰색 추방 조건을 만족하는지. top 색 흰색 OR 현재 칸 색 흰색.
 */
export function shouldExile(player: PlayerSnapshot, cells: BoardGrid): boolean {
  if (player.finished) return false;
  const whiteByTop = player.top === "white";
  const cell = cells[player.r]?.[player.c];
  const whiteByCell = cell === "white";
  return whiteByTop || whiteByCell;
}

/**
 * 외곽 빈 셀 목록 — 플레이어의 추방 목적지 후보.
 * goal 과 다른 플레이어가 있는 셀 제외.
 *
 * 반환 셀은 항상 결정적 (perimeterCells 순서 유지).
 */
export function exileCandidates(
  player: PlayerSnapshot,
  allPlayers: PlayerSnapshot[],
  boardSize: number,
  goal: { r: number; c: number },
): Array<{ r: number; c: number }> {
  const perim = perimeterCells(boardSize).filter(
    (p) => !(p.r === goal.r && p.c === goal.c),
  );
  const occupied = new Set(
    allPlayers
      .filter((pp) => !pp.finished && pp.userId !== player.userId)
      .map((pp) => `${pp.r},${pp.c}`),
  );
  return perim.filter((cell) => !occupied.has(`${cell.r},${cell.c}`));
}

/**
 * 타임아웃 또는 자동 선정 시 기본 추방 목적지 — 플레이어로부터 가장 먼 셀 (Manhattan).
 * 후보가 비어있으면 null. 복수 동률 시 리스트 앞쪽.
 */
export function defaultExileDestination(
  player: { r: number; c: number },
  candidates: Array<{ r: number; c: number }>,
): { r: number; c: number } | null {
  if (candidates.length === 0) return null;
  let best = candidates[0];
  let bestD = -1;
  for (const c of candidates) {
    const d = Math.abs(c.r - player.r) + Math.abs(c.c - player.c);
    if (d > bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}

// ---------------------------------------------------------------
// 룰 5 — 윗면 색 변경
// ---------------------------------------------------------------

/**
 * 룰 5 색 변경 후보.
 *   - 조건: 주변 3×3 (본인 포함) 에 자기 top 색이 "0개" (룰 4 트리거)
 *   - 후보: 3×3 내 unique 색 - 자기 top 색
 * 조건 미충족 시 빈 배열.
 *
 * playerColorAt 콜백: 다른 플레이어의 큐브 top 색을 셀 효과색으로 덮어쓸 때 사용.
 */
export function colorChangeCandidates(
  player: PlayerSnapshot,
  cells: BoardGrid,
  playerColorAt: (r: number, c: number) => CubeColor | null,
  outsideColor: CubeColor = "white",
): CubeColor[] {
  const same = countColorIn3x3(
    cells,
    { r: player.r, c: player.c },
    player.top,
    outsideColor,
    playerColorAt,
  );
  if (same !== 0) return [];
  return uniqueColorsIn3x3(
    cells,
    { r: player.r, c: player.c },
    outsideColor,
    playerColorAt,
  ).filter((c) => c !== player.top);
}

// ---------------------------------------------------------------
// 룰 6/7 — 다른 말 이동
// ---------------------------------------------------------------

export type MoveOtherResult = {
  kind: "none" | "move_other" | "move_other_yellow";
  targets: string[];
};

/**
 * 룰 6/7 — 다른 말 이동 대상 산출.
 *   - 조건: 3×3 내 자기 top 색 ≥ 3개
 *   - 룰 7 (yellowSpecialEnabled && top === 'yellow'): 색 무관 아무 플레이어
 *   - 룰 6: 자기 top 과 같은 색 top 을 가진 다른 플레이어만
 *   - 종료한 플레이어 제외, 본인 제외.
 *
 * 반환 targets 는 playerSeats 순서 유지 (결정적).
 */
export function moveOtherTargets(
  player: PlayerSnapshot,
  playerSeats: string[],
  playersById: Map<string, PlayerSnapshot>,
  cells: BoardGrid,
  playerColorAt: (r: number, c: number) => CubeColor | null,
  options: { yellowSpecialEnabled: boolean; outsideColor?: CubeColor } = {
    yellowSpecialEnabled: false,
  },
): MoveOtherResult {
  const outside = options.outsideColor ?? "white";
  const sameCount = countColorIn3x3(
    cells,
    { r: player.r, c: player.c },
    player.top,
    outside,
    playerColorAt,
  );
  if (sameCount < 3) return { kind: "none", targets: [] };

  const yellowSpecial = options.yellowSpecialEnabled && player.top === "yellow";
  const targets: string[] = [];
  for (const uid of playerSeats) {
    if (uid === player.userId) continue;
    const pp = playersById.get(uid);
    if (!pp || pp.finished) continue;
    if (yellowSpecial) {
      targets.push(uid);
    } else if (pp.top === player.top) {
      targets.push(uid);
    }
  }
  return {
    kind: yellowSpecial ? "move_other_yellow" : "move_other",
    targets,
  };
}

// ---------------------------------------------------------------
// 방향 선택 — 다른 말을 "골 방향" 으로 이동시킬 때
// ---------------------------------------------------------------

/**
 * from → to 로 가는 1칸 이동 방향. 축이 짧은 쪽 기준 (ties: 세로축 우선).
 * from === to 면 null.
 */
export function pickDirectionToward(
  from: { r: number; c: number },
  to: { r: number; c: number },
): Direction | null {
  const dr = to.r - from.r;
  const dc = to.c - from.c;
  if (dr === 0 && dc === 0) return null;
  if (Math.abs(dr) >= Math.abs(dc)) {
    if (dr > 0) return "down";
    if (dr < 0) return "up";
  }
  if (dc > 0) return "right";
  if (dc < 0) return "left";
  return null;
}

// ---------------------------------------------------------------
// 공통 — 점유 셀 체크 (push-like 이동이 가능한지)
// ---------------------------------------------------------------

/**
 * push-like 이동으로 target 을 dir 방향 1칸 옮길 수 있는지.
 * 보드 밖 or 다른 말이 있으면 false.
 */
export function canPushLike(
  target: { r: number; c: number },
  dir: Direction,
  boardSize: number,
  playerAt: (r: number, c: number) => boolean,
): boolean {
  const steps = {
    up: { dr: -1, dc: 0 },
    down: { dr: 1, dc: 0 },
    left: { dr: 0, dc: -1 },
    right: { dr: 0, dc: 1 },
  } as const;
  const { dr, dc } = steps[dir];
  const nr = target.r + dr;
  const nc = target.c + dc;
  if (!inBounds(boardSize, nr, nc)) return false;
  if (playerAt(nr, nc)) return false;
  return true;
}
