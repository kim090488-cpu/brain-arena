import { describe, expect, it } from "vitest";
import { DIFFICULTY_SPECS, generatePuzzle } from "../puzzle";
import { evaluateFormula } from "../evaluate";

describe("generatePuzzle — 결정적 + 유효", () => {
  it("easy: 유효 문제 생성 (여러 seed)", () => {
    for (let seed = 1; seed <= 20; seed++) {
      const p = generatePuzzle({ seed, spec: DIFFICULTY_SPECS.easy });
      expect(p).not.toBeNull();
      if (!p) continue;
      // block 수가 spec 과 일치
      expect(p.blocks.length).toBe(DIFFICULTY_SPECS.easy.blockCount);
      // 초기 배치의 블록 총수가 spec 과 일치
      const flat = p.initialPlacement.flat();
      expect(flat.length).toBe(p.blocks.length);
      // target 범위 체크
      expect(Math.abs(p.target)).toBeLessThanOrEqual(1000);
      // solutionOrder 가 digit 으로 시작
      const first = p.blocks.find((b) => b.id === p.solutionOrder[0]);
      expect(first?.kind).toBe("digit");
      // solutionOrder 로 평가 → target 과 일치
      const byId = new Map(p.blocks.map((b) => [b.id, b]));
      const list = p.solutionOrder.map((id) => byId.get(id)!);
      const r = evaluateFormula(list);
      expect(r.ok).toBe(true);
      if (r.ok) expect(Number(r.value)).toBe(p.target);
    }
  });

  it("같은 seed 는 같은 결과 (결정적)", () => {
    const a = generatePuzzle({ seed: 42, spec: DIFFICULTY_SPECS.normal });
    const b = generatePuzzle({ seed: 42, spec: DIFFICULTY_SPECS.normal });
    expect(a).toEqual(b);
  });

  it("타워 개수 == spec 의 towersCount", () => {
    const p = generatePuzzle({ seed: 7, spec: DIFFICULTY_SPECS.hard });
    expect(p).not.toBeNull();
    if (p) expect(p.initialPlacement.length).toBe(DIFFICULTY_SPECS.hard.towersCount);
  });

  it("각 타워 높이 <= towerHeightMax", () => {
    const spec = DIFFICULTY_SPECS.expert;
    for (let seed = 1; seed <= 10; seed++) {
      const p = generatePuzzle({ seed, spec });
      if (!p) continue;
      for (const tw of p.initialPlacement) {
        expect(tw.length).toBeLessThanOrEqual(spec.towerHeightMax);
      }
    }
  });

  it("초기 배치가 즉시 정답이 아님(trivial 리젝 동작)", () => {
    for (let seed = 1; seed <= 20; seed++) {
      const p = generatePuzzle({ seed, spec: DIFFICULTY_SPECS.easy });
      if (!p) continue;
      const byId = new Map(p.blocks.map((b) => [b.id, b]));
      for (const tw of p.initialPlacement) {
        const list = tw.map((id) => byId.get(id)!);
        const r = evaluateFormula(list);
        if (r.ok) {
          expect(Number(r.value)).not.toBe(p.target);
        }
      }
    }
  });
});
