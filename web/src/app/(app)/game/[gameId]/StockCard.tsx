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

export type RoundTradeStats = {
  round: number;
  volume: { buy: number; sell: number; total: number };
  totalHeld: number;
};

type Props = {
  symbol: SymbolView;
  history: number[];                  // [초기가, 라운드1 종료가, ...]
  rise: RuleTemplate | undefined;
  fall: RuleTemplate | undefined;
  revealedIds: Set<string>;
  latestStats?: RoundTradeStats;
};

export function StockCard({ symbol, history, rise, fall, revealedIds, latestStats }: Props) {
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

      {/* 라운드 거래 데이터 */}
      {latestStats && (
        <div className="grid grid-cols-2 gap-2 border-t border-white/5 pt-1.5 font-mono text-[10px] text-zinc-400">
          <div>
            <span className="text-zinc-500">거래 </span>
            <span className="text-zinc-100">{latestStats.volume.total}</span>
            <span className="text-zinc-600">
              {" ("}
              <span className="text-red-400">매수 {latestStats.volume.buy}</span>
              <span className="text-zinc-600"> / </span>
              <span className="text-blue-400">매도 {latestStats.volume.sell}</span>
              {")"}
            </span>
          </div>
          <div className="text-right">
            <span className="text-zinc-500">총 보유 </span>
            <span className="text-zinc-100">{latestStats.totalHeld}</span>
          </div>
        </div>
      )}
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
  const H = 100;
  const PAD_L = 24;   // Y축 레이블
  const PAD_R = 6;
  const PAD_T = 8;
  const PAD_B = 14;   // X축 레이블

  if (history.length < 2) {
    return (
      <div className="flex h-[100px] items-center justify-center text-[10px] text-zinc-600">
        라운드 1 시작 전
      </div>
    );
  }

  const min = Math.min(...history);
  const max = Math.max(...history);
  const range = max - min || 1;
  const stepX = (W - PAD_L - PAD_R) / Math.max(1, history.length - 1);
  const yScale = (v: number) =>
    H - PAD_B - ((v - min) / range) * (H - PAD_T - PAD_B);

  const points = history
    .map((v, i) => `${PAD_L + i * stepX},${yScale(v).toFixed(2)}`)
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

  const lastX = PAD_L + (history.length - 1) * stepX;
  const lastY = yScale(last);
  const baseY = yScale(first);
  const lastRound = history.length - 1;   // R0가 초기값, R1~Rn이 라운드 종료가
  const midRound = Math.max(1, Math.round(lastRound / 2));
  const midX = PAD_L + midRound * stepX;

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      className="h-[100px] w-full"
    >
      {/* Y축 (가격) */}
      <line x1={PAD_L} x2={PAD_L} y1={PAD_T} y2={H - PAD_B} stroke="#3f3f46" strokeWidth={0.5} />
      <text x={PAD_L - 3} y={PAD_T + 6} textAnchor="end" fontSize={8} fill="#a1a1aa">
        {max}
      </text>
      <text x={PAD_L - 3} y={H - PAD_B - 2} textAnchor="end" fontSize={8} fill="#a1a1aa">
        {min}
      </text>
      {/* Y축 단위 */}
      <text x={PAD_L - 3} y={(PAD_T + H - PAD_B) / 2 + 3} textAnchor="end" fontSize={7} fill="#52525b">
        원
      </text>

      {/* X축 (라운드) */}
      <line x1={PAD_L} x2={W - PAD_R} y1={H - PAD_B} y2={H - PAD_B} stroke="#3f3f46" strokeWidth={0.5} />
      <text x={PAD_L} y={H - 2} textAnchor="start" fontSize={8} fill="#a1a1aa">
        R0
      </text>
      {lastRound >= 4 && (
        <text x={midX} y={H - 2} textAnchor="middle" fontSize={8} fill="#71717a">
          R{midRound}
        </text>
      )}
      <text x={W - PAD_R} y={H - 2} textAnchor="end" fontSize={8} fill="#a1a1aa">
        R{lastRound}
      </text>

      {/* 기준선 (R0 가격) */}
      <line
        x1={PAD_L}
        x2={W - PAD_R}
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
  );
}
