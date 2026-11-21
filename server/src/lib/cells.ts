import type { BoardCell, PlayerState } from "../schema/GameState";
import { pickRandom, randInt } from "./random";

/**
 * 한 턴에 처리된 칸 효과 1건. 클라에 broadcast해서 로그/토스트로 표시한다.
 */
export type CellEffect = {
  /**
   * "bonus" | "penalty" | "item" | "event" | "start" | "noop"
   *   | "minigame_start"  (호출 측에서 미니게임 띄워야 함)
   *   | "pvp_skip" | "group_skip"
   */
  kind: string;
  delta: number;        // 점수 변동 (음수 가능)
  message: string;      // 유저에게 보여줄 한국어 문구
  itemCode?: string;    // item 효과일 때 획득 아이템 code
  /** minigame_start일 때 어떤 종류인지 (deduction/memory/math/pattern/logic). */
  minigameType?: string;
};

const ITEM_POOL = ["reverse_dice", "loaded_dice", "score_shield", "swap", "peek"] as const;

const EVENT_POOL = [
  { message: "랜덤 이벤트: 전원 +30점", kind: "event", delta: 30, scope: "all" as const },
  { message: "랜덤 이벤트: 자신 +80점", kind: "event", delta: 80, scope: "self" as const },
  { message: "랜덤 이벤트: 자신 -50점", kind: "event", delta: -50, scope: "self" as const },
];

/**
 * 플레이어가 특정 칸에 "도착했을 때" 효과를 적용한다.
 * Phase 4 산출물 기준이라 미니게임/PvP/단체는 skip 처리 (Phase 5~6에서 실제 로직).
 *
 * 반환: 이 플레이어에게 일어난 1차 효과. event 중 scope='all'은
 *   호출 측에서 별도로 전원 점수 가감까지 처리해야 함.
 */
export function applyCellEffect(
  player: PlayerState,
  cell: BoardCell,
  allPlayers: PlayerState[],
): CellEffect {
  switch (cell.type) {
    case "start":
      // 도착한 경우는 통과 로직과 별개로 추가 효과 없음
      return { kind: "start", delta: 0, message: "시작 칸" };

    case "bonus": {
      const delta = randInt(50, 200);
      addScore(player, delta);
      return { kind: "bonus", delta, message: `보너스 +${delta}점` };
    }

    case "penalty": {
      const delta = -randInt(50, 150);
      addScore(player, delta);
      return { kind: "penalty", delta, message: `패널티 ${delta}점` };
    }

    case "item": {
      const code = pickRandom(ITEM_POOL);
      player.items.push(code);
      return { kind: "item", delta: 0, itemCode: code, message: `아이템 획득: ${code}` };
    }

    case "event": {
      const ev = pickRandom(EVENT_POOL);
      if (ev.scope === "all") {
        for (const p of allPlayers) addScore(p, ev.delta);
      } else {
        addScore(player, ev.delta);
      }
      return { kind: "event", delta: ev.delta, message: ev.message };
    }

    case "minigame":
      // 실제 미니게임 시작/채점은 GameRoom이 담당. 여기선 "띄워야 한다"는 신호만.
      return {
        kind: "minigame_start",
        delta: 0,
        message: `미니게임(${cell.subtype}) 시작`,
        minigameType: cell.subtype,
      };

    case "pvp":
      return { kind: "pvp_skip", delta: 0, message: "PvP 칸 — Phase 6 구현 예정" };

    case "group":
      return { kind: "group_skip", delta: 0, message: "단체 미션 — Phase 6 구현 예정" };

    default:
      return { kind: "noop", delta: 0, message: `알 수 없는 칸: ${cell.type}` };
  }
}

/** 점수는 음수 방지 (기획서 2.5). */
export function addScore(player: PlayerState, delta: number): void {
  const next = player.score + delta;
  player.score = next < 0 ? 0 : next;
}
