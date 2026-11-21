/**
 * 규칙 엔진 수동 검증 스크립트. Phase 4-D까지.
 *
 *   npm run preview-rules
 *
 * 1) generateBalancedRuleSet()로 밸런스 통과 세트 확보 (최대 10회 시도)
 * 2) 생성기 요약 통계 + 밸런스 리포트
 * 3) 16개 규칙 자연어 출력
 * 4) 미발동 규칙 강조
 */

import { generateBalancedRuleSet, formatBalanceReport } from "../src/baffle/rules/balance";
import { formatRuleSet, ruleSetSummary } from "../src/baffle/rules/generator";

function main() {
  console.log("=".repeat(60));
  console.log("배플 규칙 생성기 미리보기 (Phase 4-D)");
  console.log("=".repeat(60));

  const t0 = Date.now();
  const report = generateBalancedRuleSet();
  const elapsed = Date.now() - t0;

  const summary = ruleSetSummary(report.ruleSet);

  console.log("\n[생성기 요약]");
  console.log(`  소요 시간: ${elapsed}ms`);
  console.log(`  총 규칙 수: ${summary.totalRules}`);
  console.log(`  그룹 분포: ${JSON.stringify(summary.byGroup)}`);
  console.log(
    `  자기 참조 위반: ${summary.selfReference.length ? summary.selfReference.join("; ") : "없음"}`,
  );
  console.log(
    `  비충돌 휴리스틱 위반: ${summary.conflictHeuristic.length ? summary.conflictHeuristic.join("; ") : "없음"}`,
  );

  console.log("\n[밸런스 검증]");
  console.log(formatBalanceReport(report));

  if (report.stats.neverFiredRules.length > 0) {
    console.log("\n[미발동 규칙]");
    for (const r of report.stats.neverFiredRules) {
      console.log(`  ${r.target} ${r.trigger}: (아래 규칙 세트에서 확인)`);
    }
  }

  console.log("\n[규칙 세트]");
  console.log(formatRuleSet(report.ruleSet));

  console.log("\n완료.");
}

main();
