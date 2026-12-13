import { ArraySchema, MapSchema, Schema, type } from "@colyseus/schema";

/**
 * 흑과 백 — Colyseus state.
 *
 * ⚠ 보안 원칙: 플레이어가 **낸 타일의 숫자(0~8)** 는 절대 state에 올리지 않는다.
 *   - 상대 클라이언트의 F12 → Network → state diff에서 숫자가 보이면 룰 위반.
 *   - 색(black/white)만 state로 전송. 숫자는 서버 메모리 전용.
 *   - 게임 종료 시 서버가 `broadcast("history", ...)` 로 양쪽 숫자 시퀀스를 한 번에 공개.
 *
 * 각 플레이어의 "남은 흑/백 장수"는 state로 전송된다(= 공개 정보).
 */

export class BlackWhitePlayerState extends Schema {
  @type("string") userId = "";
  @type("string") nickname = "";
  @type("string") avatarUrl = "";
  /** 'a' | 'b' (게임 내 고유 식별자). */
  @type("string") side: "a" | "b" | string = "a";
  @type("boolean") connected = true;
  @type("boolean") forfeited = false;
  @type("uint8") score = 0;
  @type("uint8") usedCount = 0;
  @type("uint8") blackLeft = 5;
  @type("uint8") whiteLeft = 4;
  /** 이번 라운드에 제출 완료했는지. */
  @type("boolean") submittedThisRound = false;
  /** 재대결 요청 상태. */
  @type("boolean") rematchRequested = false;
}

/**
 * phase:
 *   waiting   — 두 번째 플레이어 접속 대기
 *   playing   — 라운드 진행 중
 *   ended     — 종료(결과 공개)
 *
 * roundPhase:
 *   leader_submit    — 선 플레이어가 아직 제출 안 함
 *   follower_submit  — 선 제출 완료, 후 제출 대기(색 공개됨)
 *   resolved         — 양쪽 제출 완료, 결과 표시 중(짧은 전환)
 */
export class BlackWhiteState extends Schema {
  @type("string") sessionId = "";
  @type("string") roomId = "";
  @type("string") phase: "waiting" | "playing" | "ended" | string = "waiting";

  @type("uint8") totalRounds = 9;
  @type("uint8") currentRound = 0;
  @type("uint16") turnSeconds = 30;

  /** 이번 라운드 선 플레이어의 side ('a' | 'b'). */
  @type("string") leaderSide: "a" | "b" | string = "a";
  @type("string") roundPhase:
    | "leader_submit"
    | "follower_submit"
    | "resolved"
    | string = "leader_submit";

  /** 현재 라운드에 선이 낸 "색"(공개). follower도 보고 결정. */
  @type("string") leaderColor: "black" | "white" | "" = "";
  /** 후가 낸 색(follower_submit 종료 시 공개). */
  @type("string") followerColor: "black" | "white" | "" = "";

  /** 직전 라운드 결과 — 숫자 비노출. result는 'a_win' | 'b_win' | 'draw'. */
  @type("string") lastResult: "a_win" | "b_win" | "draw" | "" = "";
  @type("uint8") lastRound = 0;

  @type("float64") turnStartedAt = 0;
  @type("float64") turnDeadline = 0;

  /** winnerId는 종료 시에만 설정. 'draw'면 공백. */
  @type("string") winnerId = "";
  @type("string") endReason: "complete" | "early" | "forfeit" | "" = "";

  @type({ map: BlackWhitePlayerState }) players = new MapSchema<BlackWhitePlayerState>();
  /** 접속 순서가 아닌 side 기준 정렬: [aUserId, bUserId]. */
  @type(["string"]) playerOrder = new ArraySchema<string>();
}
