/**
 * 서버 전용 게임 상수. web/src/lib/games.ts 와 동기화 유지.
 * (formula 모듈과 동일한 분리 복사 패턴)
 */

export type GameType =
  | "baffle_v1"
  | "wallgo_v1"
  | "sniper_v1"
  | "russian_v1"
  | "cubecount_v1"
  | "pixel_v1"
  | "blackwhite_v1"
  | "archery_v1"
  | "point_omok_v1"
  | "unknown_v1"
  | "tower_equation_v1";

export const ALL_GAME_TYPES: ReadonlyArray<GameType> = [
  "baffle_v1",
  "wallgo_v1",
  "sniper_v1",
  "russian_v1",
  "cubecount_v1",
  "pixel_v1",
  "blackwhite_v1",
  "archery_v1",
  "point_omok_v1",
  "unknown_v1",
  "tower_equation_v1",
];

export const GAME_LIMITS: Record<GameType, { min: number; max: number }> = {
  baffle_v1: { min: 2, max: 10 },
  wallgo_v1: { min: 2, max: 4 },
  sniper_v1: { min: 2, max: 6 },
  russian_v1: { min: 4, max: 6 },
  cubecount_v1: { min: 2, max: 4 },
  pixel_v1: { min: 4, max: 6 },
  blackwhite_v1: { min: 2, max: 2 },
  archery_v1: { min: 2, max: 2 },
  point_omok_v1: { min: 2, max: 6 },
  unknown_v1: { min: 4, max: 6 },
  tower_equation_v1: { min: 2, max: 6 },
};

export function isGameType(x: unknown): x is GameType {
  return typeof x === "string" && (ALL_GAME_TYPES as ReadonlyArray<string>).includes(x);
}
