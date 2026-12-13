import { ArraySchema, MapSchema, Schema, type } from "@colyseus/schema";

/**
 * 수식 양궁 — Colyseus state.
 *
 * ⚠ 보안 원칙: 각 플레이어가 라운드 시작 시 **비공개로 선택한 카드 숫자**는
 *   phase == 'reveal' 이전에는 state에 올리지 않는다. 서버 메모리에만.
 *   state에는 "선택 완료 여부(selectedCount==needCardCount)" 플래그만.
 *
 * 각 플레이어의 "남은 카드(remainingCards)" 는 공개 정보로 둔다
 *   (원작 특성상 상대가 쥔 카드를 알아야 심리전이 생긴다).
 */

export class ArcheryPlayerState extends Schema {
  @type("string") userId = "";
  @type("string") nickname = "";
  @type("string") avatarUrl = "";
  /** 'a' | 'b' */
  @type("string") side: "a" | "b" | string = "a";
  /** 팀 내 인덱스 (1v1은 항상 0, 2v2는 0 or 1) */
  @type("uint8") teamIndex = 0;
  @type("boolean") connected = true;
  @type("boolean") forfeited = false;
  /** 이번 라운드에 제출해야 할 카드 수 (1v1=2, 2v2=1). */
  @type("uint8") needCardCount = 2;
  /** 이번 라운드에 선택 완료한 카드 수. phase!=card_select 에서는 0으로 리셋. */
  @type("uint8") selectedCount = 0;
  /** 남은 손패 (공개). 1~6 숫자. 1v1이면 12장, 2v2면 6장부터 시작. */
  @type(["uint8"]) remainingCards = new ArraySchema<number>();
  /** 오답 lock 해제 시각 (epoch ms). 0이면 해제 상태. */
  @type("float64") wrongLockUntil = 0;
  /** 라운드 패스 표시. */
  @type("boolean") passed = false;
  @type("boolean") rematchRequested = false;
}

export class ArcheryCellState extends Schema {
  @type("uint8") ring = 0;
  @type("uint8") index = 0;
  @type("uint16") value = 0;
  /** '' = 비어있음, 'a' | 'b' = 차지한 팀. */
  @type("string") owner: "" | "a" | "b" | string = "";
  @type("string") ownerUserId = "";
  @type("string") formula = "";
  @type("float64") claimedAt = 0;
  /** 보너스 3칸 중 하나인지 (ended 시점에 세팅). */
  @type("boolean") bonus = false;
}

/**
 * phase:
 *   waiting       — 접속 대기
 *   card_select   — 양쪽 비공개 카드 선택(20초)
 *   reveal        — 공개 애니메이션(2초)
 *   battle        — 수식 제출(3분)
 *   round_end     — 라운드 결산(짧은 전환)
 *   ended         — 게임 종료
 */
export class ArcheryState extends Schema {
  @type("string") sessionId = "";
  @type("string") roomId = "";
  @type("string") phase: "waiting" | "card_select" | "reveal" | "battle" | "round_end" | "ended" | string = "waiting";
  /** 현재는 1v1 전용. (과거 2v2 지원은 2026-11-27 제거.) */
  @type("string") mode: "1v1" | string = "1v1";

  @type("uint8") totalRounds = 6;
  @type("uint8") currentRound = 0;
  @type("uint8") targetScore = 25;
  @type("uint16") cardSelectSeconds = 20;
  @type("uint16") roundSeconds = 180;
  @type("uint16") wrongLockSeconds = 10;
  @type("boolean") useAllFour = false;

  @type("float64") phaseStartedAt = 0;
  @type("float64") phaseDeadline = 0;

  @type("uint8") scoreA = 0;
  @type("uint8") scoreB = 0;

  @type("uint32") boardSeed = 0;
  @type([ArcheryCellState]) cells = new ArraySchema<ArcheryCellState>();

  /** 이번 라운드에 공개된 카드 4장. 공개 전에는 길이 0. */
  @type(["uint8"]) revealedCards = new ArraySchema<number>();

  @type({ map: ArcheryPlayerState }) players = new MapSchema<ArcheryPlayerState>();
  @type(["string"]) playerOrder = new ArraySchema<string>();

  @type("string") winnerSide: "a" | "b" | "draw" | "" = "";
  @type("string") endReason: "target_score" | "rounds_done" | "forfeit" | "" = "";
}
