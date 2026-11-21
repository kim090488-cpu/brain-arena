"use client";

/**
 * 종목별 카드. 상단에 규칙 힌트 2줄 (상승·하락), 중앙에 미니 라인 차트,
 * 하단에 현재가·전라운드·변동률. 라운드마다 priceHistory가 길어지며 차트가 쭉 이어짐.
 */

import type { HintToken, RuleTemplate } from "./HintPanel";

type Symbol = string;

type SymbolView = {
  symbol: Symbol;
  price: number;
  prevPrice: number;
  rose: boolean;
  fell: boolean;
  lastDeltaPct: number;
};

type Props = {
  symbol: SymbolView;
  history: number[];                  // [초기가, 라운드1 종료가, ...]
  rise: RuleTemplate | undefined;
  fall: RuleTemplate | undefined;
  revealedIds: Set<string>;
};

export function StockCard({ symbol, history, rise, fall, revealedIds }: Props) {
  const tone = symbol.rose
    ? "border-red-500/40 bg-red-500/5"
    : symbol.fell
      ? "border-blue-500/40 bg-blue-500/5"
      : "border-white/10 bg-zinc-900/40";

  const sign = symbol.lastDeltaPct > 0 ? "+" : "";
  const deltaColor = symbol.rose
    ? "text-red-400"
    : symbol.fell
      ? "text-blue-400"
      : "text-zinc-500";

  return (
    <div className={`flex flex-col gap-2 rounded-xl border p-3 ${tone}`}>
      {/* 헤더: 종목 + 현재가 */}
      <div className="flex items-baseline justify-between">
        <div className="flex items-center gap-2">
          <span className="text-xl font-bold text-zinc-50">{symbol.symbol}</span>
          <span className="text-[10px] uppercase tracking-widest text-zinc-500">
            {history.length > 1 ? `R${history.length - 1}` : "시작"}
          </span>
        </div>
        <div className="flex items-baseline gap-2">
          <span className="font-mono text-lg text-zinc-100">{symbol.price}</span>
          <span className={`font-mono text-xs ${deltaColor}`}>
            {symbol.rose ? "▲" : symbol.fell ? "▼" : "—"}
            {symbol.lastDeltaPct !== 0 ? ` ${sign}${symbol.lastDeltaPct}%` : ""}
          </span>
        </div>
      </div>

      {/* 힌트 2줄 */}
      <div className="space-y-0.5 rounded-md bg-black/20 px-2 py-1.5 font-mono text-[10.5px] leading-snug">
        <RuleLine t={rise} revealedIds={revealedIds} trigger="rise" />
        <RuleLine t={fall} revealedIds={revealedIds} trigger="fall" />
      </div>

      {/* 미니 차트 */}
      <MiniChart history={history} rose={symbol.rose} fell={symbol.fell} />
    </div>
  );
}

function RuleLine({
  t,
  revealedIds,
  trigger,
}: {
  t: RuleTemplate | undefined;
  revealedIds: Set<string>;
  trigger: "rise" | "fall";
}) {
  const label = trigger === "rise" ? "상승" : "하락";
  const color = trigger === "rise" ? "text-red-300" : "text-blue-300";
  if (!t) {
    return (
      <div className={color}>
        {label}: <span className="text-zinc-600">(규칙 대기)</span>
      </div>
    );
  }
  const sign = t.deltaPct > 0 ? "+" : "";
  return (
    <div>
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
        ? "rounded bg-cyan-500/20 px-0.5 text-cyan-200"
        : tok.info === "num"
          ? "rounded bg-amber-500/20 px-0.5 text-amber-200"
          : "rounded bg-purple-500/20 px-0.5 text-purple-200";
    return (
      <span key={idx} className={cls}>
        {tok.value}
      </span>
    );
  }
  return (
    <span key={idx} className="rounded bg-zinc-700/40 px-0.5 text-zinc-500">
      ???
    </span>
  );
}

// ------------------------------------------------------------
// 미니 라인 차트 (SVG 폴리라인)
// ------------------------------------------------------------

function MiniChart({
  history,
  rose,
  fell,
}: {
  history: number[];
  rose: boolean;
  fell: boolean;
}) {
  const W = 300;
  const H = 80;
  const PAD = 6;

  if (history.length < 2) {
    return (
      <div className="flex h-[80px] items-center justify-center text-[10px] text-zinc-600">
        라운드 1 시작 전
      </div>
    );
  }

  const min = Math.min(...history);
  const max = Math.max(...history);
  const range = max - min || 1;
  const stepX = (W - 2 * PAD) / Math.max(1, history.length - 1);
  const yScale = (v: number) =>
    H - PAD - ((v - min) / range) * (H - 2 * PAD);

  const points = history
    .map((v, i) => `${PAD + i * stepX},${yScale(v).toFixed(2)}`)
    .join(" ");

  const last = history[history.length - 1];
  const first = history[0];
  const trendUp = last >= first;
  const strokeColor = rose
    ? "#ef4444"
    : fell
      ? "#3b82f6"
      : trendUp
        ? "#f87171"
        : "#60a5fa";

  const lastX = PAD + (history.length - 1) * stepX;
  const lastY = yScale(last);

  // 기준선: 초기가(history[0])
  const baseY = yScale(first);

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="h-[80px] w-full"
      >
        {/* 기준선 (라운드 0 가격) */}
        <line
          x1={PAD}
          x2={W - PAD}
          y1={baseY}
          y2={baseY}
          stroke="#52525b"
          strokeWidth={0.5}
          strokeDasharray="2 2"
        />
        {/* 가격 곡선 */}
        <polyline
          points={points}
          fill="none"
          stroke={strokeColor}
          strokeWidth={1.75}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        {/* 현재 점 */}
        <circle cx={lastX} cy={lastY} r={2.5} fill={strokeColor} />
      </svg>
      {/* 좌하단: 최저 / 우상단: 최고 */}
      <div className="pointer-events-none absolute inset-0 flex items-start justify-between px-1 text-[9px] text-zinc-600">
        <span>min {min}</span>
        <span>max {max}</span>
      </div>
    </div>
  );
}
