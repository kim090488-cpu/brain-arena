/**
 * 흑과 백 — 제출 유효성 검사.
 * 순수 함수.
 */

import { isValidTile, type Tile } from "./tiles";

export type SubmitError =
  | "invalid_range"
  | "already_used"
  | "tile_not_in_hand";

export type SubmitValidation =
  | { ok: true; tile: Tile }
  | { ok: false; error: SubmitError };

/**
 * raw 입력을 검증하고 사용 가능한 타일인지 확인.
 *   - 0~8 정수여야 함
 *   - usedTiles에 이미 들어있으면 거부
 */
export function validateSubmit(
  raw: unknown,
  usedTiles: ReadonlyArray<Tile>,
): SubmitValidation {
  // Number(null) === 0, Number(true) === 1 처럼 암묵 변환되면 공격 벡터가 됨.
  // number 또는 숫자 문자열만 허용.
  let n: number;
  if (typeof raw === "number") n = raw;
  else if (typeof raw === "string" && raw.trim() !== "" && !Number.isNaN(Number(raw))) {
    n = Number(raw);
  } else return { ok: false, error: "invalid_range" };
  if (!isValidTile(n)) return { ok: false, error: "invalid_range" };
  if (usedTiles.includes(n)) return { ok: false, error: "already_used" };
  return { ok: true, tile: n };
}

/** 사용 가능한 타일(= 전체 - 사용) 반환. 랜덤 자동 제출에 사용. */
export function remainingTiles(usedTiles: ReadonlyArray<Tile>): Tile[] {
  const out: Tile[] = [];
  for (let t = 0 as Tile; t <= 8; t = (t + 1) as Tile) {
    if (!usedTiles.includes(t)) out.push(t);
  }
  return out;
}

/** 랜덤 자동 제출용. 호출자가 PRNG 주입 가능. */
export function pickRandomRemaining(
  usedTiles: ReadonlyArray<Tile>,
  rng: () => number = Math.random,
): Tile | null {
  const rem = remainingTiles(usedTiles);
  if (rem.length === 0) return null;
  return rem[Math.floor(rng() * rem.length)];
}
