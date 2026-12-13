import { ArraySchema, MapSchema, Schema, type } from "@colyseus/schema";

/**
 * 벽바둑 세션의 플레이어 상태.
 * sessionIndex = 플레이어 색 인덱스(0=파랑, 1=빨강, 2=노랑, 3=초록).
 */
export class WallGoPlayerState extends Schema {
  @type("string") userId = "";
  @type("string") nickname = "";
  @type("string") avatarUrl = "";
  @type("uint8") sessionIndex = 0;
  @type("boolean") connected = true;
  @type("boolean") forfeited = false;
  @type("uint16") wallsPlaced = 0;
  @type("uint16") score = 0;
}

/**
 * 말(piece) 하나.
 *   kind = 'circle' | 'square'. 셋업 시 플레이어별 1번째 배치=circle, 2번째=square로 자동 지정.
 *   셋업 중엔 r=c=-1(아직 미배치)일 수 있다.
 */
export class WallGoPieceState extends Schema {
  @type("string") id = "";
  @type("string") kind: "circle" | "square" | string = "circle";
  @type("uint8") playerIndex = 0;
  @type("int8") r = -1;
  @type("int8") c = -1;
}

export class WallGoWallState extends Schema {
  /** 'h' | 'v' (문자열로 전송; 클라/서버 모두 단순화) */
  @type("string") orient = "h";
  @type("uint8") r = 0;
  @type("uint8") c = 0;
  @type("uint8") byIndex = 0;
}

/**
 * phase:
 *   waiting  — 전원 접속 대기
 *   setup    — 번갈아 말 배치
 *   playing  — 턴제 진행(이동 → 벽 설치)
 *   ended    — 영역 확정, 결과 영속화 완료
 */
export class WallGoState extends Schema {
  @type("string") sessionId = "";
  @type("string") roomId = "";
  @type("string") phase: "waiting" | "setup" | "playing" | "ended" | string = "waiting";

  @type("uint8") boardSize = 7;
  @type("uint8") piecesPerPlayer = 2;
  @type("uint16") turnSeconds = 30;
  @type("uint8") expectedPlayers = 2;

  @type({ map: WallGoPlayerState }) players = new MapSchema<WallGoPlayerState>();
  @type(["string"]) playerOrder = new ArraySchema<string>();

  @type([WallGoPieceState]) pieces = new ArraySchema<WallGoPieceState>();
  @type([WallGoWallState]) walls = new ArraySchema<WallGoWallState>();

  /** 셋업 페이즈에서 다음으로 말을 놓을 액션 인덱스 (0..players*pieces-1). */
  @type("uint16") setupIndex = 0;

  /** 플레이 페이즈 현재 플레이어의 sessionIndex. */
  @type("uint8") currentPlayerIndex = 0;
  @type("uint16") turnIndex = 0;
  @type("float64") turnStartedAt = 0;
  @type("float64") turnDeadline = 0;

  /** 이번 턴에 이미 이동(또는 이동 skip)을 했는지. 두 번째 단계는 벽 설치. */
  @type("boolean") movedThisTurn = false;

  /** 마지막 이동/배치 표시용 (클라이언트 하이라이트). -1=없음. */
  @type("int8") lastFromR = -1;
  @type("int8") lastFromC = -1;
  @type("int8") lastToR = -1;
  @type("int8") lastToC = -1;

  @type("string") winnerId = "";
}
