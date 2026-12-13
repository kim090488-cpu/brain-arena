import { ArraySchema, MapSchema, Schema, type } from "@colyseus/schema";

/**
 * 큐브 세기 세션의 플레이어 상태.
 * sessionIndex = 플레이어 색 인덱스(0=cyan, 1=rose, 2=amber, 3=emerald).
 * lockUntil = 오답 후 입력 잠금 해제 시각(epoch ms). 0이면 잠김 없음.
 */
export class CubeCountPlayerState extends Schema {
  @type("string") userId = "";
  @type("string") nickname = "";
  @type("string") avatarUrl = "";
  @type("uint8") sessionIndex = 0;
  @type("boolean") connected = true;
  @type("boolean") forfeited = false;
  @type("uint16") score = 0;
  @type("float64") lockUntil = 0;
}

/**
 * phase:
 *   waiting    — 전원 접속 대기
 *   playing    — 현재 스테이지 진행 중(90초 타이머)
 *   stage_end  — 정답 공개/전환 대기(약 3초)
 *   ended      — 모든 스테이지 종료, 최종 결과 영속화 완료
 *
 * heightmap은 schema에 중첩 배열을 못 담아 flat(ArraySchema<uint8>) + size로 표현.
 *   index = x * size + z, 값 = 그 칸의 층수(0~8).
 */
export class CubeCountState extends Schema {
  @type("string") sessionId = "";
  @type("string") roomId = "";
  @type("string") phase: "waiting" | "playing" | "stage_end" | "ended" | string = "waiting";

  @type("uint8") totalStages = 10;
  @type("uint8") expectedPlayers = 2;
  @type("uint16") stageSeconds = 90;

  @type("uint32") seedBase = 0;
  @type("uint8") stage = 0;
  @type("uint8") heightmapSize = 0;
  @type(["uint8"]) heightmap = new ArraySchema<number>();

  @type("float64") stageStartedAt = 0;
  @type("float64") stageDeadline = 0;

  /** 직전 스테이지 결과(stage_end 페이즈에 세팅). winnerIndex=-1 이면 전원 실패. */
  @type("int8") lastWinnerIndex = -1;
  @type("uint16") lastCorrect = 0;
  @type("uint8") lastStage = 0;

  @type({ map: CubeCountPlayerState }) players = new MapSchema<CubeCountPlayerState>();
  @type(["string"]) playerOrder = new ArraySchema<string>();

  @type("string") winnerId = "";
}
