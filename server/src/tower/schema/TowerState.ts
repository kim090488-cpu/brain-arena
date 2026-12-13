import { ArraySchema, MapSchema, Schema, type } from "@colyseus/schema";

/**
 * Tower of Equations — Colyseus state.
 *
 * 공개 노출 가능한 것만 schema 에. 다음은 서버 메모리 전용:
 *   - optimalMoves (라운드 진행 중 노출은 OK, 현재는 브로드캐스트 메시지로)
 *   - 솔버 해답 경로
 *
 * 블록은 ID + kind/op/value 가 공개 (게임 플레이에 필요).
 */

export class TowerBlockState extends Schema {
  @type("uint16") id = 0;
  /** "digit" | "op" */
  @type("string") kind: "digit" | "op" | string = "digit";
  /** op 일 때만 사용. "+" "-" "*" "/" "%" "^" 중 하나. */
  @type("string") op = "";
  @type("int32") value = 0;
}

export class TowerPlayerState extends Schema {
  @type("string") userId = "";
  @type("string") nickname = "";
  @type("string") avatarUrl = "";
  @type("uint8") turnOrder = 0;
  @type("int32") score = 0;
  @type("boolean") connected = true;
  @type("boolean") forfeited = false;
  /** 이번 라운드에서 bidding 을 pass 했는지. */
  @type("boolean") passedThisRound = false;
  /** 이번 라운드에서 현재 선언한 최소값. 0 이면 미선언. */
  @type("int32") currentBid = 0;
}

/**
 * 타워 1개 — 블록 ID 배열 (0=맨 위).
 * ArraySchema<ArraySchema<number>> 는 복잡해서 "flat + 인덱스" 로 저장.
 * -> 각 타워를 TowerContainer 로 감싸 ArraySchema<TowerContainer> 로 표현.
 */
export class TowerContainer extends Schema {
  @type(["uint16"]) blockIds = new ArraySchema<number>();
}

export class TowerState extends Schema {
  @type("string") sessionId = "";
  @type("string") roomId = "";
  @type("string") difficulty: "easy" | "normal" | "hard" | "expert" | string = "easy";

  /** "waiting" | "problem_reveal" | "bidding" | "challenge" | "resolve" | "ended" */
  @type("string") phase: "waiting" | "problem_reveal" | "bidding" | "challenge" | "resolve" | "ended" | string =
    "waiting";

  @type("uint16") round = 0;
  @type("int32") targetScore = 7;

  /** 현재 라운드 문제의 목표 수. */
  @type("int32") targetNumber = 0;
  /** 솔버가 계산한 최적 이동 횟수 (= 선언 하한). */
  @type("uint16") optimalMoves = 0;
  /** 선언 상한 (설정에서 유도). */
  @type("uint16") maxBid = 0;

  /** 블록 메타 정보 (ID → 블록 상세). ID 로 각 타워 blockIds 와 join. */
  @type({ map: TowerBlockState }) blocks = new MapSchema<TowerBlockState>();
  /** 현재 타워 상태 (라운드 중 move/flip 반영). */
  @type([TowerContainer]) towers = new ArraySchema<TowerContainer>();

  /** 선언 현황 (seq 순). */
  @type({ map: TowerPlayerState }) players = new MapSchema<TowerPlayerState>();
  @type(["string"]) playerOrder = new ArraySchema<string>();

  /** 현재 phase 의 마감 시각 (ms epoch). 0 이면 비활성. */
  @type("float64") phaseDeadline = 0;

  /** 현재 도전자 userId (challenge/resolve phase 중). */
  @type("string") challengerId = "";
  @type("int32") challengerBid = 0;
  /** 도전자가 지금까지 사용한 이동 횟수. */
  @type("uint16") movesUsed = 0;

  /** 종료 시 승자 userId. 없으면 빈 문자열. */
  @type("string") winnerId = "";
}
