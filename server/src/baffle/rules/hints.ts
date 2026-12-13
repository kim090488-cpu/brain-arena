/**
 * 힌트 공개 시스템. 사용자 피드백 기반.
 *
 * 설계:
 *   - 각 규칙(Rule)을 "자연어 템플릿"으로 변환. 템플릿은 literal과 hint 토큰의 배열.
 *   - 처음부터 공개: 대상 종목(target), trigger(상승/하락), 변동률, AND/OR 구조
 *   - 가려지는 hint 토큰: 참조 종목, 숫자(threshold/qty/pct/rank/price), 액션 단어
 *   - 매 라운드 종료 시 서버가 hint ID 큐에서 N개씩 reveal → state.revealedHintIds에 push
 *   - UI는 공개된 hint ID 집합에 따라 토큰을 자연어 or "???"로 렌더
 */

import type { Condition, ConditionNode, Rule, RuleSet, SymbolId } from "./types";

/** 템플릿 토큰. UI 렌더 단위. */
export type HintToken =
  | { kind: "literal"; text: string }
  | { kind: "hint"; id: string; value: string; info?: string };

export type RuleTemplate = {
  ruleIndex: number;              // ruleSet.rules의 index
  target: SymbolId;               // 대상 종목 (공개)
  trigger: "rise" | "fall";       // 공개
  deltaPct: number;               // 공개
  tokens: HintToken[];            // 조건 토큰 배열
};

export type TemplateSet = {
  templates: RuleTemplate[];
  hintQueue: string[];            // 공개될 순서(이미 셔플됨)
};

/** 전체 규칙 세트를 템플릿 + 셔플된 hint 큐로 변환. */
export function buildTemplateSet(
  ruleSet: RuleSet,
  rng: () => number = Math.random,
): TemplateSet {
  const templates: RuleTemplate[] = [];
  const allHintIds: string[] = [];

  ruleSet.rules.forEach((rule, idx) => {
    const t = ruleToTemplate(rule, idx);
    templates.push(t);
    for (const tok of t.tokens) {
      if (tok.kind === "hint") allHintIds.push(tok.id);
    }
  });

  // Fisher-Yates
  const queue = [...allHintIds];
  for (let i = queue.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [queue[i], queue[j]] = [queue[j], queue[i]];
  }

  return { templates, hintQueue: queue };
}

function ruleToTemplate(rule: Rule, idx: number): RuleTemplate {
  const prefix = `r${idx}`;
  return {
    ruleIndex: idx,
    target: rule.target,
    trigger: rule.trigger,
    deltaPct: rule.deltaPct,
    tokens: nodeTokens(rule.node, prefix),
  };
}

function nodeTokens(n: ConditionNode, pathPrefix: string): HintToken[] {
  if (n.op === "COND") return condTokens(n.condition, pathPrefix);
  const sep = n.op === "AND" ? " 그리고 " : " 또는 ";
  const out: HintToken[] = [{ kind: "literal", text: "(" }];
  n.children.forEach((c, i) => {
    if (i > 0) out.push({ kind: "literal", text: sep });
    out.push(...nodeTokens(c, `${pathPrefix}_${i}`));
  });
  out.push({ kind: "literal", text: ")" });
  return out;
}

// ----------------------------------------------------------------
// 조건별 토큰 분해 (30개 kind)
//
// 토큰 ID 규칙: `${prefix}_${slot}` — slot은 조건 내부 변수 역할
// 예: r0_0_t (0번 규칙의 0번 리프 조건의 target)
// ----------------------------------------------------------------

function condTokens(c: Condition, p: string): HintToken[] {
  const H = (slot: string, value: string, info?: string): HintToken => ({
    kind: "hint",
    id: `${p}_${slot}`,
    value,
    info,
  });
  const L = (text: string): HintToken => ({ kind: "literal", text });

  switch (c.kind) {
    // A. 다른 종목 상승/하락
    case "stock_rose":
      return [H("t", c.target, "symbol"), L("가 "), H("a", "상승", "action")];
    case "stock_fell":
      return [H("t", c.target, "symbol"), L("가 "), H("a", "하락", "action")];
    case "count_rose_at_least":
      return [
        ...joinSymbols(c.targets, p),
        L(" 중 "),
        H("n", String(c.threshold), "num"),
        L("종목 이상 "),
        H("a", "상승", "action"),
      ];
    case "count_fell_at_least":
      return [
        ...joinSymbols(c.targets, p),
        L(" 중 "),
        H("n", String(c.threshold), "num"),
        L("종목 이상 "),
        H("a", "하락", "action"),
      ];
    case "all_rose":
      return [...joinSymbols(c.targets, p), L(" 모두 "), H("a", "상승", "action")];
    case "all_fell":
      return [...joinSymbols(c.targets, p), L(" 모두 "), H("a", "하락", "action")];

    // B. 거래량
    case "volume_at_least":
      return [
        H("t", c.target, "symbol"),
        L(" 거래량이 "),
        H("n", String(c.qty), "num"),
        L("주 이상"),
      ];
    case "volume_at_most":
      return [
        H("t", c.target, "symbol"),
        L(" 거래량이 "),
        H("n", String(c.qty), "num"),
        L("주 이하"),
      ];
    case "volume_increased":
      return [H("t", c.target, "symbol"), L(" 거래량이 "), H("a", "증가", "action")];
    case "volume_decreased":
      return [H("t", c.target, "symbol"), L(" 거래량이 "), H("a", "감소", "action")];
    case "volume_growth_at_least":
      return [
        H("t", c.target, "symbol"),
        L(" 거래량이 "),
        H("n", `${c.pct}%`, "num"),
        L(" 이상 "),
        H("a", "증가", "action"),
      ];
    case "volume_rank_top":
      return [
        H("t", c.target, "symbol"),
        L("가 거래량 상위 "),
        H("n", String(c.rank), "num"),
        L("위 안"),
      ];

    // C. 보유량
    case "total_held_at_least":
      return [
        H("t", c.target, "symbol"),
        L(" 전체 보유 합계가 "),
        H("n", String(c.qty), "num"),
        L("주 이상"),
      ];
    case "total_held_at_most":
      return [
        H("t", c.target, "symbol"),
        L(" 전체 보유 합계가 "),
        H("n", String(c.qty), "num"),
        L("주 이하"),
      ];
    case "any_player_held_at_least":
      return [
        H("t", c.target, "symbol"),
        L("를 "),
        H("n", String(c.qty), "num"),
        L("주 이상 보유한 플레이어 있음"),
      ];
    case "held_ratio_at_least":
      return [
        H("t", c.target, "symbol"),
        L("가 전체 보유량 중 "),
        H("n", `${c.pct}%`, "num"),
        L(" 이상 차지"),
      ];
    case "total_held_increased":
      return [H("t", c.target, "symbol"), L(" 전체 보유량이 "), H("a", "증가", "action")];
    case "total_held_decreased":
      return [H("t", c.target, "symbol"), L(" 전체 보유량이 "), H("a", "감소", "action")];

    // D. 매수/매도
    case "buy_volume_at_least":
      return [
        H("t", c.target, "symbol"),
        L(" 매수량이 "),
        H("n", String(c.qty), "num"),
        L("주 이상"),
      ];
    case "sell_volume_at_least":
      return [
        H("t", c.target, "symbol"),
        L(" 매도량이 "),
        H("n", String(c.qty), "num"),
        L("주 이상"),
      ];
    case "net_buy_at_least":
      return [
        H("t", c.target, "symbol"),
        L(" 순매수가 "),
        H("n", String(c.qty), "num"),
        L("주 이상"),
      ];
    case "net_sell_at_least":
      return [
        H("t", c.target, "symbol"),
        L(" 순매도가 "),
        H("n", String(c.qty), "num"),
        L("주 이상"),
      ];
    case "buy_exceeds_sell":
      return [
        H("t", c.target, "symbol"),
        L("는 "),
        H("a", "매수가 매도보다 많음", "action"),
      ];
    case "sell_exceeds_buy":
      return [
        H("t", c.target, "symbol"),
        L("는 "),
        H("a", "매도가 매수보다 많음", "action"),
      ];

    // E. 가격
    case "price_at_least":
      return [
        H("t", c.target, "symbol"),
        L(" 가격이 "),
        H("n", String(c.price), "num"),
        L("원 이상"),
      ];
    case "price_at_most":
      return [
        H("t", c.target, "symbol"),
        L(" 가격이 "),
        H("n", String(c.price), "num"),
        L("원 이하"),
      ];
    case "price_rose_pct_at_least":
      return [
        H("t", c.target, "symbol"),
        L(" 가격이 "),
        H("n", `${c.pct}%`, "num"),
        L(" 이상 "),
        H("a", "상승", "action"),
      ];
    case "price_fell_pct_at_least":
      return [
        H("t", c.target, "symbol"),
        L(" 가격이 "),
        H("n", `${c.pct}%`, "num"),
        L(" 이상 "),
        H("a", "하락", "action"),
      ];
    case "price_broke_above":
      return [
        H("t", c.target, "symbol"),
        L(" 가격이 "),
        H("n", String(c.price), "num"),
        L("원 위로 "),
        H("a", "돌파", "action"),
      ];
    case "price_broke_below":
      return [
        H("t", c.target, "symbol"),
        L(" 가격이 "),
        H("n", String(c.price), "num"),
        L("원 아래로 "),
        H("a", "하락", "action"),
      ];
  }
}

function joinSymbols(symbols: SymbolId[], p: string): HintToken[] {
  const out: HintToken[] = [];
  symbols.forEach((s, i) => {
    if (i > 0) out.push({ kind: "literal", text: "," });
    out.push({ kind: "hint", id: `${p}_s${i}`, value: s, info: "symbol" });
  });
  return out;
}
