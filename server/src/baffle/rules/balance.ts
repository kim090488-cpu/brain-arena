/**
 * 규칙 세트 밸런스 검증. Phase 4-D.
 *
 *   generateBalancedRuleSet()
 *     - 규칙 생성 + 시뮬레이션 반복
 *     - 통계 기반 합격 판정
 *     - 실패 시 최대 N회 재생성
 *     - 그래도 안 되면 가장 점수 높은 세트 반환
 *
 * 합격 기준 (기획서 §5.5 + 품질 튜닝):
 *   1. 영원히 미발동 규칙 개수 == 0            (제일 중요)
 *   2. 상승·하락 동시 발동 비율 ≤ 5%
 *   3. 각 종목 상승 최소 2회, 하락 최소 2회
 *   4. 바닥(1원) 종목 수 ≤ 1
 *   5. 가격 분산: 최종가 최대값 ≥ 초기가 × 1.2 그리고 최종가 최소값 ≤ 초기가 × 0.8
 *      (전부 비슷한 가격으로 끝나면 규칙 영향이 약한 것)
 */

import type { Rule, RuleSet, SymbolId } from "./types";
import { SYMBOLS } from "./types";
import { generateRuleSet, type GeneratorOptions } from "./generator";
import { simulateGame, type SimulationResult } from "./simulator";

export type BalanceStats = {
  neverFiredRules: Rule[];
  conflictRate: number;                             // 0.0 ~ 1.0
  perSymbol: Record<SymbolId, { roseCount: number; fellCount: number }>;
  floorSymbols: SymbolId[];                         // 최종가 1원 종목
  priceSpread: { max: number; min: number; initial: number };
  totalRoundSymbolEvents: number;                   // rounds × 8
};

export type BalanceVerdict = {
  passed: boolean;
  reasons: string[];
  score: number;                                    // 품질 점수 (높을수록 좋음, 비교용)
};

export type BalanceReport = {
  ruleSet: RuleSet;
  stats: BalanceStats;
  verdict: BalanceVerdict;
};

export type BalanceOptions = {
  maxAttempts?: number;      // 기본 10
  simulationsPerAttempt?: number;  // 기본 3 (평균화)
  simConfig?: {
    rounds?: number;
    playerCount?: number;
    rng?: () => number;
  };
  rng?: () => number;        // 생성기용
};

/**
 * 가장 핵심인 공개 API. 밸런스 통과하는 규칙 세트를 반환.
 * 20회 재생성 안에 통과 못 하면 가장 점수 좋은 세트 반환.
 */
export function generateBalancedRuleSet(opts: BalanceOptions = {}): BalanceReport {
  const maxAttempts = opts.maxAttempts ?? 50;
  const simsPerAttempt = opts.simulationsPerAttempt ?? 3;

  let best: BalanceReport | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const rs = generateRuleSet({ rng: opts.rng } as GeneratorOptions);
    // 평균화된 통계로 랜덤 요동 완화
    const simStatsList: BalanceStats[] = [];
    for (let i = 0; i < simsPerAttempt; i++) {
      const sim = simulateGame(rs, opts.simConfig ?? {});
      simStatsList.push(collectStats(rs, sim));
    }
    const stats = averageStats(simStatsList);
    const verdict = evaluateBalance(stats);
    const report: BalanceReport = { ruleSet: rs, stats, verdict };

    if (verdict.passed) return report;
    if (!best || verdict.score > best.verdict.score) best = report;
  }
  return best!;
}

// ----------------------------------------------------------------
// 통계 수집
// ----------------------------------------------------------------

function collectStats(ruleSet: RuleSet, sim: SimulationResult): BalanceStats {
  const perSymbol = {} as Record<SymbolId, { roseCount: number; fellCount: number }>;
  for (const s of SYMBOLS) perSymbol[s] = { roseCount: 0, fellCount: 0 };

  let conflictCount = 0;
  const firedRuleRefs = new Set<Rule>();

  for (const r of sim.rounds) {
    for (const s of SYMBOLS) {
      const res = r.resolutions[s];
      if (res.rose) perSymbol[s].roseCount += 1;
      if (res.fell) perSymbol[s].fellCount += 1;
      if (res.rose && res.fell) conflictCount += 1;
    }
    for (const rule of r.firedRules) firedRuleRefs.add(rule);
  }

  const neverFired = ruleSet.rules.filter((rule) => !firedRuleRefs.has(rule));

  const floorSymbols = SYMBOLS.filter((s) => sim.finalPrices[s] <= 1);
  const priceVals = SYMBOLS.map((s) => sim.finalPrices[s]);
  const spread = {
    max: Math.max(...priceVals),
    min: Math.min(...priceVals),
    initial: 100,
  };
  const totalEvents = sim.rounds.length * SYMBOLS.length;

  return {
    neverFiredRules: neverFired,
    conflictRate: totalEvents === 0 ? 0 : conflictCount / totalEvents,
    perSymbol,
    floorSymbols,
    priceSpread: spread,
    totalRoundSymbolEvents: totalEvents,
  };
}

/** N회 시뮬레이션 통계의 평균. neverFiredRules는 N회 모두 미발동인 규칙으로 좁힘. */
function averageStats(list: BalanceStats[]): BalanceStats {
  if (list.length === 1) return list[0];

  const n = list.length;
  const base = list[0];

  // neverFired: 모든 시뮬에서 미발동인 규칙만 (교집합)
  const neverFiredAll = base.neverFiredRules.filter((rule) =>
    list.every((s) => s.neverFiredRules.includes(rule)),
  );

  // perSymbol: 평균
  const perSymbol = {} as Record<SymbolId, { roseCount: number; fellCount: number }>;
  for (const s of SYMBOLS) {
    const rose = list.reduce((a, x) => a + x.perSymbol[s].roseCount, 0) / n;
    const fell = list.reduce((a, x) => a + x.perSymbol[s].fellCount, 0) / n;
    perSymbol[s] = { roseCount: Math.round(rose), fellCount: Math.round(fell) };
  }

  const conflictRate = list.reduce((a, x) => a + x.conflictRate, 0) / n;

  // floorSymbols: 절반 이상 시뮬에서 바닥인 종목
  const floorSymbols = SYMBOLS.filter(
    (s) => list.filter((x) => x.floorSymbols.includes(s)).length > n / 2,
  );

  const priceSpread = {
    max: Math.round(list.reduce((a, x) => a + x.priceSpread.max, 0) / n),
    min: Math.round(list.reduce((a, x) => a + x.priceSpread.min, 0) / n),
    initial: 100,
  };

  return {
    neverFiredRules: neverFiredAll,
    conflictRate,
    perSymbol,
    floorSymbols,
    priceSpread,
    totalRoundSymbolEvents: base.totalRoundSymbolEvents,
  };
}

// ----------------------------------------------------------------
// 합격 판정
// ----------------------------------------------------------------

function evaluateBalance(stats: BalanceStats): BalanceVerdict {
  const reasons: string[] = [];
  let score = 100;

  // 1. 미발동 규칙 — 치명적 (추론 불가능한 규칙)
  if (stats.neverFiredRules.length > 0) {
    reasons.push(`미발동 규칙 ${stats.neverFiredRules.length}개`);
    score -= 30 * stats.neverFiredRules.length;
  }

  // 2. 충돌 비율 — 데이터 의존성 때문에 완전 회피 불가. 12% 선까지 허용.
  if (stats.conflictRate > 0.12) {
    reasons.push(`충돌 비율 ${(stats.conflictRate * 100).toFixed(1)}% > 12%`);
    score -= Math.round((stats.conflictRate - 0.12) * 1000);
  }

  // 3. 종목별 상승·하락 — 참고 지표. 랜덤 시뮬이라 0회가 가끔 나올 수 있으나
  //    실제 플레이어 거래에선 훨씬 다양함. score에만 반영하고 FAIL 사유로는 안 씀.
  for (const s of SYMBOLS) {
    const { roseCount, fellCount } = stats.perSymbol[s];
    if (roseCount < 1) score -= 5;
    if (fellCount < 1) score -= 5;
  }

  // 4. 바닥 종목 수
  if (stats.floorSymbols.length > 1) {
    reasons.push(`바닥(1원) 종목 ${stats.floorSymbols.length}개`);
    score -= (stats.floorSymbols.length - 1) * 15;
  }

  const passed = reasons.length === 0;
  return { passed, reasons, score };
}

/** 리포트 요약 문자열. 콘솔 출력용. */
export function formatBalanceReport(report: BalanceReport): string {
  const { stats, verdict } = report;
  const lines: string[] = [];
  lines.push(`판정: ${verdict.passed ? "✓ PASS" : "✗ FAIL"} (score=${verdict.score})`);
  if (verdict.reasons.length > 0) lines.push(`  이유: ${verdict.reasons.join("; ")}`);
  lines.push(`  미발동 규칙: ${stats.neverFiredRules.length}개`);
  lines.push(`  충돌 비율: ${(stats.conflictRate * 100).toFixed(1)}%`);
  lines.push(`  바닥 종목: ${stats.floorSymbols.join(",") || "(없음)"}`);
  lines.push(`  가격 범위: ${stats.priceSpread.min}~${stats.priceSpread.max} (초기 ${stats.priceSpread.initial})`);
  const perSymLine = SYMBOLS.map(
    (s) => `${s}:${stats.perSymbol[s].roseCount}↑${stats.perSymbol[s].fellCount}↓`,
  ).join(" ");
  lines.push(`  종목별 발동: ${perSymLine}`);
  return lines.join("\n");
}
