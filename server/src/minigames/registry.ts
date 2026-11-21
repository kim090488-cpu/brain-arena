import type { MinigameType } from "../lib/board-types";
import type { MinigameEngine } from "./types";
import { placeholderEngine } from "./placeholder";

/**
 * MinigameType → MinigameEngine 매핑. Phase 5 단계 A에선 전부 placeholder.
 * B1~B5에서 실제 구현(deduction, math, pattern, memory, logic)으로 교체.
 */
const REGISTRY: Record<MinigameType, MinigameEngine> = {
  deduction: placeholderEngine("deduction"),
  memory: placeholderEngine("memory"),
  math: placeholderEngine("math"),
  pattern: placeholderEngine("pattern"),
  logic: placeholderEngine("logic"),
};

export function getMinigameEngine(type: MinigameType): MinigameEngine {
  return REGISTRY[type];
}

export function isKnownMinigameType(s: string): s is MinigameType {
  return s in REGISTRY;
}
