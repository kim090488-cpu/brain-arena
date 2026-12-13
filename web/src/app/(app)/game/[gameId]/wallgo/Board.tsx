"use client";

import { useMemo, useState } from "react";
import {
  canPlaceWall,
  cellKey,
  MOVE_SPEC,
  Orient,
  PieceKind,
  PLAYER_COLORS,
  Point,
  reachableCells,
  wallKey,
} from "./logic";

export type PieceView = {
  id: string;
  kind: PieceKind;
  playerIndex: number;
  r: number;
  c: number;
};

export type WallView = {
  orient: Orient;
  r: number;
  c: number;
  byIndex: number;
};

export type BoardMode =
  | { kind: "idle" }
  | { kind: "setup"; myPlayerIndex: number }
  | { kind: "move"; myPlayerIndex: number }
  | { kind: "wall"; myPlayerIndex: number }
  | { kind: "ended"; regions: RegionView[] };

export type RegionView = {
  cells: Array<[number, number]>;
  owners: number[];
  score: number;
};

type Props = {
  size: number;
  pieces: PieceView[];
  walls: WallView[];
  mode: BoardMode;
  selectedPieceId: string | null;
  onPickPiece: (id: string | null) => void;
  onCellClick: (r: number, c: number) => void;
  onWallClick: (orient: Orient, r: number, c: number) => void;
  lastFrom?: Point | null;
  lastTo?: Point | null;
};

const CELL = 60;
const EDGE = 10;
const PAD = 12;

export function Board({
  size,
  pieces,
  walls,
  mode,
  selectedPieceId,
  onPickPiece,
  onCellClick,
  onWallClick,
  lastFrom,
  lastTo,
}: Props) {
  const total = PAD * 2 + size * CELL + (size - 1) * EDGE;

  const wallsSet = useMemo(() => {
    const s = new Set<string>();
    for (const w of walls) s.add(wallKey(w.orient, w.r, w.c));
    return s;
  }, [walls]);

  const occupiedExcept = (excludeId: string | null) => {
    const s = new Set<string>();
    for (const p of pieces) {
      if (excludeId && p.id === excludeId) continue;
      s.add(cellKey(p.r, p.c));
    }
    return s;
  };

  const selected = selectedPieceId ? pieces.find((p) => p.id === selectedPieceId) ?? null : null;

  const reachable: Set<string> = useMemo(() => {
    if (!selected || mode.kind !== "move") return new Set();
    const occ = occupiedExcept(selected.id);
    const spec = MOVE_SPEC[selected.kind] ?? MOVE_SPEC.circle;
    const cells = reachableCells(size, wallsSet, occ, { r: selected.r, c: selected.c }, spec);
    return new Set(cells.map((p) => cellKey(p.r, p.c)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, mode, walls, pieces, size, wallsSet]);

  const regionByCell = useMemo(() => {
    if (mode.kind !== "ended") return new Map<string, number>();
    const m = new Map<string, number>();
    for (const rg of mode.regions) {
      if (rg.owners.length !== 1) continue;
      for (const [r, c] of rg.cells) m.set(cellKey(r, c), rg.owners[0]);
    }
    return m;
  }, [mode]);

  const [hoverWall, setHoverWall] = useState<string | null>(null);

  const cellX = (c: number) => PAD + c * (CELL + EDGE);
  const cellY = (r: number) => PAD + r * (CELL + EDGE);

  const handleCellClick = (r: number, c: number) => {
    const pieceHere = pieces.find((p) => p.r === r && p.c === c);
    if (mode.kind === "move" && pieceHere && pieceHere.playerIndex === mode.myPlayerIndex) {
      onPickPiece(selectedPieceId === pieceHere.id ? null : pieceHere.id);
      return;
    }
    onCellClick(r, c);
  };

  // 사용되는 플레이어 인덱스만 모아서 radial gradient 정의
  const activePlayerIndexes = Array.from(
    new Set(pieces.map((p) => p.playerIndex).concat(walls.map((w) => w.byIndex))),
  );

  return (
    <div className="flex w-full justify-center">
      <style>{wallGoKeyframes}</style>
      <svg
        viewBox={`0 0 ${total} ${total}`}
        className="h-auto w-full max-w-[min(90vw,560px)] select-none"
        role="img"
        aria-label="벽바둑 보드"
      >
        <defs>
          {/* 보드 배경 radial — 중앙에서 미묘한 빛 */}
          <radialGradient id="wg-board-bg" cx="50%" cy="40%" r="70%">
            <stop offset="0%" stopColor="#1a1a24" />
            <stop offset="60%" stopColor="#0d0d13" />
            <stop offset="100%" stopColor="#06060a" />
          </radialGradient>

          {/* 셀 기본 */}
          <linearGradient id="wg-cell" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#262632" />
            <stop offset="100%" stopColor="#191922" />
          </linearGradient>

          {/* 셀 reachable 하이라이트 */}
          <linearGradient id="wg-cell-reach" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#1a4b56" />
            <stop offset="100%" stopColor="#0f2f38" />
          </linearGradient>

          {/* 돌 radial gradient (플레이어별) */}
          {activePlayerIndexes.map((idx) => {
            const color = PLAYER_COLORS[idx]?.piece ?? "#9ca3af";
            return (
              <radialGradient
                key={`wg-piece-${idx}`}
                id={`wg-piece-${idx}`}
                cx="35%"
                cy="30%"
                r="75%"
              >
                <stop offset="0%" stopColor={lighten(color, 0.55)} />
                <stop offset="50%" stopColor={color} />
                <stop offset="100%" stopColor={darken(color, 0.35)} />
              </radialGradient>
            );
          })}

          {/* 벽 linear gradient (플레이어별) */}
          {activePlayerIndexes.map((idx) => {
            const color = PLAYER_COLORS[idx]?.wall ?? PLAYER_COLORS[idx]?.piece ?? "#9ca3af";
            return (
              <linearGradient
                key={`wg-wall-${idx}`}
                id={`wg-wall-${idx}`}
                x1="0%"
                y1="0%"
                x2="0%"
                y2="100%"
              >
                <stop offset="0%" stopColor={lighten(color, 0.4)} />
                <stop offset="50%" stopColor={color} />
                <stop offset="100%" stopColor={darken(color, 0.3)} />
              </linearGradient>
            );
          })}

          {/* 돌 그림자 filter */}
          <filter id="wg-piece-shadow" x="-30%" y="-30%" width="160%" height="160%">
            <feDropShadow dx="0" dy="2" stdDeviation="2" floodColor="#000" floodOpacity="0.55" />
          </filter>

          {/* 선택된 돌 glow */}
          <filter id="wg-piece-glow" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="3" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        <rect x={0} y={0} width={total} height={total} fill="url(#wg-board-bg)" rx={16} />
        {/* 보드 테두리 하이라이트 */}
        <rect
          x={0.5}
          y={0.5}
          width={total - 1}
          height={total - 1}
          fill="none"
          stroke="#ffffff"
          strokeOpacity={0.04}
          rx={16}
        />

        {/* 셀 */}
        {Array.from({ length: size }).map((_, r) =>
          Array.from({ length: size }).map((_, c) => {
            const x = cellX(c);
            const y = cellY(r);
            const key = cellKey(r, c);
            const regionOwner = regionByCell.get(key);
            const regionColor =
              regionOwner !== undefined ? PLAYER_COLORS[regionOwner]?.piece ?? "#9ca3af" : null;
            const reachableHere = reachable.has(key);
            const isLastFrom = lastFrom && lastFrom.r === r && lastFrom.c === c;
            const isLastTo = lastTo && lastTo.r === r && lastTo.c === c;
            const canClick =
              mode.kind === "setup" ||
              (mode.kind === "move" && (reachableHere || hasOwnPieceAt(pieces, r, c, mode.myPlayerIndex)));
            return (
              <g key={`cell-${key}`}>
                <rect
                  x={x}
                  y={y}
                  width={CELL}
                  height={CELL}
                  fill={reachableHere ? "url(#wg-cell-reach)" : "url(#wg-cell)"}
                  stroke={reachableHere ? "#22d3ee" : "#2f2f3c"}
                  strokeWidth={reachableHere ? 1.5 : 1}
                  rx={7}
                  onClick={canClick ? () => handleCellClick(r, c) : undefined}
                  style={{
                    cursor: canClick ? "pointer" : "default",
                    transition: "stroke 180ms ease, fill 180ms ease",
                  }}
                />
                {/* 셀 상단 하이라이트 (얇은 반사광) */}
                <line
                  x1={x + 6}
                  y1={y + 1.5}
                  x2={x + CELL - 6}
                  y2={y + 1.5}
                  stroke="#ffffff"
                  strokeOpacity={0.05}
                  strokeWidth={1}
                  pointerEvents="none"
                />

                {/* 영역 색칠 (게임 종료 시) — fade-in + pulse */}
                {regionColor && (
                  <rect
                    x={x}
                    y={y}
                    width={CELL}
                    height={CELL}
                    fill={regionColor}
                    rx={7}
                    pointerEvents="none"
                    style={{
                      animation: "wg-region-in 600ms ease-out both, wg-region-pulse 3s ease-in-out infinite 600ms",
                    }}
                  />
                )}

                {isLastFrom && !isLastTo && (
                  <rect
                    x={x + 5}
                    y={y + 5}
                    width={CELL - 10}
                    height={CELL - 10}
                    fill="none"
                    stroke="#f59e0b"
                    strokeWidth={1.5}
                    strokeDasharray="3 3"
                    rx={5}
                    pointerEvents="none"
                  />
                )}
                {isLastTo && (
                  <rect
                    x={x + 3}
                    y={y + 3}
                    width={CELL - 6}
                    height={CELL - 6}
                    fill="none"
                    stroke="#fbbf24"
                    strokeWidth={2}
                    rx={5}
                    pointerEvents="none"
                    style={{ animation: "wg-last-pulse 1.4s ease-in-out infinite" }}
                  />
                )}

                {/* reachable 마커 — ripple */}
                {reachableHere && (
                  <g pointerEvents="none">
                    <circle
                      cx={x + CELL / 2}
                      cy={y + CELL / 2}
                      r={9}
                      fill="#22d3ee"
                      opacity={0.3}
                      style={{ animation: "wg-reach-ripple 1.6s ease-out infinite" }}
                    />
                    <circle cx={x + CELL / 2} cy={y + CELL / 2} r={5.5} fill="#67e8f9" />
                    <circle cx={x + CELL / 2} cy={y + CELL / 2} r={2.5} fill="#ecfeff" />
                  </g>
                )}
              </g>
            );
          }),
        )}

        {/* 수평 벽 자리 */}
        {Array.from({ length: size - 1 }).map((_, r) =>
          Array.from({ length: size }).map((_, c) => {
            const key = wallKey("h", r, c);
            const x = cellX(c);
            const y = cellY(r) + CELL;
            const placed = wallsSet.has(key);
            const w = walls.find((v) => v.orient === "h" && v.r === r && v.c === c);
            const fillUrl = placed && w ? `url(#wg-wall-${w.byIndex})` : null;
            const hoverable = mode.kind === "wall" && canPlaceWall(size, wallsSet, "h", r, c);
            const hovered = hoverWall === key;
            return (
              <g key={`hw-${key}`}>
                <rect
                  x={x}
                  y={y + 1}
                  width={CELL}
                  height={EDGE - 2}
                  fill={fillUrl ?? (hoverable && hovered ? "#52525b" : "transparent")}
                  stroke={
                    placed
                      ? "#00000055"
                      : hoverable && hovered
                        ? "#a1a1aa"
                        : "transparent"
                  }
                  strokeWidth={placed ? 0.5 : 1}
                  rx={2.5}
                  onClick={hoverable ? () => onWallClick("h", r, c) : undefined}
                  onMouseEnter={hoverable ? () => setHoverWall(key) : undefined}
                  onMouseLeave={hoverable ? () => setHoverWall(null) : undefined}
                  style={{
                    cursor: hoverable ? "pointer" : "default",
                    transition: "fill 140ms ease, stroke 140ms ease",
                    ...(placed ? { animation: "wg-wall-slide-h 320ms ease-out both" } : {}),
                  }}
                />
                {/* 벽 상단 반사광 */}
                {placed && (
                  <line
                    x1={x + 2}
                    y1={y + 2}
                    x2={x + CELL - 2}
                    y2={y + 2}
                    stroke="#ffffff"
                    strokeOpacity={0.35}
                    strokeWidth={1}
                    pointerEvents="none"
                  />
                )}
              </g>
            );
          }),
        )}

        {/* 수직 벽 자리 */}
        {Array.from({ length: size }).map((_, r) =>
          Array.from({ length: size - 1 }).map((_, c) => {
            const key = wallKey("v", r, c);
            const x = cellX(c) + CELL;
            const y = cellY(r);
            const placed = wallsSet.has(key);
            const w = walls.find((v) => v.orient === "v" && v.r === r && v.c === c);
            const fillUrl = placed && w ? `url(#wg-wall-${w.byIndex})` : null;
            const hoverable = mode.kind === "wall" && canPlaceWall(size, wallsSet, "v", r, c);
            const hovered = hoverWall === key;
            return (
              <g key={`vw-${key}`}>
                <rect
                  x={x + 1}
                  y={y}
                  width={EDGE - 2}
                  height={CELL}
                  fill={fillUrl ?? (hoverable && hovered ? "#52525b" : "transparent")}
                  stroke={
                    placed
                      ? "#00000055"
                      : hoverable && hovered
                        ? "#a1a1aa"
                        : "transparent"
                  }
                  strokeWidth={placed ? 0.5 : 1}
                  rx={2.5}
                  onClick={hoverable ? () => onWallClick("v", r, c) : undefined}
                  onMouseEnter={hoverable ? () => setHoverWall(key) : undefined}
                  onMouseLeave={hoverable ? () => setHoverWall(null) : undefined}
                  style={{
                    cursor: hoverable ? "pointer" : "default",
                    transition: "fill 140ms ease, stroke 140ms ease",
                    ...(placed ? { animation: "wg-wall-slide-v 320ms ease-out both" } : {}),
                  }}
                />
                {placed && (
                  <line
                    x1={x + 2}
                    y1={y + 2}
                    x2={x + 2}
                    y2={y + CELL - 2}
                    stroke="#ffffff"
                    strokeOpacity={0.35}
                    strokeWidth={1}
                    pointerEvents="none"
                  />
                )}
              </g>
            );
          }),
        )}

        {/* 말 */}
        {pieces.map((p) => {
          if (p.r < 0 || p.c < 0) return null;
          const cx = cellX(p.c) + CELL / 2;
          const cy = cellY(p.r) + CELL / 2;
          const selectedThis = selectedPieceId === p.id;
          const clickable = mode.kind === "move" && p.playerIndex === mode.myPlayerIndex;
          const handleClick = clickable
            ? () => onPickPiece(selectedPieceId === p.id ? null : p.id)
            : undefined;
          const cursor = clickable ? "pointer" : "default";
          const PIECE_SIZE = CELL - 20;
          const fillUrl = `url(#wg-piece-${p.playerIndex})`;
          const strokeColor = PLAYER_COLORS[p.playerIndex]?.piece ?? "#9ca3af";
          return (
            <g
              key={`piece-${p.id}`}
              style={{
                transform: `translate(${cx}px, ${cy}px)`,
                transition: "transform 320ms cubic-bezier(.4, 1.3, .5, 1)",
              }}
            >
              {/* 선택 glow */}
              {selectedThis && (
                <circle
                  r={CELL / 2 - 2}
                  fill={strokeColor}
                  opacity={0.25}
                  filter="url(#wg-piece-glow)"
                  style={{ animation: "wg-select-pulse 1.4s ease-in-out infinite" }}
                />
              )}
              {/* 선택 outline */}
              {selectedThis && (
                <circle
                  r={CELL / 2 - 4}
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth={2.5}
                />
              )}
              {p.kind === "square" ? (
                <g filter="url(#wg-piece-shadow)">
                  <rect
                    x={-PIECE_SIZE / 2}
                    y={-PIECE_SIZE / 2}
                    width={PIECE_SIZE}
                    height={PIECE_SIZE}
                    rx={7}
                    fill={fillUrl}
                    stroke={darken(strokeColor, 0.4)}
                    strokeWidth={1.5}
                    style={{ cursor }}
                    onClick={handleClick}
                  />
                  {/* 상단 반사광 (사각형) */}
                  <rect
                    x={-PIECE_SIZE / 2 + 3}
                    y={-PIECE_SIZE / 2 + 3}
                    width={PIECE_SIZE - 6}
                    height={PIECE_SIZE / 3}
                    rx={4}
                    fill="#ffffff"
                    opacity={0.18}
                    pointerEvents="none"
                  />
                </g>
              ) : (
                <g filter="url(#wg-piece-shadow)">
                  <circle
                    r={PIECE_SIZE / 2}
                    fill={fillUrl}
                    stroke={darken(strokeColor, 0.4)}
                    strokeWidth={1.5}
                    style={{ cursor }}
                    onClick={handleClick}
                  />
                  {/* 상단 반사광 (원) */}
                  <ellipse
                    cx={-PIECE_SIZE * 0.1}
                    cy={-PIECE_SIZE * 0.22}
                    rx={PIECE_SIZE * 0.3}
                    ry={PIECE_SIZE * 0.17}
                    fill="#ffffff"
                    opacity={0.35}
                    pointerEvents="none"
                  />
                </g>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function hasOwnPieceAt(
  pieces: PieceView[],
  r: number,
  c: number,
  myIndex: number,
): boolean {
  return pieces.some((p) => p.r === r && p.c === c && p.playerIndex === myIndex);
}

// ---------- 색 변환 유틸 ----------

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const n = h.length === 3
    ? h.split("").map((c) => c + c).join("")
    : h;
  const num = parseInt(n, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${[r, g, b].map((v) => clamp(v).toString(16).padStart(2, "0")).join("")}`;
}

/** 밝게: 0.0 ~ 1.0 */
function lighten(hex: string, amount: number): string {
  const [r, g, b] = hexToRgb(hex);
  return rgbToHex(r + (255 - r) * amount, g + (255 - g) * amount, b + (255 - b) * amount);
}

/** 어둡게: 0.0 ~ 1.0 */
function darken(hex: string, amount: number): string {
  const [r, g, b] = hexToRgb(hex);
  return rgbToHex(r * (1 - amount), g * (1 - amount), b * (1 - amount));
}

// ---------- 애니메이션 keyframes ----------

const wallGoKeyframes = `
@keyframes wg-reach-ripple {
  0%   { transform-origin: center; r: 6; opacity: 0.55; }
  70%  { r: 16; opacity: 0.05; }
  100% { r: 16; opacity: 0; }
}
@keyframes wg-select-pulse {
  0%, 100% { opacity: 0.2; }
  50%      { opacity: 0.45; }
}
@keyframes wg-last-pulse {
  0%, 100% { opacity: 1; }
  50%      { opacity: 0.4; }
}
@keyframes wg-wall-slide-h {
  from { opacity: 0; transform: scaleX(0.4); transform-origin: center; }
  to   { opacity: 1; transform: scaleX(1); }
}
@keyframes wg-wall-slide-v {
  from { opacity: 0; transform: scaleY(0.4); transform-origin: center; }
  to   { opacity: 1; transform: scaleY(1); }
}
@keyframes wg-region-in {
  from { opacity: 0; }
  to   { opacity: 0.22; }
}
@keyframes wg-region-pulse {
  0%, 100% { opacity: 0.22; }
  50%      { opacity: 0.32; }
}
`;
