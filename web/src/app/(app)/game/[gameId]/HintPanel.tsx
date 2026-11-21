"use client";

/**
 * 힌트 공개 패널.
 *   - 서버가 onJoin 시 보낸 rule_templates(16개)를 자연어로 렌더
 *   - revealedHintIds 집합에 따라 각 hint 토큰을 value or "???"로 표시
 *   - 대상 종목·trigger·변동률·AND/OR 구조는 처음부터 공개 (literal)
 */

export type HintToken =
  | { kind: "literal"; text: string }
  | { kind: "hint"; id: string; value: string; info?: string };

export type RuleTemplate = {
  ruleIndex: number;
  target: string;
  trigger: "rise" | "fall";
  deltaPct: number;
  tokens: HintToken[];
};

const SYMBOLS = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;

export function HintPanel({
  templates,
  revealedIds,
}: {
  templates: RuleTemplate[];
  revealedIds: Set<string>;
}) {
  if (templates.length === 0) {
    return (
      <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-4 text-xs text-zinc-500">
        규칙 로딩 중…
      </div>
    );
  }

  // 종목별로 묶기 (A rise/fall, B rise/fall, ...)
  const bySymbol = new Map<string, { rise?: RuleTemplate; fall?: RuleTemplate }>();
  for (const t of templates) {
    const slot = bySymbol.get(t.target) ?? {};
    if (t.trigger === "rise") slot.rise = t;
    else slot.fall = t;
    bySymbol.set(t.target, slot);
  }

  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-4">
      <h2 className="mb-3 flex items-center justify-between text-xs uppercase tracking-widest text-zinc-400">
        <span>규칙 힌트</span>
        <span className="text-zinc-500 normal-case tracking-normal">
          {revealedIds.size} / {templates.reduce((a, t) => a + t.tokens.filter((x) => x.kind === "hint").length, 0)}
        </span>
      </h2>
      <ul className="space-y-2.5 text-xs">
        {SYMBOLS.map((sym) => {
          const slot = bySymbol.get(sym);
          if (!slot) return null;
          return (
            <li key={sym} className="rounded-md bg-white/5 p-2">
              <div className="mb-1 text-[10px] font-semibold text-zinc-300">[{sym}]</div>
              {slot.rise && <RuleLine t={slot.rise} revealedIds={revealedIds} />}
              {slot.fall && <RuleLine t={slot.fall} revealedIds={revealedIds} />}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function RuleLine({
  t,
  revealedIds,
}: {
  t: RuleTemplate;
  revealedIds: Set<string>;
}) {
  const sign = t.deltaPct > 0 ? "+" : "";
  const color = t.trigger === "rise" ? "text-red-300" : "text-blue-300";
  const label = t.trigger === "rise" ? "상승" : "하락";
  return (
    <div className="font-mono text-[11px] leading-5">
      <span className={color}>{label}:</span>{" "}
      {t.tokens.map((tok, i) => renderToken(tok, i, revealedIds))}{" "}
      <span className={color}>
        → {sign}
        {t.deltaPct}%
      </span>
    </div>
  );
}

function renderToken(
  tok: HintToken,
  idx: number,
  revealedIds: Set<string>,
): React.ReactNode {
  if (tok.kind === "literal") {
    return (
      <span key={idx} className="text-zinc-500">
        {tok.text}
      </span>
    );
  }
  const revealed = revealedIds.has(tok.id);
  if (revealed) {
    const cls =
      tok.info === "symbol"
        ? "rounded bg-cyan-500/20 px-1 text-cyan-200"
        : tok.info === "num"
          ? "rounded bg-amber-500/20 px-1 text-amber-200"
          : "rounded bg-purple-500/20 px-1 text-purple-200";
    return (
      <span key={idx} className={cls}>
        {tok.value}
      </span>
    );
  }
  return (
    <span key={idx} className="rounded bg-zinc-700/50 px-1 text-zinc-500">
      ???
    </span>
  );
}
