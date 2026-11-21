/**
 * 규칙 엔진 수동 검증 스크립트.
 *
 *   npm run preview-rules
 *
 * 1) 랜덤 규칙 세트 하나 생성
 * 2) 생성기 요약 통계 (그룹 분포, 자기 참조 / 비충돌 휴리스틱 위반)
 * 3) 자연어 포맷으로 16개 규칙 출력
 * 4) 더미 RoundContext 2개(초반/중반)로 평가해서 발동 여부·가격 변동 확인
 */

import { generateRuleSet, formatRuleSet, ruleSetSummary } from "../src/baffle/rules/generator";
import { applyDeltas, evaluateRound } from "../src/baffle/rules/evaluator";
import type { RoundContext } from "../src/baffle/rules/context";
import { SYMBOLS, type SymbolId } from "../src/baffle/rules/types";

function zeroPerSymbol<T>(v: T): Record<SymbolId, T> {
  const r = {} as Record<SymbolId, T>;
  for (const s of SYMBOLS) r[s] = typeof v === "object" ? structuredClone(v) : v;
  return r;
}

function emptyPrevDeltas() {
  return zeroPerSymbol({ rose: false, fell: false, deltaPct: 0 });
}
function zeroVolume() {
  return zeroPerSymbol({ buy: 0, sell: 0, total: 0 });
}
function zeroHeld() {
  return zeroPerSymbol(0);
}

function buildRound1Ctx(): RoundContext {
  // 라운드 1 종료 시점. 거래 활발, prev는 전부 0.
  const prices = zeroPerSymbol(100);
  return {
    round: 1,
    startingPrices: prices,
    prevStartingPrices: prices,
    prevDeltas: emptyPrevDeltas(),
    volume: {
      A: { buy: 40, sell: 10, total: 50 },
      B: { buy: 5,  sell: 20, total: 25 },
      C: { buy: 30, sell: 30, total: 60 },
      D: { buy: 0,  sell: 0,  total: 0  },
      E: { buy: 15, sell: 25, total: 40 },
      F: { buy: 8,  sell: 2,  total: 10 },
      G: { buy: 35, sell: 5,  total: 40 },
      H: { buy: 12, sell: 18, total: 30 },
    },
    prevVolume: zeroVolume(),
    totalHeld: {
      A: 30, B: -15, C: 0, D: 0, E: -10, F: 6, G: 30, H: -6,
    } as Record<SymbolId, number>,
    prevTotalHeld: zeroHeld(),
    playerHoldings: [
      { A: 10, B: 0,  C: 0,  D: 0, E: 0, F: 3, G: 15, H: 0  },
      { A: 10, B: 0,  C: 0,  D: 0, E: 0, F: 2, G: 10, H: 0  },
      { A: 10, B: 0,  C: 0,  D: 0, E: 0, F: 1, G: 5,  H: 0  },
    ] as Array<Record<SymbolId, number>>,
  };
}

function buildRound3Ctx(prevPrices: Record<SymbolId, number>): RoundContext {
  // 라운드 3 종료. 라운드 2의 몇몇 종목이 상승했다는 전제.
  return {
    round: 3,
    startingPrices: prevPrices,                    // 라운드 3 시작가 (단순히 이전 결과 사용)
    prevStartingPrices: zeroPerSymbol(100),
    prevDeltas: {
      A: { rose: true,  fell: false, deltaPct: 15 },
      B: { rose: false, fell: true,  deltaPct: -10 },
      C: { rose: true,  fell: false, deltaPct: 20 },
      D: { rose: false, fell: false, deltaPct: 0 },
      E: { rose: false, fell: true,  deltaPct: -5 },
      F: { rose: true,  fell: false, deltaPct: 10 },
      G: { rose: false, fell: false, deltaPct: 0 },
      H: { rose: false, fell: true,  deltaPct: -15 },
    },
    volume: {
      A: { buy: 20, sell: 20, total: 40 },
      B: { buy: 30, sell: 10, total: 40 },
      C: { buy: 15, sell: 5,  total: 20 },
      D: { buy: 25, sell: 15, total: 40 },
      E: { buy: 5,  sell: 15, total: 20 },
      F: { buy: 10, sell: 10, total: 20 },
      G: { buy: 40, sell: 10, total: 50 },
      H: { buy: 5,  sell: 25, total: 30 },
    },
    prevVolume: {
      A: { buy: 10, sell: 10, total: 20 },
      B: { buy: 5,  sell: 5,  total: 10 },
      C: { buy: 5,  sell: 5,  total: 10 },
      D: { buy: 10, sell: 10, total: 20 },
      E: { buy: 10, sell: 10, total: 20 },
      F: { buy: 10, sell: 10, total: 20 },
      G: { buy: 10, sell: 10, total: 20 },
      H: { buy: 10, sell: 10, total: 20 },
    },
    totalHeld: {
      A: 50, B: -20, C: 25, D: 10, E: -5, F: 15, G: 60, H: -30,
    } as Record<SymbolId, number>,
    prevTotalHeld: {
      A: 30, B: -15, C: 10, D: 5, E: -3, F: 10, G: 35, H: -20,
    } as Record<SymbolId, number>,
    playerHoldings: [
      { A: 20, B: 0, C: 10, D: 5, E: 0, F: 5, G: 25, H: 0 },
      { A: 15, B: 0, C: 10, D: 3, E: 0, F: 5, G: 20, H: 0 },
      { A: 15, B: 0, C: 5,  D: 2, E: 0, F: 5, G: 15, H: 0 },
    ] as Array<Record<SymbolId, number>>,
  };
}

function main() {
  console.log("=".repeat(60));
  console.log("배플 규칙 생성기 미리보기");
  console.log("=".repeat(60));

  const rs = generateRuleSet();
  const summary = ruleSetSummary(rs);

  console.log("\n[요약]");
  console.log(`  총 규칙 수: ${summary.totalRules}`);
  console.log(`  그룹 분포: ${JSON.stringify(summary.byGroup)}`);
  console.log(`  자기 참조 위반: ${summary.selfReference.length ? summary.selfReference.join("; ") : "없음"}`);
  console.log(`  비충돌 휴리스틱 위반: ${summary.conflictHeuristic.length ? summary.conflictHeuristic.join("; ") : "없음"}`);

  console.log("\n[규칙 세트]");
  console.log(formatRuleSet(rs));

  console.log("\n[평가 샘플 — 라운드 1 종료 → 라운드 2 가격]");
  const ctx1 = buildRound1Ctx();
  const res1 = evaluateRound(rs, ctx1);
  const nextPrices1 = applyDeltas(ctx1.startingPrices, res1);
  for (const s of SYMBOLS) {
    const r = res1[s];
    const tag = r.rose && r.fell ? "↕충돌" : r.rose ? "▲" : r.fell ? "▼" : "—";
    console.log(
      `  ${s}: ${tag} delta=${r.deltaPct > 0 ? "+" : ""}${r.deltaPct}% | ${ctx1.startingPrices[s]} → ${nextPrices1[s]}`,
    );
  }

  console.log("\n[평가 샘플 — 라운드 3 종료 → 라운드 4 가격]");
  const ctx3 = buildRound3Ctx(nextPrices1);
  const res3 = evaluateRound(rs, ctx3);
  const nextPrices3 = applyDeltas(ctx3.startingPrices, res3);
  for (const s of SYMBOLS) {
    const r = res3[s];
    const tag = r.rose && r.fell ? "↕충돌" : r.rose ? "▲" : r.fell ? "▼" : "—";
    console.log(
      `  ${s}: ${tag} delta=${r.deltaPct > 0 ? "+" : ""}${r.deltaPct}% | ${ctx3.startingPrices[s]} → ${nextPrices3[s]}`,
    );
  }

  console.log("\n완료.");
}

main();
