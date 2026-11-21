/**
 * 배플 규칙 생성기. 기획서 §5.5.
 *
 * 생성 전략:
 *   1) 각 종목 X에 대해 상승·하락 규칙을 각각 1개씩 생성.
 *   2) 상승·하락 조건은 서로 다른 종목을 참조 + 서로 다른 조건 그룹(A~E) 사용.
 *      (비충돌 휴리스틱, 기획서 §5.5 항목 6~7)
 *   3) 자기 참조 금지: X의 규칙에서 X 자신의 "stock_*"/"price_*" 조건은 피함.
 *      거래량·보유량·매수매도는 자기 자신도 참조 가능(기획서 §5.5 항목 4).
 *   4) 조건 개수 1~3 혼합, 변동률 5~25% 혼합 (5% 단위).
 *   5) 유형 분산: 전체 16 규칙에서 5개 그룹(A~E) 각각 최소 2회 이상.
 *      부족한 그룹이 있으면 종목 완료 후 보정 패스로 해당 그룹 조건을 끼워넣는다.
 *
 * 몬테카를로 밸런스 검증은 Phase 4-D에서 추가.
 */

import {
  SYMBOLS,
  CONDITION_GROUPS,
  conditionGroup,
  nodeGroups,
  nodeTargets,
  type Condition,
  type ConditionGroup,
  type ConditionNode,
  type Rule,
  type RuleSet,
  type SymbolId,
} from "./types";

export type GeneratorOptions = {
  /** 테스트/재현용 시드. 생략 시 Math.random. */
  rng?: () => number;
};

export function generateRuleSet(opts: GeneratorOptions = {}): RuleSet {
  const rng = opts.rng ?? Math.random;
  const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)];
  const pickN = <T>(arr: readonly T[], n: number): T[] => {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a.slice(0, n);
  };

  const rules: Rule[] = [];

  for (const self of SYMBOLS) {
    // 상승·하락 조건을 서로 다른 그룹 2개로 뽑음 (비충돌)
    const [gRise, gFall] = pickN(CONDITION_GROUPS, 2);

    // 상승·하락이 서로 다른 종목을 참조하도록 pool 분할 (self 제외한 7개)
    const others = SYMBOLS.filter((s) => s !== self);
    const shuffled = pickN(others, others.length);
    // 가능한 균등 분할: 앞쪽 4개는 rise 조건에, 뒤쪽 3개는 fall 조건에
    const risePool = shuffled.slice(0, 4);
    const fallPool = shuffled.slice(4);

    const riseNode = makeNode(gRise, self, risePool, pick, rng);
    const fallNode = makeNode(gFall, self, fallPool, pick, rng);

    const riseDelta = randomDelta(rng, "rise");
    const fallDelta = randomDelta(rng, "fall");

    rules.push({ target: self, trigger: "rise", node: riseNode, deltaPct: riseDelta });
    rules.push({ target: self, trigger: "fall", node: fallNode, deltaPct: fallDelta });
  }

  // 유형 분산 보정: 각 그룹이 최소 2번 이상 등장하도록
  balanceGroupCoverage(rules, pick, rng);

  return { rules };
}

// ----------------------------------------------------------------
// 노드 생성
// ----------------------------------------------------------------

/**
 * 지정 그룹에서 1~3개 조건을 뽑아 AND/OR 노드 생성.
 *
 * @param self       이 규칙이 속한 종목. A 그룹(stock_*) / E 그룹(price_*)
 *                   에서는 self를 참조 대상에서 제외.
 * @param pool       조건이 참조할 수 있는 종목 후보 (self 제외된 다른 종목들).
 *                   단 B/C/D 그룹은 self도 참조 가능하므로 내부에서 다시 확장.
 */
function makeNode(
  group: ConditionGroup,
  self: SymbolId,
  pool: SymbolId[],
  pick: <T>(arr: readonly T[]) => T,
  rng: () => number,
): ConditionNode {
  const count = pickCount(rng);  // 1 | 2 | 3
  const conditions: Condition[] = [];
  const seen = new Set<string>();

  let attempts = 0;
  while (conditions.length < count && attempts < 20) {
    attempts += 1;
    const c = makeCondition(group, self, pool, pick, rng);
    const key = conditionKey(c);
    if (seen.has(key)) continue;
    seen.add(key);
    conditions.push(c);
  }

  if (conditions.length === 1) {
    return { op: "COND", condition: conditions[0] };
  }

  // 2개 조건: AND 40% / OR 60%. 3개 조건: OR 전용(3-AND는 발동 확률 극히 낮음).
  const op: "AND" | "OR" =
    conditions.length === 3 ? "OR" : rng() < 0.4 ? "AND" : "OR";
  return {
    op,
    children: conditions.map((c) => ({ op: "COND", condition: c })),
  };
}

/** 조건의 식별 키 (중복 방지용). targets 배열은 정렬해서 순서 무시. */
export function conditionKey(c: Condition): string {
  const parts: string[] = [c.kind];
  if ("target" in c) parts.push(`t=${c.target}`);
  if ("targets" in c) parts.push(`ts=${[...c.targets].sort().join(",")}`);
  if ("threshold" in c) parts.push(`th=${c.threshold}`);
  if ("qty" in c) parts.push(`q=${c.qty}`);
  if ("pct" in c) parts.push(`p=${c.pct}`);
  if ("rank" in c) parts.push(`r=${c.rank}`);
  if ("price" in c) parts.push(`pr=${c.price}`);
  return parts.join("|");
}

function pickCount(rng: () => number): 1 | 2 | 3 {
  const r = rng();
  if (r < 0.55) return 1;
  if (r < 0.9) return 2;
  return 3;
}

// ----------------------------------------------------------------
// 단일 조건 생성 (그룹별 서브 종류 중 하나)
// ----------------------------------------------------------------

function makeCondition(
  group: ConditionGroup,
  self: SymbolId,
  pool: SymbolId[],
  pick: <T>(arr: readonly T[]) => T,
  rng: () => number,
): Condition {
  // B, C, D 그룹은 self 참조 가능 → pool에 self 추가
  const widePool = group === "A_stock" || group === "E_price" ? pool : [...pool, self];
  if (widePool.length === 0) {
    // 극단적 케이스: fall 쪽에 3개만 있는 상황에서 A/E 그룹 요청 등.
    // fallback: A 그룹은 pool로 강제. 비어있으면 대충 "stock_rose(다른 아무 종목)"로.
    const safePool = pool.length > 0 ? pool : SYMBOLS.filter((s) => s !== self);
    return makeConditionWithPool(group, safePool, pick, rng);
  }
  return makeConditionWithPool(group, widePool, pick, rng);
}

function makeConditionWithPool(
  group: ConditionGroup,
  pool: SymbolId[],
  pick: <T>(arr: readonly T[]) => T,
  rng: () => number,
): Condition {
  switch (group) {
    case "A_stock":
      return makeStockCondition(pool, pick, rng);
    case "B_volume":
      return makeVolumeCondition(pool, pick, rng);
    case "C_held":
      return makeHeldCondition(pool, pick, rng);
    case "D_buysell":
      return makeBuySellCondition(pool, pick, rng);
    case "E_price":
      return makePriceCondition(pool, pick, rng);
  }
}

function makeStockCondition(
  pool: SymbolId[],
  pick: <T>(arr: readonly T[]) => T,
  rng: () => number,
): Condition {
  const sub = Math.floor(rng() * 6);
  switch (sub) {
    case 0: return { kind: "stock_rose", target: pick(pool) };
    case 1: return { kind: "stock_fell", target: pick(pool) };
    case 2: {
      const n = Math.min(3, pool.length);
      const targets = pickMulti(pool, Math.max(2, n), rng);
      return { kind: "count_rose_at_least", targets, threshold: Math.max(1, Math.floor(targets.length / 2)) };
    }
    case 3: {
      const n = Math.min(3, pool.length);
      const targets = pickMulti(pool, Math.max(2, n), rng);
      return { kind: "count_fell_at_least", targets, threshold: Math.max(1, Math.floor(targets.length / 2)) };
    }
    case 4: {
      const targets = pickMulti(pool, Math.min(2, pool.length), rng);
      return { kind: "all_rose", targets };
    }
    default: {
      const targets = pickMulti(pool, Math.min(2, pool.length), rng);
      return { kind: "all_fell", targets };
    }
  }
}

// 임계값은 Phase 4-D 몬테카를로 시뮬(5명 × 라운드당 2~4거래 × 1~10주 범위)에 맞춰 튜닝됨.
// 가짜 플레이어 기본값 기준 라운드별 종목당 평균 거래량은 10~20주 정도.

function makeVolumeCondition(
  pool: SymbolId[],
  pick: <T>(arr: readonly T[]) => T,
  rng: () => number,
): Condition {
  const sub = Math.floor(rng() * 6);
  const target = pick(pool);
  switch (sub) {
    case 0: return { kind: "volume_at_least", target, qty: pickQty(rng, 10, 30, 5) };
    case 1: return { kind: "volume_at_most", target, qty: pickQty(rng, 3, 10, 1) };
    case 2: return { kind: "volume_increased", target };
    case 3: return { kind: "volume_decreased", target };
    case 4: return { kind: "volume_growth_at_least", target, pct: pickQty(rng, 20, 60, 10) };
    default: return { kind: "volume_rank_top", target, rank: pickQty(rng, 1, 3, 1) };
  }
}

function makeHeldCondition(
  pool: SymbolId[],
  pick: <T>(arr: readonly T[]) => T,
  rng: () => number,
): Condition {
  const sub = Math.floor(rng() * 6);
  const target = pick(pool);
  switch (sub) {
    case 0: return { kind: "total_held_at_least", target, qty: pickQty(rng, 10, 40, 5) };
    case 1: return { kind: "total_held_at_most", target, qty: pickQty(rng, 3, 10, 1) };
    case 2: return { kind: "any_player_held_at_least", target, qty: pickQty(rng, 3, 15, 2) };
    case 3: return { kind: "held_ratio_at_least", target, pct: pickQty(rng, 15, 25, 5) };
    case 4: return { kind: "total_held_increased", target };
    default: return { kind: "total_held_decreased", target };
  }
}

function makeBuySellCondition(
  pool: SymbolId[],
  pick: <T>(arr: readonly T[]) => T,
  rng: () => number,
): Condition {
  const sub = Math.floor(rng() * 6);
  const target = pick(pool);
  switch (sub) {
    case 0: return { kind: "buy_volume_at_least", target, qty: pickQty(rng, 5, 20, 5) };
    case 1: return { kind: "sell_volume_at_least", target, qty: pickQty(rng, 5, 20, 5) };
    case 2: return { kind: "net_buy_at_least", target, qty: pickQty(rng, 3, 12, 3) };
    case 3: return { kind: "net_sell_at_least", target, qty: pickQty(rng, 3, 12, 3) };
    case 4: return { kind: "buy_exceeds_sell", target };
    default: return { kind: "sell_exceeds_buy", target };
  }
}

function makePriceCondition(
  pool: SymbolId[],
  pick: <T>(arr: readonly T[]) => T,
  rng: () => number,
): Condition {
  const sub = Math.floor(rng() * 6);
  const target = pick(pool);
  switch (sub) {
    case 0: return { kind: "price_at_least", target, price: pickQty(rng, 110, 160, 10) };
    case 1: return { kind: "price_at_most", target, price: pickQty(rng, 60, 90, 10) };
    case 2: return { kind: "price_rose_pct_at_least", target, pct: pickQty(rng, 5, 20, 5) };
    case 3: return { kind: "price_fell_pct_at_least", target, pct: pickQty(rng, 5, 20, 5) };
    case 4: return { kind: "price_broke_above", target, price: pickQty(rng, 110, 150, 10) };
    default: return { kind: "price_broke_below", target, price: pickQty(rng, 70, 95, 5) };
  }
}

// ----------------------------------------------------------------
// 보조
// ----------------------------------------------------------------

function pickMulti<T>(arr: readonly T[], n: number, rng: () => number): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, Math.min(n, a.length));
}

/** min~max 범위에서 step 단위로. inclusive. */
function pickQty(rng: () => number, min: number, max: number, step: number): number {
  const steps = Math.floor((max - min) / step);
  return min + Math.floor(rng() * (steps + 1)) * step;
}

function randomDelta(rng: () => number, dir: "rise" | "fall"): number {
  // 5% 단위, 5~25%
  const mag = 5 + Math.floor(rng() * 5) * 5;   // 5, 10, 15, 20, 25
  return dir === "rise" ? mag : -mag;
}

// ----------------------------------------------------------------
// 유형 분산 보정: 각 그룹이 최소 2번 이상 등장하도록
// ----------------------------------------------------------------

function balanceGroupCoverage(
  rules: Rule[],
  pick: <T>(arr: readonly T[]) => T,
  rng: () => number,
) {
  for (let pass = 0; pass < 3; pass++) {
    const counts = countGroups(rules);
    const missing = CONDITION_GROUPS.filter((g) => counts[g] < 2);
    if (missing.length === 0) return;

    // 각 부족 그룹에 대해, 가장 흔한 그룹을 1개 찾아 치환
    for (const target of missing) {
      const overused = CONDITION_GROUPS
        .filter((g) => counts[g] >= 4)
        .sort((a, b) => counts[b] - counts[a])[0];
      if (!overused) break;

      // overused 그룹만 쓰는 규칙 중 하나를 랜덤으로 선택해 target 그룹 조건으로 치환
      const idx = rules.findIndex((r) => {
        const gs = nodeGroups(r.node);
        return gs.length > 0 && gs.every((g) => g === overused);
      });
      if (idx === -1) continue;

      const rule = rules[idx];
      const selfPool = SYMBOLS.filter((s) => s !== rule.target);
      const newCond = makeConditionWithPool(target, selfPool, pick, rng);
      rules[idx] = {
        ...rule,
        node: { op: "COND", condition: newCond },
      };
      counts[target] = (counts[target] ?? 0) + 1;
      counts[overused] = (counts[overused] ?? 0) - 1;
    }
  }
}

function countGroups(rules: Rule[]): Record<ConditionGroup, number> {
  const c: Record<ConditionGroup, number> = {
    A_stock: 0, B_volume: 0, C_held: 0, D_buysell: 0, E_price: 0,
  };
  for (const r of rules) {
    for (const g of nodeGroups(r.node)) c[g] += 1;
  }
  return c;
}

// ----------------------------------------------------------------
// 포맷팅 (디버그·결과 공개용)
// ----------------------------------------------------------------

export function formatRuleSet(rs: RuleSet): string {
  const byTarget: Record<string, { rise?: string; fall?: string }> = {};
  for (const r of rs.rules) {
    const line = `${formatNode(r.node)} → ${r.trigger === "rise" ? "+" : ""}${r.deltaPct}%`;
    byTarget[r.target] ??= {};
    if (r.trigger === "rise") byTarget[r.target].rise = line;
    else byTarget[r.target].fall = line;
  }
  const lines: string[] = [];
  for (const s of SYMBOLS) {
    lines.push(`[${s}]`);
    lines.push(`  상승: ${byTarget[s]?.rise ?? "(없음)"}`);
    lines.push(`  하락: ${byTarget[s]?.fall ?? "(없음)"}`);
  }
  return lines.join("\n");
}

export function formatNode(n: ConditionNode): string {
  if (n.op === "COND") return formatCondition(n.condition);
  const sep = n.op === "AND" ? " AND " : " OR ";
  return "(" + n.children.map(formatNode).join(sep) + ")";
}

export function formatCondition(c: Condition): string {
  switch (c.kind) {
    case "stock_rose":            return `${c.target} 상승`;
    case "stock_fell":            return `${c.target} 하락`;
    case "count_rose_at_least":   return `${c.targets.join(",")} 중 ${c.threshold}개 이상 상승`;
    case "count_fell_at_least":   return `${c.targets.join(",")} 중 ${c.threshold}개 이상 하락`;
    case "all_rose":              return `${c.targets.join(",")} 모두 상승`;
    case "all_fell":              return `${c.targets.join(",")} 모두 하락`;
    case "volume_at_least":       return `${c.target} 거래량 ${c.qty}+`;
    case "volume_at_most":        return `${c.target} 거래량 ${c.qty} 이하`;
    case "volume_increased":      return `${c.target} 거래량 증가`;
    case "volume_decreased":      return `${c.target} 거래량 감소`;
    case "volume_growth_at_least":return `${c.target} 거래량 ${c.pct}%+ 증가`;
    case "volume_rank_top":       return `${c.target} 거래량 ${c.rank}위 이내`;
    case "total_held_at_least":   return `${c.target} 총보유 ${c.qty}+`;
    case "total_held_at_most":    return `${c.target} 총보유 ${c.qty} 이하`;
    case "any_player_held_at_least": return `누군가 ${c.target} ${c.qty}+ 보유`;
    case "held_ratio_at_least":   return `${c.target} 보유비중 ${c.pct}%+`;
    case "total_held_increased":  return `${c.target} 보유 증가`;
    case "total_held_decreased":  return `${c.target} 보유 감소`;
    case "buy_volume_at_least":   return `${c.target} 매수 ${c.qty}+`;
    case "sell_volume_at_least":  return `${c.target} 매도 ${c.qty}+`;
    case "net_buy_at_least":      return `${c.target} 순매수 ${c.qty}+`;
    case "net_sell_at_least":     return `${c.target} 순매도 ${c.qty}+`;
    case "buy_exceeds_sell":      return `${c.target} 매수>매도`;
    case "sell_exceeds_buy":      return `${c.target} 매도>매수`;
    case "price_at_least":        return `${c.target} 가격 ${c.price}+`;
    case "price_at_most":         return `${c.target} 가격 ${c.price} 이하`;
    case "price_rose_pct_at_least":return `${c.target} ${c.pct}%+ 상승`;
    case "price_fell_pct_at_least":return `${c.target} ${c.pct}%+ 하락`;
    case "price_broke_above":     return `${c.target} ${c.price} 돌파`;
    case "price_broke_below":     return `${c.target} ${c.price} 이하로 하락`;
  }
}

/**
 * 생성 결과 요약 통계. 디버깅·검증용.
 */
export function ruleSetSummary(rs: RuleSet): {
  totalRules: number;
  byGroup: Record<ConditionGroup, number>;
  selfReference: string[];
  conflictHeuristic: string[];
} {
  const byGroup = countGroups(rs.rules);
  const selfReference: string[] = [];
  const conflictHeuristic: string[] = [];

  // 자기 참조 검증 (A/E 그룹 한정)
  for (const r of rs.rules) {
    const groups = nodeGroups(r.node);
    const targets = nodeTargets(r.node);
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      const t = targets[i];
      if ((g === "A_stock" || g === "E_price") && t === r.target) {
        selfReference.push(`${r.target} ${r.trigger}: 자기 참조 (${t})`);
      }
    }
  }

  // 비충돌 검증: 같은 종목의 rise·fall 규칙이 다른 그룹·다른 종목인지
  const byTarget = new Map<SymbolId, { rise?: Rule; fall?: Rule }>();
  for (const r of rs.rules) {
    const bucket = byTarget.get(r.target) ?? {};
    if (r.trigger === "rise") bucket.rise = r;
    else bucket.fall = r;
    byTarget.set(r.target, bucket);
  }
  for (const [sym, b] of byTarget) {
    if (!b.rise || !b.fall) continue;
    const riseGroups = new Set(nodeGroups(b.rise.node));
    const fallGroups = new Set(nodeGroups(b.fall.node));
    const riseTargets = new Set(nodeTargets(b.rise.node));
    const fallTargets = new Set(nodeTargets(b.fall.node));
    const sharedGroup = [...riseGroups].some((g) => fallGroups.has(g));
    const sharedTarget = [...riseTargets].some((t) => fallTargets.has(t));
    if (sharedGroup) conflictHeuristic.push(`${sym}: rise·fall 조건 그룹 겹침`);
    if (sharedTarget) conflictHeuristic.push(`${sym}: rise·fall 참조 종목 겹침`);
  }

  // 미사용 방지
  void conditionGroup;

  return {
    totalRules: rs.rules.length,
    byGroup,
    selfReference,
    conflictHeuristic,
  };
}
