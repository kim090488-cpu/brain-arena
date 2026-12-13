import { ArraySchema, MapSchema, Schema, type } from "@colyseus/schema";

/**
 * 픽셀 넘버 — Colyseus state.
 *
 * 노출 원칙:
 *   - cards[i].mask: 모든 참가자에게 공개(= 각 카드의 ON 셀 인덱스).
 *   - currentTargets[j]: digit/mask는 공개 또는 비공개. hidden==true이고 공개 전이면 digit=255, mask=[].
 *     공개 시점(설정: hidden_reveal)에 서버가 digit/mask를 채우고 hidden=false로 전환.
 *   - 정답 조합(puzzle.solutions)은 절대로 state에 올리지 않는다. 서버 메모리 전용.
 */

export class PixelPlayerState extends Schema {
  @type("string") userId = "";
  @type("string") nickname = "";
  @type("string") avatarUrl = "";
  @type("uint8") sessionIndex = 0;
  @type("boolean") connected = true;
  @type("boolean") forfeited = false;
  @type("uint16") score = 0;
  @type("uint16") correctCount = 0;
  @type("uint16") wrongCount = 0;
}

export class PixelCardState extends Schema {
  @type("uint8") id = 0;
  /** 5×7 그리드의 ON 셀 인덱스 집합(0..34). */
  @type(["uint8"]) mask = new ArraySchema<number>();
}

export class PixelTargetState extends Schema {
  /** 0~9, 비공개 미공개 상태면 255. */
  @type("uint8") digit = 255;
  /** 공개된 비트마스크 ON 셀 인덱스. 미공개면 길이 0. */
  @type(["uint8"]) mask = new ArraySchema<number>();
  /** 비공개 목표 여부(= 비공개 보상=3점 적용). */
  @type("boolean") hidden = false;
  /** 비공개 목표가 공개 전환됐는지. */
  @type("boolean") revealed = false;
  /** 해결 완료 여부. */
  @type("boolean") resolved = false;
  /** 해결한 플레이어 userId. */
  @type("string") winnerId = "";
  /** 이 목표에서 답변 기회를 소진한 사용자들(blacklist). */
  @type(["string"]) blacklist = new ArraySchema<string>();
}

/**
 * phase:
 *   waiting     — 전원 접속 대기
 *   playing     — 라운드 1..N 진행
 *   ended       — 종료
 *
 * targetPhase (현재 활성 목표의 상태):
 *   idle        — 아직 라운드 시작 안 함 또는 전환 대기
 *   open        — 버저 대기(아무도 활성 답변자 아님)
 *   answering   — activeAnswererId가 답변 중, answerDeadline까지
 *   resolved    — 방금 해결됨(3초 전환)
 */
export class PixelNumberState extends Schema {
  @type("string") sessionId = "";
  @type("string") roomId = "";
  @type("string") phase: "waiting" | "playing" | "ended" | string = "waiting";

  @type("uint8") totalRounds = 5;
  @type("uint8") currentRound = 0;
  @type("uint8") expectedPlayers = 4;
  @type("uint16") answerSeconds = 10;
  @type("uint16") correctPoints = 1;
  @type("uint16") hiddenPoints = 3;

  @type([PixelCardState]) cards = new ArraySchema<PixelCardState>();
  @type([PixelTargetState]) currentTargets = new ArraySchema<PixelTargetState>();

  /** 현재 활성 목표 인덱스(0..currentTargets.length-1). -1이면 없음. */
  @type("int8") activeTargetIndex = -1;
  @type("string") targetPhase: "idle" | "open" | "answering" | "resolved" | string = "idle";

  @type("string") activeAnswererId = "";
  @type("float64") answerDeadline = 0;

  @type({ map: PixelPlayerState }) players = new MapSchema<PixelPlayerState>();
  @type(["string"]) playerOrder = new ArraySchema<string>();

  @type("string") winnerId = "";
}
