import { ArraySchema, MapSchema, Schema, type } from "@colyseus/schema";

/**
 * 언노운 — Colyseus state.
 *
 * ⚠ 보안 원칙:
 *   - 활성화되었지만 아직 "공개되지 않은" 히든 룰은 번호만 state 에 있고, 설명/효과는 클라가 번호로 매핑.
 *   - 현재 공개된 룰 번호 목록만 state.revealedRules.
 */

export class UnknownPlayerState extends Schema {
  @type("string") userId = "";
  @type("string") nickname = "";
  @type("string") avatarUrl = "";
  @type("uint8") turnOrder = 0;
  @type("uint8") r = 0;
  @type("uint8") c = 0;
  /** 큐브 6면 — "red" 등 색 문자열. */
  @type("string") top = "white";
  @type("string") bottom = "purple";
  @type("string") north = "red";
  @type("string") south = "yellow";
  @type("string") east = "blue";
  @type("string") west = "green";
  @type("uint8") exileCount = 0;
  @type("boolean") penaltyApplied = false;
  @type("boolean") connected = true;
  @type("boolean") forfeited = false;
  @type("boolean") finished = false;                        // 골인 여부
  @type("uint16") finishedAtTurn = 0;                       // 몇 번째 턴에 골인
  @type("uint8") rank = 0;                                  // 종료 시 세팅
}

export class UnknownState extends Schema {
  @type("string") sessionId = "";
  @type("string") roomId = "";
  /** 'waiting' | 'setup' | 'playing' | 'ended' */
  @type("string") phase: "waiting" | "setup" | "playing" | "ended" | string = "waiting";
  @type("uint8") boardSize = 5;
  @type("uint8") goalR = 2;
  @type("uint8") goalC = 2;
  /** 보드 셀 색 flat 배열. index = r*boardSize + c. 값은 "red"|...|"white"|"goal". */
  @type(["string"]) cells = new ArraySchema<string>();

  @type("uint16") currentRound = 0;
  @type("uint16") maxRounds = 30;
  @type("uint8") exileThreshold = 3;
  @type("uint16") turnSeconds = 60;
  @type("uint8") maxMovesPerTurn = 10;

  /** 현재 턴의 플레이어 userId. */
  @type("string") currentPlayerId = "";
  /** 턴 마감 시각 (ms epoch). */
  @type("float64") turnDeadline = 0;

  /** 공개된 히든 룰 번호 목록 (1..8). */
  @type(["uint8"]) revealedRules = new ArraySchema<number>();
  /** 활성화된 히든 룰 번호 목록 (관리자 설정). */
  @type(["uint8"]) enabledRules = new ArraySchema<number>();
  /** 공개 순서 배열 (라운드별로 하나씩 공개). */
  @type(["uint8"]) revealOrder = new ArraySchema<number>();

  /**
   * 플레이어 선택 "pending" 상태.
   *   - 'none' | 'color_change' | 'move_other' | 'move_other_yellow' | 'exile_destination'
   */
  @type("string") pendingChoice:
    | "none"
    | "color_change"
    | "move_other"
    | "move_other_yellow"
    | "exile_destination"
    | string = "none";
  @type("string") pendingChoicePlayerId = "";
  /** color_change 후보 색 목록. */
  @type(["string"]) choiceColors = new ArraySchema<string>();
  /** move_other 후보 플레이어 id 목록. */
  @type(["string"]) choiceTargets = new ArraySchema<string>();
  /** exile_destination 후보 셀 flat index (r*boardSize + c). */
  @type(["uint16"]) choiceCells = new ArraySchema<number>();
  /** 선택 타이머 마감 (ms epoch). 0 이면 비활성. */
  @type("float64") choiceDeadline = 0;

  /** 이번 턴에 이미 수행된 이동 횟수(추가 이동 포함). 무한루프 방지. */
  @type("uint8") movesThisTurn = 0;

  @type({ map: UnknownPlayerState }) players = new MapSchema<UnknownPlayerState>();
  @type(["string"]) playerOrder = new ArraySchema<string>();

  @type("string") winnerId = "";
  @type("string") endReason: "goal" | "max_rounds" | "forfeit" | "" = "";
}
