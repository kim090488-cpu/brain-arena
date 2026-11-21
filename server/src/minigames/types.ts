/**
 * 미니게임 공통 타입. Phase 5.
 *
 * 각 미니게임 엔진은 `MinigameEngine`을 구현한다.
 *   - generate(): 서버가 문제·정답을 만든다.
 *   - grade(): 서버가 제출 답을 채점하고 점수를 돌려준다.
 *
 * 문제(`problem`)는 클라에 broadcast되지만 정답(`answer`)은 절대 broadcast되지 않는다.
 * 서버는 answer를 GameRoom 메모리에 보관한다(state 바깥 → 클라 sync에서 제외).
 */

import type { MinigameType } from "../lib/board-types";

/** 채점 결과. */
export type GradeResult = {
  correct: boolean;
  /** 이번 참가자가 획득한 점수(0 이상). */
  score: number;
  /** 로그/토스트용 간단 요약(선택). 예: "2번째 시도 정답". */
  detail?: string;
};

/**
 * 미니게임 엔진 공통 인터페이스. problem/answer 타입은 엔진마다 다르므로 unknown.
 */
export interface MinigameEngine {
  type: MinigameType;
  /** 총 제한시간(ms). 기획서 4.x 참조. */
  totalMs: number;
  /** 기본점. 기획서 4.x 참조 (정답 시 받는 베이스). */
  basePoints: number;
  /** 난이도 배수. 기획서 4.x 참조. */
  difficultyMul: number;

  /** 문제 생성. 서버에서만 호출. */
  generate(): { problem: unknown; answer: unknown };

  /**
   * 제출 답 채점.
   * @param answer    generate()가 보관한 정답
   * @param submitted 참가자가 보낸 값(zod 등 사전 검증은 각 엔진 책임)
   * @param elapsedMs 문제 시작 ~ 제출까지 걸린 ms
   */
  grade(answer: unknown, submitted: unknown, elapsedMs: number): GradeResult;
}
