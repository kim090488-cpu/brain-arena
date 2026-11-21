/**
 * 서버·웹 공유용 미니게임 타입 상수. 지금은 서버에서만 import하지만
 * 추후 shared/ 패키지로 올릴 때 재사용 쉽도록 분리.
 */
export const MINIGAME_TYPES = [
  "deduction",
  "memory",
  "math",
  "pattern",
  "logic",
] as const;

export type MinigameType = (typeof MINIGAME_TYPES)[number];
