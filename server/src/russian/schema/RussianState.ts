import { ArraySchema, MapSchema, Schema, type } from "@colyseus/schema";

export class RussianPlayerState extends Schema {
  @type("string") userId = "";
  @type("string") nickname = "";
  @type("string") avatarUrl = "";
  @type("uint8") sessionIndex = 0;
  @type("boolean") connected = true;
  @type("boolean") forfeited = false;
  @type("int32") credits = 0;
  @type("boolean") alive = true;
  /** 탈락한 라운드 인덱스. 생존 시 -1. 탈락 역순 등수 결정에 사용. */
  @type("int16") eliminatedRound = -1;

  // 통계(공개)
  @type("uint16") shotsAt = 0;
  @type("uint16") shotsHit = 0;
  @type("uint16") investigationsMade = 0;
}

/**
 * phase:
 *   waiting  — 전원 접속 대기
 *   action   — 현재 플레이어가 액션(조사/회전/교환) 수행 가능
 *   trigger  — 현재 플레이어가 타겟 선택 후 방아쇠
 *   between  — 결과 공개(짧은 대기)
 *   ended    — 세션 종료
 */
export class RussianState extends Schema {
  @type("string") sessionId = "";
  @type("string") roomId = "";
  @type("string") phase: string = "waiting";

  @type("uint8") playerCount = 0;

  // 설정값(세션 스냅샷). 게임 중 변하지 않음.
  @type("uint8") cylinderSlots = 6;
  @type("uint8") bulletCount = 2;
  @type("int32") startingCredits = 16;
  @type("uint8") eliminationTarget = 2;
  @type("uint16") investigationCost = 2;
  @type("uint16") rotationCost = 3;
  @type("uint16") bulletExchangeCost = 5;
  @type("uint16") actionTimeout = 60;
  @type("uint16") triggerTimeout = 20;

  @type({ map: RussianPlayerState }) players = new MapSchema<RussianPlayerState>();
  @type(["string"]) playerOrder = new ArraySchema<string>();

  @type("uint16") roundIndex = 0;
  /** 다음에 격발될 실린더 칸(공개). */
  @type("uint8") pointer = 0;
  /** 현재 턴 플레이어의 sessionIndex. */
  @type("int16") currentPlayerIndex = -1;

  @type("float64") turnStartedAt = 0;
  @type("float64") turnDeadline = 0;

  /** 전체 탈락자 수(게임 종료 판정용). */
  @type("uint8") eliminatedCount = 0;

  /** 마지막 격발 결과 공개 JSON. UI 애니메이션용. */
  @type("string") lastShotJson = "";
}
