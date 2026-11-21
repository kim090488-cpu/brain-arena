/**
 * 배플 규칙 시스템 타입. 기획서 §5.1~5.3.
 *
 * 설계 원칙:
 *   - problem/answer/state 유형을 모두 TypeScript로 좁혀서 평가기가 타입 안전.
 *   - 조건 유형(A~E)은 discriminated union + `conditionGroup()`로 그룹 판별.
 *   - 조건 조합은 깊이 2 제한(COND / AND / OR). 그 이상은 생성기가 거부.
 */

export const SYMBOLS = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;
export type SymbolId = (typeof SYMBOLS)[number];

/** 조건 유형 그룹. 생성기 유형 분산 제약과 상승·하락 비충돌 휴리스틱에 사용. */
export type ConditionGroup = "A_stock" | "B_volume" | "C_held" | "D_buysell" | "E_price";

export const CONDITION_GROUPS: ConditionGroup[] = [
  "A_stock",
  "B_volume",
  "C_held",
  "D_buysell",
  "E_price",
];

/**
 * 단일 조건. 기획서 §5.1의 5개 유형(A~E).
 *   A. 다른 종목 상승/하락 (직전 라운드 결과)
 *   B. 거래량 (라운드 N 데이터)
 *   C. 보유량 (라운드 N 종료 시점)
 *   D. 매수/매도 (라운드 N 거래)
 *   E. 가격·가격 변동 (라운드 N 시작가 + 라운드 N-1 시작가)
 */
export type Condition =
  // A. 다른 종목 상승/하락
  | { kind: "stock_rose"; target: SymbolId }
  | { kind: "stock_fell"; target: SymbolId }
  | { kind: "count_rose_at_least"; targets: SymbolId[]; threshold: number }
  | { kind: "count_fell_at_least"; targets: SymbolId[]; threshold: number }
  | { kind: "all_rose"; targets: SymbolId[] }
  | { kind: "all_fell"; targets: SymbolId[] }
  // B. 거래량
  | { kind: "volume_at_least"; target: SymbolId; qty: number }
  | { kind: "volume_at_most"; target: SymbolId; qty: number }
  | { kind: "volume_increased"; target: SymbolId }
  | { kind: "volume_decreased"; target: SymbolId }
  | { kind: "volume_growth_at_least"; target: SymbolId; pct: number }
  | { kind: "volume_rank_top"; target: SymbolId; rank: number }
  // C. 보유량
  | { kind: "total_held_at_least"; target: SymbolId; qty: number }
  | { kind: "total_held_at_most"; target: SymbolId; qty: number }
  | { kind: "any_player_held_at_least"; target: SymbolId; qty: number }
  | { kind: "held_ratio_at_least"; target: SymbolId; pct: number }
  | { kind: "total_held_increased"; target: SymbolId }
  | { kind: "total_held_decreased"; target: SymbolId }
  // D. 매수/매도
  | { kind: "buy_volume_at_least"; target: SymbolId; qty: number }
  | { kind: "sell_volume_at_least"; target: SymbolId; qty: number }
  | { kind: "net_buy_at_least"; target: SymbolId; qty: number }
  | { kind: "net_sell_at_least"; target: SymbolId; qty: number }
  | { kind: "buy_exceeds_sell"; target: SymbolId }
  | { kind: "sell_exceeds_buy"; target: SymbolId }
  // E. 가격
  | { kind: "price_at_least"; target: SymbolId; price: number }
  | { kind: "price_at_most"; target: SymbolId; price: number }
  | { kind: "price_rose_pct_at_least"; target: SymbolId; pct: number }
  | { kind: "price_fell_pct_at_least"; target: SymbolId; pct: number }
  | { kind: "price_broke_above"; target: SymbolId; price: number }
  | { kind: "price_broke_below"; target: SymbolId; price: number };

/** 조건 조합. 깊이 2까지만 허용. */
export type ConditionNode =
  | { op: "COND"; condition: Condition }
  | { op: "AND"; children: ConditionNode[] }
  | { op: "OR"; children: ConditionNode[] };

/** 상승 또는 하락 규칙. */
export type Rule = {
  target: SymbolId;             // 발동 시 영향받는 종목
  trigger: "rise" | "fall";
  node: ConditionNode;
  /** 상승 규칙: +5~+25 (양수). 하락 규칙: -5~-25 (음수). 5% 단위. */
  deltaPct: number;
};

/** 게임 전체 규칙 세트. 길이 16 보장 (8종목 × rise/fall). */
export type RuleSet = {
  rules: Rule[];
};

/** 조건이 어느 그룹(A~E)에 속하는지. 생성기 제약에 사용. */
export function conditionGroup(c: Condition): ConditionGroup {
  switch (c.kind) {
    case "stock_rose":
    case "stock_fell":
    case "count_rose_at_least":
    case "count_fell_at_least":
    case "all_rose":
    case "all_fell":
      return "A_stock";
    case "volume_at_least":
    case "volume_at_most":
    case "volume_increased":
    case "volume_decreased":
    case "volume_growth_at_least":
    case "volume_rank_top":
      return "B_volume";
    case "total_held_at_least":
    case "total_held_at_most":
    case "any_player_held_at_least":
    case "held_ratio_at_least":
    case "total_held_increased":
    case "total_held_decreased":
      return "C_held";
    case "buy_volume_at_least":
    case "sell_volume_at_least":
    case "net_buy_at_least":
    case "net_sell_at_least":
    case "buy_exceeds_sell":
    case "sell_exceeds_buy":
      return "D_buysell";
    case "price_at_least":
    case "price_at_most":
    case "price_rose_pct_at_least":
    case "price_fell_pct_at_least":
    case "price_broke_above":
    case "price_broke_below":
      return "E_price";
  }
}

/** 조건에 등장하는 모든 종목 (자기 참조 금지 검증용). */
export function conditionTargets(c: Condition): SymbolId[] {
  switch (c.kind) {
    case "count_rose_at_least":
    case "count_fell_at_least":
    case "all_rose":
    case "all_fell":
      return [...c.targets];
    default:
      // 나머지는 모두 { target: SymbolId } 또는 single target 필드
      return "target" in c ? [c.target] : [];
  }
}

/** 노드 트리의 모든 종목 (자기 참조 금지 검증용). */
export function nodeTargets(n: ConditionNode): SymbolId[] {
  if (n.op === "COND") return conditionTargets(n.condition);
  return n.children.flatMap(nodeTargets);
}

/** 노드의 모든 조건 그룹. */
export function nodeGroups(n: ConditionNode): ConditionGroup[] {
  if (n.op === "COND") return [conditionGroup(n.condition)];
  return n.children.flatMap(nodeGroups);
}
