/**
 * 가상 거래 시뮬레이터. Phase 4-D 밸런스 검증용.
 *
 * 설계:
 *   - N명(기본 5)의 가상 플레이어가 20라운드 동안 무작위 거래
 *   - 매 라운드마다:
 *     1) 플레이어별 "매수/매도 성향" 랜덤 조절
 *     2) 몇 종목 선택 → 보유량·현금 범위 내에서 수량 랜덤 결정
 *     3) 라운드 거래 집계 → RoundContext 구성
 *     4) 규칙 평가 → 가격 업데이트
 *     5) 다음 라운드로
 *   - 결과: 각 라운드별 (resolutions, volume, totalHeld, newPrices) 기록
 *
 * 실제 게임의 행동 패턴을 완벽히 모방하는 게 아니라 "조건들이 발동할 만한 데이터를
 * 다양하게 만들어내는 것"이 목적. 밸런스 검증용 랜덤 워크.
 */

import {
  SYMBOLS,
  type Rule,
  type RuleSet,
  type SymbolId,
} from "./types";
import type { RoundContext } from "./context";
import { applyDeltas, evaluateRound, type SymbolResolution } from "./evaluator";

export type SimulationConfig = {
  rounds?: number;         // 기본 20
  playerCount?: number;    // 기본 5
  initialCash?: number;    // 기본 100_000
  initialPrice?: number;   // 기본 100
  rng?: () => number;
};

export type RoundRecord = {
  round: number;
  startingPrices: Record<SymbolId, number>;
  endingPrices: Record<SymbolId, number>;
  resolutions: Record<SymbolId, SymbolResolution>;
  volume: Record<SymbolId, { buy: number; sell: number; total: number }>;
  totalHeld: Record<SymbolId, number>;
  firedRules: Rule[];
};

export type SimulationResult = {
  rounds: RoundRecord[];
  finalPrices: Record<SymbolId, number>;
};

export function simulateGame(ruleSet: RuleSet, cfg: SimulationConfig = {}): SimulationResult {
  const rng = cfg.rng ?? Math.random;
  const rounds = cfg.rounds ?? 20;
  const playerCount = cfg.playerCount ?? 5;
  const initialCash = cfg.initialCash ?? 100_000;
  const initialPrice = cfg.initialPrice ?? 100;

  // 플레이어 상태
  const players: Array<{ cash: number; holdings: Record<SymbolId, number> }> = [];
  for (let i = 0; i < playerCount; i++) {
    players.push({ cash: initialCash, holdings: zeroHoldings() });
  }

  // 가격 상태
  let currentPrices = evenPrices(initialPrice);
  let prevStartingPrices = evenPrices(initialPrice);
  let prevDeltas = zeroDeltas();
  let prevVolume = zeroVolume();
  let prevTotalHeld = zeroHoldings();

  const records: RoundRecord[] = [];

  for (let r = 1; r <= rounds; r++) {
    // 거래 집계
    const volume = zeroVolume();
    for (const p of players) {
      const actionsThisRound = 1 + Math.floor(rng() * 4);       // 1~4 종목 거래
      for (let i = 0; i < actionsThisRound; i++) {
        const sym = SYMBOLS[Math.floor(rng() * SYMBOLS.length)];
        const price = currentPrices[sym];
        const action = rng() < 0.55 ? "buy" : "sell";

        if (action === "buy") {
          // 현금 범위에서 1~10주
          const maxAffordable = Math.floor(p.cash / price);
          if (maxAffordable < 1) continue;
          const qty = 1 + Math.floor(rng() * Math.min(10, maxAffordable));
          p.cash -= qty * price;
          p.holdings[sym] += qty;
          volume[sym].buy += qty;
          volume[sym].total += qty;
        } else {
          // 보유량 범위에서 1~보유량
          const hold = p.holdings[sym];
          if (hold < 1) continue;
          const qty = 1 + Math.floor(rng() * hold);
          p.holdings[sym] -= qty;
          p.cash += qty * price;
          volume[sym].sell += qty;
          volume[sym].total += qty;
        }
      }
    }

    // 총 보유량 집계
    const totalHeld = zeroHoldings();
    const playerHoldings: Array<Record<SymbolId, number>> = [];
    for (const p of players) {
      playerHoldings.push({ ...p.holdings });
      for (const s of SYMBOLS) totalHeld[s] += p.holdings[s];
    }

    // RoundContext 구성 + 평가
    const ctx: RoundContext = {
      round: r,
      startingPrices: currentPrices,
      prevStartingPrices,
      prevDeltas,
      volume,
      prevVolume,
      totalHeld,
      prevTotalHeld,
      playerHoldings,
    };
    const resolutions = evaluateRound(ruleSet, ctx);
    const newPrices = applyDeltas(currentPrices, resolutions);

    // 발동 규칙 추적
    const firedRules: Rule[] = [];
    for (const rule of ruleSet.rules) {
      // 다시 평가하지 않고 resolutions의 rose/fell와 rule.trigger 비교로 판별 불가 (여러 규칙이 겹칠 수 있음)
      // 간단히: 다시 evaluateNode 한 번 더 호출
    }
    // 위 주석대로 정확하진 않으니 별도 함수에서 다시 평가해서 구분
    for (const rule of ruleSet.rules) {
      const fired = evaluateRuleFired(rule, ctx);
      if (fired) firedRules.push(rule);
    }

    records.push({
      round: r,
      startingPrices: { ...currentPrices },
      endingPrices: { ...newPrices },
      resolutions,
      volume,
      totalHeld,
      firedRules,
    });

    // 다음 라운드 준비
    prevStartingPrices = currentPrices;
    currentPrices = newPrices;
    prevDeltas = resolutionsToDeltas(resolutions);
    prevVolume = volume;
    prevTotalHeld = totalHeld;
  }

  return { rounds: records, finalPrices: currentPrices };
}

// evaluator의 evaluateNode가 export되어 있어야 함. 이미 export됨.
import { evaluateNode } from "./evaluator";
function evaluateRuleFired(rule: Rule, ctx: RoundContext): boolean {
  return evaluateNode(rule.node, ctx);
}

function evenPrices(price: number): Record<SymbolId, number> {
  const r = {} as Record<SymbolId, number>;
  for (const s of SYMBOLS) r[s] = price;
  return r;
}

function zeroHoldings(): Record<SymbolId, number> {
  const r = {} as Record<SymbolId, number>;
  for (const s of SYMBOLS) r[s] = 0;
  return r;
}

function zeroVolume(): Record<SymbolId, { buy: number; sell: number; total: number }> {
  const r = {} as Record<SymbolId, { buy: number; sell: number; total: number }>;
  for (const s of SYMBOLS) r[s] = { buy: 0, sell: 0, total: 0 };
  return r;
}

function zeroDeltas(): Record<SymbolId, { rose: boolean; fell: boolean; deltaPct: number }> {
  const r = {} as Record<SymbolId, { rose: boolean; fell: boolean; deltaPct: number }>;
  for (const s of SYMBOLS) r[s] = { rose: false, fell: false, deltaPct: 0 };
  return r;
}

function resolutionsToDeltas(
  res: Record<SymbolId, SymbolResolution>,
): Record<SymbolId, { rose: boolean; fell: boolean; deltaPct: number }> {
  const r = {} as Record<SymbolId, { rose: boolean; fell: boolean; deltaPct: number }>;
  for (const s of SYMBOLS) {
    r[s] = { rose: res[s].rose, fell: res[s].fell, deltaPct: res[s].deltaPct };
  }
  return r;
}
