import { Schema, ArraySchema, MapSchema, type } from "@colyseus/schema";

/**
 * 플레이어 상태. 게임 진행 중의 모든 실시간 값은 여기 담긴다.
 */
export class PlayerState extends Schema {
  @type("string") userId = "";
  @type("string") nickname = "";
  @type("string") avatarUrl = "";
  @type("int32") score = 0;
  @type("uint8") position = 0;   // 0 ~ 23 (보드 칸 인덱스)
  @type("boolean") connected = true;
  @type("uint16") sessionIndex = 0; // games.player_order 상의 순번 (0-based)

  /** 보유 아이템 code 리스트 (예: "reverse_dice"). MVP는 간단히 문자열 배열. */
  @type(["string"]) items = new ArraySchema<string>();
}

/**
 * 보드 칸 1개. type은 기획서 3.2 유형 참조.
 *   start | minigame | item | pvp | group | bonus | penalty | event
 */
export class BoardCell extends Schema {
  @type("uint8") index = 0;
  @type("string") type = "minigame";
  /** 서브 타입(미니게임 종류 등). 서버가 결정. 클라에는 노출 OK. */
  @type("string") subtype = "";
}

/**
 * 진행 중인 미니게임 세션. Phase 5에서 확장. 지금은 플레이스홀더.
 */
export class MinigameSession extends Schema {
  @type("string") id = "";
  @type("string") type = "";                         // deduction / memory / math / pattern / logic
  @type("float64") startedAt = 0;                    // epoch ms
  @type("float64") deadline = 0;                     // epoch ms
  @type(["string"]) participants = new ArraySchema<string>(); // userId 배열
}

/**
 * 게임 전체 상태. 24칸 보드 위에서 돌아가는 1 게임.
 */
export class GameState extends Schema {
  @type("string") gameId = "";
  @type("string") roomId = "";
  @type("string") mode = "classic";

  /**
   * waiting  — 서버가 참가자 모으는 중
   * in_turn  — 누군가의 턴 (주사위/이동)
   * in_minigame — 미니게임 중
   * ended    — 종료
   */
  @type("string") phase: "waiting" | "in_turn" | "in_minigame" | "ended" = "waiting";

  @type("uint16") round = 0;         // 1..20 (0은 대기 상태)
  @type("uint16") maxRound = 20;
  @type("uint8") currentPlayerIdx = 0;

  // epoch ms — int53 범위 안이라 float64로 충분. uint64(BigInt)로 하면
  // Colyseus 디코딩 쪽에서 "Cannot convert BigInt to number" 터짐.
  @type("float64") turnStartedAt = 0;
  @type("float64") turnDeadline = 0;

  /** userId → PlayerState. 접속 세션이 아니라 유저 단위로 관리(재접속 대비). */
  @type({ map: PlayerState }) players = new MapSchema<PlayerState>();

  /** 보드 24칸. games.board_layout과 1:1. */
  @type([BoardCell]) board = new ArraySchema<BoardCell>();

  /** 현재 미니게임(없으면 undefined). */
  @type(MinigameSession) activeMinigame?: MinigameSession;
}
