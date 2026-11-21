import type { MinigameEngine } from "./types";
import type { MinigameType } from "../lib/board-types";

/**
 * 단계 A 임시 엔진. 실제 문제 없이 "확인" 버튼만 띄우고 5초 안에 응답 안 하면 자동 종료.
 * Phase 5-B1~B5에서 하나씩 실제 엔진으로 교체 예정.
 *
 * generate(): problem에 placeholder=true 플래그만 심어두고 answer=null.
 * grade(): submitted === "pass" 를 정답 없는 "참가"로 받아 0점 처리. 그 외는 0점.
 */
export function placeholderEngine(type: MinigameType): MinigameEngine {
  return {
    type,
    totalMs: 5_000,
    basePoints: 0,
    difficultyMul: 1.0,
    generate() {
      return {
        problem: { placeholder: true, subtype: type },
        answer: null,
      };
    },
    grade(_answer, submitted) {
      const acknowledged = submitted === "pass";
      return {
        correct: false,
        score: 0,
        detail: acknowledged ? "확인됨" : "타임아웃",
      };
    },
  };
}
