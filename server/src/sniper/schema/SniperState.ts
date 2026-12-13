import { ArraySchema, MapSchema, Schema, type } from "@colyseus/schema";

export class SniperPlayerState extends Schema {
  @type("string") userId = "";
  @type("string") nickname = "";
  @type("string") avatarUrl = "";
  @type("uint8") sessionIndex = 0;
  @type("boolean") connected = true;
  @type("boolean") forfeited = false;

  /** 현재 보유 칩. 세션 전체에 걸쳐 변동. */
  @type("int32") chips = 0;

  /** 현재 핸드에서 폴드했는지. 핸드마다 초기화. */
  @type("boolean") folded = false;
  /** 현재 핸드에서 올인했는지. */
  @type("boolean") allin = false;

  /** 현재 베팅 라운드에 이미 낸 금액. 라운드 종료 시 0으로 초기화하고 팟에 합산. */
  @type("int32") currentBet = 0;
  /** 현재 핸드 전체 투자액. */
  @type("int32") totalBetThisHand = 0;

  /** 저격 제출 완료 여부(공개). 선언 내용은 공개 전까지 서버 전용. */
  @type("boolean") snipeSubmitted = false;

  /** 세션 통계. */
  @type("uint16") snipeHits = 0;
  @type("uint16") snipeMisses = 0;
  @type("uint16") handsWon = 0;
}

/**
 * phase:
 *   waiting   — 전원 접속 대기
 *   bet1      — 공용 2장 공개 후 1차 베팅
 *   bet2      — 공용 4장 공개 후 2차 베팅
 *   sniping   — 저격 비밀 제출 단계
 *   showdown  — 결과 공개(짧은 보여주기 상태)
 *   between   — 다음 핸드 준비(짧은 대기)
 *   ended     — 세션 종료
 */
export class SniperState extends Schema {
  @type("string") sessionId = "";
  @type("string") roomId = "";
  @type("string") phase: string = "waiting";

  @type("uint8") expectedPlayers = 2;
  @type("uint8") totalHands = 10;
  @type("uint8") currentHand = 0;
  @type("int32") startingChips = 1000;
  @type("int32") minRaise = 50;
  @type("uint16") betSeconds = 30;
  @type("uint16") snipeSeconds = 30;

  @type({ map: SniperPlayerState }) players = new MapSchema<SniperPlayerState>();
  @type(["string"]) playerOrder = new ArraySchema<string>();

  /** 현재 공개된 공용 카드(0, 2, 또는 4장). */
  @type(["int8"]) communityCards = new ArraySchema<number>();

  /** 전체 핸드 팟. 베팅 라운드 종료 시 각 플레이어 currentBet을 합산. */
  @type("int32") pot = 0;

  /** 이번 베팅 라운드의 최고 베팅액. */
  @type("int32") currentMaxBet = 0;

  /** 지금 턴을 가진 플레이어의 sessionIndex. 베팅 페이즈에서만 유효. */
  @type("int16") currentPlayerIndex = -1;

  @type("float64") turnStartedAt = 0;
  @type("float64") turnDeadline = 0;

  /** 쇼다운 패널에 보여주는 지난 핸드 결과. between/showdown 중에만 유효. */
  @type("string") lastShowdownJson = "";

  /** 핸드 시작 시 "선"으로 지정된 플레이어 index. 핸드마다 로테이션. */
  @type("uint8") dealerIndex = 0;
}
