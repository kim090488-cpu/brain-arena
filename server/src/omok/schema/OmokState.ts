import { ArraySchema, MapSchema, Schema, type } from "@colyseus/schema";

/**
 * 포인트 오목 — Colyseus state.
 *
 * ⚠ 보안 원칙:
 *   - 비공개 배팅 금액(`privateBids`)은 **서버 메모리 전용**. 절대 state 로 올리지 않는다.
 *   - 각 플레이어의 현재 보유 포인트도 state에 없다. 매 라운드 private_state 메시지로 본인에게만 전달.
 *   - state의 `players.<uid>.lastSpent` 는 "직전 라운드 공개 완료 후"에만 세팅.
 */

export class OmokStone extends Schema {
  @type("uint8") r = 0;
  @type("uint8") c = 0;
  @type("string") userId = "";
}

export class OmokCoord extends Schema {
  @type("uint8") r = 0;
  @type("uint8") c = 0;
}

export class OmokReveal extends Schema {
  @type("uint8") r = 0;
  @type("uint8") c = 0;
  @type("string") winnerUserId = "";
  @type("int32") winnerAmount = 0;
  @type("boolean") tied = false;
  /** 라운드 종료 시 공개된 "각 플레이어의 이 위치 배팅 금액". userIds / amounts 두 배열 동일 index. */
  @type(["string"]) bidderIds = new ArraySchema<string>();
  @type(["int32"]) bidderAmounts = new ArraySchema<number>();
}

export class OmokPlayerState extends Schema {
  @type("string") userId = "";
  @type("string") nickname = "";
  @type("string") avatarUrl = "";
  @type("string") color = "#111";
  /** 누적 돌 개수. 공개. */
  @type("uint16") stonesPlaced = 0;
  /** 직전 라운드에 쓴 포인트(공개 후). bidding 중엔 0. */
  @type("uint16") lastSpent = 0;
  /** 이번 라운드 submittedBid 여부. */
  @type("boolean") hasSubmitted = false;
  @type("boolean") connected = true;
  @type("boolean") forfeited = false;
  /** 종료 시 세팅. 1 = 1위. */
  @type("uint8") rank = 0;
  /** 종료 시 세팅. 완성한 5목 수. */
  @type("uint8") fiveCount = 0;
}

export class OmokState extends Schema {
  @type("string") sessionId = "";
  @type("string") roomId = "";
  /** 'waiting' | 'choosing' | 'bidding' | 'reveal' | 'ended' */
  @type("string") phase: "waiting" | "choosing" | "bidding" | "reveal" | "ended" | string =
    "waiting";
  /** '1v1' | 'multi' */
  @type("string") mode: "1v1" | "multi" | string = "multi";

  @type("uint8") boardSize = 15;
  @type("uint8") positionsPerRound = 3;
  @type("uint8") minBidPerPosition = 1;
  @type("uint16") basePointsPerRound = 10;
  @type("uint16") maxRounds = 60;
  @type("boolean") exactFive = true;
  @type("string") tieRule: string = "rotating";

  @type("uint16") currentRound = 0;
  @type("string") chooserUserId = "";
  @type("float64") deadline = 0;
  @type("uint16") chooseSeconds = 90;
  @type("uint16") bidSeconds = 90;

  @type([OmokCoord]) currentPositions = new ArraySchema<OmokCoord>();
  @type([OmokReveal]) lastReveal = new ArraySchema<OmokReveal>();

  /** 누적 돌 배치. 길이 = 지금까지 놓인 돌 수. */
  @type([OmokStone]) stones = new ArraySchema<OmokStone>();

  @type({ map: OmokPlayerState }) players = new MapSchema<OmokPlayerState>();
  /** userId 배열. priorityOrder (1위부터) */
  @type(["string"]) priorityOrder = new ArraySchema<string>();
  /** playerOrder (seat). */
  @type(["string"]) playerOrder = new ArraySchema<string>();

  /** 종료 시 세팅. draw 면 공백. */
  @type("string") winnerId = "";
  @type("string") endReason: "complete" | "forfeit" | "max_rounds" | "" = "";
}
