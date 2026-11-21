/**
 * 배플 규칙 평가기. 기획서 §5.1~5.4, §5.6.
 *
 *   evaluateCondition — 단일 조건을 ctx로 평가
 *   evaluateNode       — AND/OR 트리 평가
 *   evaluateRound      — 전체 RuleSet을 평가하여 종목별 상승/하락 결정
 *   applyDeltas        — 평가 결과로 신규 가격 계산 (1원 바닥)
 *
 * 상승+하락 동시 충족 처리 (§5.4): 변동률 상쇄 합산.
 *   deltaPct = Σ(상승 규칙 deltaPct) + Σ(하락 규칙 deltaPct)
 *   (하락 규칙 deltaPct는 이미 음수로 저장되어 있다는 전제)
 */

import { SYMBOLS, type Condition, type ConditionNode, type RuleSet, type SymbolId } from "./types";
import type { RoundContext } from "./context";

export function evaluateCondition(cond: Condition, ctx: RoundContext): boolean {
  switch (cond.kind) {
    // A. 다른 종목 상승/하락
    case "stock_rose":
      return ctx.prevDeltas[cond.target].rose;
    case "stock_fell":
      return ctx.prevDeltas[cond.target].fell;
    case "count_rose_at_least":
      return cond.targets.filter((s) => ctx.prevDeltas[s].rose).length >= cond.threshold;
    case "count_fell_at_least":
      return cond.targets.filter((s) => ctx.prevDeltas[s].fell).length >= cond.threshold;
    case "all_rose":
      return cond.targets.every((s) => ctx.prevDeltas[s].rose);
    case "all_fell":
      return cond.targets.every((s) => ctx.prevDeltas[s].fell);

    // B. 거래량
    case "volume_at_least":
      return ctx.volume[cond.target].total >= cond.qty;
    case "volume_at_most":
      return ctx.volume[cond.target].total <= cond.qty;
    case "volume_increased":
      return ctx.volume[cond.target].total > ctx.prevVolume[cond.target].total;
    case "volume_decreased":
      return ctx.volume[cond.target].total < ctx.prevVolume[cond.target].total;
    case "volume_growth_at_least": {
      const prev = ctx.prevVolume[cond.target].total;
      const cur = ctx.volume[cond.target].total;
      // 이전 거래량 0이면 증가율 정의 불가. 안전하게 false.
      if (prev === 0) return false;
      return ((cur - prev) / prev) * 100 >= cond.pct;
    }
    case "volume_rank_top": {
      const sorted = SYMBOLS
        .map((s) => ({ s, v: ctx.volume[s].total }))
        .sort((a, b) => b.v - a.v);
      const targetRankIdx = sorted.findIndex((x) => x.s === cond.target);
      return targetRankIdx >= 0 && targetRankIdx + 1 <= cond.rank;
    }

    // C. 보유량
    case "total_held_at_least":
      return ctx.totalHeld[cond.target] >= cond.qty;
    case "total_held_at_most":
      return ctx.totalHeld[cond.target] <= cond.qty;
    case "any_player_held_at_least":
      return ctx.playerHoldings.some((h) => (h[cond.target] ?? 0) >= cond.qty);
    case "held_ratio_at_least": {
      const totalAll = SYMBOLS.reduce((sum, s) => sum + ctx.totalHeld[s], 0);
      if (totalAll === 0) return false;
      return (ctx.totalHeld[cond.target] / totalAll) * 100 >= cond.pct;
    }
    case "total_held_increased":
      return ctx.totalHeld[cond.target] > ctx.prevTotalHeld[cond.target];
    case "total_held_decreased":
      return ctx.totalHeld[cond.target] < ctx.prevTotalHeld[cond.target];

    // D. 매수/매도
    case "buy_volume_at_least":
      return ctx.volume[cond.target].buy >= cond.qty;
    case "sell_volume_at_least":
      return ctx.volume[cond.target].sell >= cond.qty;
    case "net_buy_at_least":
      return ctx.volume[cond.target].buy - ctx.volume[cond.target].sell >= cond.qty;
    case "net_sell_at_least":
      return ctx.volume[cond.target].sell - ctx.volume[cond.target].buy >= cond.qty;
    case "buy_exceeds_sell":
      return ctx.volume[cond.target].buy > ctx.volume[cond.target].sell;
    case "sell_exceeds_buy":
      return ctx.volume[cond.target].sell > ctx.volume[cond.target].buy;

    // E. 가격
    case "price_at_least":
      return ctx.startingPrices[cond.target] >= cond.price;
    case "price_at_most":
      return ctx.startingPrices[cond.target] <= cond.price;
    case "price_rose_pct_at_least": {
      const prev = ctx.prevStartingPrices[cond.target];
      const cur = ctx.startingPrices[cond.target];
      if (prev <= 0) return false;
      return ((cur - prev) / prev) * 100 >= cond.pct;
    }
    case "price_fell_pct_at_least": {
      const prev = ctx.prevStartingPrices[cond.target];
      const cur = ctx.startingPrices[cond.target];
      if (prev <= 0) return false;
      return ((prev - cur) / prev) * 100 >= cond.pct;
    }
    case "price_broke_above":
      return (
        ctx.prevStartingPrices[cond.target] < cond.price &&
        ctx.startingPrices[cond.target] >= cond.price
      );
    case "price_broke_below":
      return (
        ctx.prevStartingPrices[cond.target] > cond.price &&
        ctx.startingPrices[cond.target] <= cond.price
      );
  }
}

export function evaluateNode(node: ConditionNode, ctx: RoundContext): boolean {
  switch (node.op) {
    case "COND":
      return evaluateCondition(node.condition, ctx);
    case "AND":
      return node.children.every((c) => evaluateNode(c, ctx));
    case "OR":
      return node.children.some((c) => evaluateNode(c, ctx));
  }
}

/** 한 종목의 최종 평가 결과. */
export type SymbolResolution = {
  symbol: SymbolId;
  rose: boolean;      // 어떤 상승 규칙이라도 발동했는지
  fell: boolean;      // 어떤 하락 규칙이라도 발동했는지
  deltaPct: number;   // 상승·하락 합산 (하락 규칙 deltaPct는 음수이므로 자연 상쇄)
};

/**
 * 한 라운드의 전체 RuleSet을 평가.
 * 상승 + 하락 동시 충족 시: 변동률을 그대로 합산(§5.4).
 */
export function evaluateRound(
  ruleSet: RuleSet,
  ctx: RoundContext,
): Record<SymbolId, SymbolResolution> {
  const result = {} as Record<SymbolId, SymbolResolution>;
  for (const s of SYMBOLS) {
    result[s] = { symbol: s, rose: false, fell: false, deltaPct: 0 };
  }
  for (const rule of ruleSet.rules) {
    if (!evaluateNode(rule.node, ctx)) continue;
    const r = result[rule.target];
    if (rule.trigger === "rise") {
      r.rose = true;
    } else {
      r.fell = true;
    }
    r.deltaPct += rule.deltaPct;
  }
  return result;
}

/**
 * 평가 결과로 신규 가격 계산.
 * price_next = max(1, round(price * (1 + delta/100)))
 */
export function applyDeltas(
  startingPrices: Record<SymbolId, number>,
  resolutions: Record<SymbolId, SymbolResolution>,
): Record<SymbolId, number> {
  const next = {} as Record<SymbolId, number>;
  for (const s of SYMBOLS) {
    const p = startingPrices[s];
    const d = resolutions[s].deltaPct;
    const n = Math.round(p * (1 + d / 100));
    next[s] = Math.max(1, n);
  }
  return next;
}
