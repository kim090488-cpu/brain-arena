/**
 * 흑과 백 — 타일 상수와 색 판정.
 * 각 플레이어는 0~8 숫자 타일 9장을 갖는다.
 *   짝수(0,2,4,6,8) = 흑(검정 바탕에 흰 숫자) → 5장
 *   홀수(1,3,5,7)   = 백(흰 바탕에 검정 숫자) → 4장
 */

export type Tile = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
export type Color = "black" | "white";

export const ALL_TILES: ReadonlyArray<Tile> = [0, 1, 2, 3, 4, 5, 6, 7, 8];
export const TILES_PER_PLAYER = 9;

export function isValidTile(n: number): n is Tile {
  return Number.isInteger(n) && n >= 0 && n <= 8;
}

export function colorOf(tile: Tile): Color {
  return tile % 2 === 0 ? "black" : "white";
}

export function countByColor(tiles: ReadonlyArray<Tile>): { black: number; white: number } {
  let b = 0;
  let w = 0;
  for (const t of tiles) {
    if (colorOf(t) === "black") b += 1;
    else w += 1;
  }
  return { black: b, white: w };
}
