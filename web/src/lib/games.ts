/**
 * 공용 게임 상수 — rooms/actions, NewRoomForm, tournament 등에서 공유.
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
  // 포인트 오목: 2명(1:1 원작) + 4~6명(개인전). 3명은 서버는 지원하되 기본 /rooms/new UI에서는 숨김(커스텀 대회 전용).
  point_omok_v1: { min: 2, max: 6 },
  // 언노운: 4~6인 개인전. 보드 크기 자동(4=5x5, 5=6x6, 6=7x7).
  unknown_v1: { min: 4, max: 6 },
  // 수식 타워: 2~6인 경쟁. 하노이 스타일 N타워, 블록 이동/뒤집기로 목표 수식 완성.
  tower_equation_v1: { min: 2, max: 6 },
};

export const GAME_LABEL: Record<GameType, string> = {
  baffle_v1: "배틀주식",
  wallgo_v1: "벽바둑",
  sniper_v1: "스나이퍼 홀덤",
  russian_v1: "러시안 룰렛",
  cubecount_v1: "큐브 세기",
  pixel_v1: "픽셀 넘버",
  blackwhite_v1: "흑과 백",
  archery_v1: "수식 양궁",
  point_omok_v1: "포인트 오목",
  unknown_v1: "언노운",
  tower_equation_v1: "수식 타워",
};

export function isGameType(x: unknown): x is GameType {
  return typeof x === "string" && (ALL_GAME_TYPES as ReadonlyArray<string>).includes(x);
}
