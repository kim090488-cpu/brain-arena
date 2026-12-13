import { Schema, ArraySchema, MapSchema, type } from "@colyseus/schema";

/**
 * 배플주식게임 플레이어 상태.
 *
 * 공개: 닉네임·아바타·현금·보유량·총자산·등수·접속.
 * 비공개(서버 전용, state 바깥): 비공개 규칙은 state에 올리지 않는다.
 */
export class BafflePlayerState extends Schema {
  @type("string") userId = "";
  @type("string") nickname = "";
  @type("string") avatarUrl = "";
  @type("uint16") sessionIndex = 0;
  @type("boolean") connected = true;

  @type("int32") cash = 0;
  /** 각 종목 보유량. key = 'A'..'H'. */
  @type({ map: "int32" }) holdings = new MapSchema<number>();
  @type("int32") totalAsset = 0;
  @type("uint8") rank = 0;

  /** 중도 포기 플래그. true 면 거래 거부 + 종료 시 pointsAwarded = FORFEIT_PENALTY_POINTS. */
  @type("boolean") forfeited = false;
}

/**
 * 종목별 상태 (라운드 시작 가격 + 직전 라운드 결과만 공개).
 */
export class SymbolState extends Schema {
  @type("string") symbol = "";          // 'A'..'H'
  @type("int32") price = 0;             // 현재 라운드 시작가
  @type("int32") prevPrice = 0;         // 직전 라운드 시작가 (변동률 표시용)
  @type("boolean") rose = false;        // 직전 라운드에서 상승했는지
  @type("boolean") fell = false;        // 직전 라운드에서 하락했는지
  @type("int32") lastDeltaPct = 0;      // 직전 라운드 변동률(%)
}

/**
 * 전체 게임 상태.
 *
 * phase:
 *   waiting   — 참가자 모집 중
 *   trading   — 라운드 진행 중(전원 매수/매도 가능)
 *   resolving — 라운드 종료 + 규칙 평가 중(거래 차단)
 *   ended     — 20라운드 종료
 */
export class BaffleGameState extends Schema {
  @type("string") sessionId = "";
  @type("string") roomId = "";
  @type("string") phase: "waiting" | "trading" | "resolving" | "ended" = "waiting";

  @type("uint8") round = 0;
  @type("uint8") maxRound = 20;

  @type("float64") roundStartedAt = 0;
  @type("float64") roundDeadline = 0;

  @type({ map: BafflePlayerState }) players = new MapSchema<BafflePlayerState>();
  @type([SymbolState]) symbols = new ArraySchema<SymbolState>();

  /** 지금까지 공개된 힌트 토큰 ID들. 라운드 종료마다 N개씩 증가. */
  @type(["string"]) revealedHintIds = new ArraySchema<string>();
}
