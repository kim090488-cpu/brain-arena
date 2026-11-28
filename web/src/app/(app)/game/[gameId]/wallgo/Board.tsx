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
const PAD = 8;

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

  const regionColors = useMemo(() => {
    if (mode.kind !== "ended") return new Map<string, string>();
    const m = new Map<string, string>();
    for (const rg of mode.regions) {
      if (rg.owners.length !== 1) continue;
      const color = PLAYER_COLORS[rg.owners[0]]?.piece ?? "#9ca3af";
      for (const [r, c] of rg.cells) m.set(cellKey(r, c), color);
    }
    return m;
  }, [mode]);

  const [hoverWall, setHoverWall] = useState<string | null>(null);

  const cellX = (c: number) => PAD + c * (CELL + EDGE);
  const cellY = (r: number) => PAD + r * (CELL + EDGE);

  const handleCellClick = (r: number, c: number) => {
    // 셀 위에 내 말이 있으면 → pick piece (move 모드)
    const pieceHere = pieces.find((p) => p.r === r && p.c === c);
    if (mode.kind === "move" && pieceHere && pieceHere.playerIndex === mode.myPlayerIndex) {
      onPickPiece(selectedPieceId === pieceHere.id ? null : pieceHere.id);
      return;
    }
    onCellClick(r, c);
  };

  return (
    <div className="flex w-full justify-center">
      <svg
        viewBox={`0 0 ${total} ${total}`}
        className="h-auto w-full max-w-[min(90vw,560px)] select-none"
        role="img"
        aria-label="벽바둑 보드"
      >
        <rect x={0} y={0} width={total} height={total} fill="#0c0c10" rx={14} />

        {/* 셀 */}
        {Array.from({ length: size }).map((_, r) =>
          Array.from({ length: size }).map((_, c) => {
            const x = cellX(c);
            const y = cellY(r);
            const key = cellKey(r, c);
            const regionColor = regionColors.get(key);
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
                  fill={regionColor ? regionColor + "22" : "#1f1f27"}
                  stroke={reachableHere ? "#22d3ee" : "#2a2a35"}
                  strokeWidth={reachableHere ? 2 : 1}
                  rx={6}
                  onClick={canClick ? () => handleCellClick(r, c) : undefined}
                  style={{ cursor: canClick ? "pointer" : "default" }}
                />
                {isLastFrom && !isLastTo && (
                  <rect
                    x={x + 4}
                    y={y + 4}
                    width={CELL - 8}
                    height={CELL - 8}
                    fill="none"
                    stroke="#f59e0b"
                    strokeWidth={1.5}
                    strokeDasharray="3 3"
                    rx={4}
                  />
                )}
                {isLastTo && (
                  <rect
                    x={x + 2}
                    y={y + 2}
                    width={CELL - 4}
                    height={CELL - 4}
                    fill="none"
                    stroke="#f59e0b"
                    strokeWidth={2}
                    rx={4}
                  />
                )}
                {reachableHere && (
                  <circle
                    cx={x + CELL / 2}
                    cy={y + CELL / 2}
                    r={6}
                    fill="#22d3ee"
                    opacity={0.65}
                    pointerEvents="none"
                  />
                )}
              </g>
            );
          }),
        )}

        {/* 수평 벽 자리 (h: 셀 r,c와 r+1,c 사이) */}
        {Array.from({ length: size - 1 }).map((_, r) =>
          Array.from({ length: size }).map((_, c) => {
            const key = wallKey("h", r, c);
            const x = cellX(c);
            const y = cellY(r) + CELL;
            const placed = wallsSet.has(key);
            const w = walls.find((v) => v.orient === "h" && v.r === r && v.c === c);
            const color = placed && w ? PLAYER_COLORS[w.byIndex]?.wall ?? "#f3f4f6" : null;
            const hoverable =
              mode.kind === "wall" && canPlaceWall(size, wallsSet, "h", r, c);
            const hovered = hoverWall === key;
            return (
              <rect
                key={`hw-${key}`}
                x={x}
                y={y}
                width={CELL}
                height={EDGE}
                fill={color ?? (hoverable && hovered ? "#52525b" : "transparent")}
                stroke={color ? color : hoverable && hovered ? "#a1a1aa" : "transparent"}
                strokeWidth={color ? 0 : 1}
                rx={2}
                onClick={hoverable ? () => onWallClick("h", r, c) : undefined}
                onMouseEnter={hoverable ? () => setHoverWall(key) : undefined}
                onMouseLeave={hoverable ? () => setHoverWall(null) : undefined}
                style={{ cursor: hoverable ? "pointer" : "default" }}
              />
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
            const color = placed && w ? PLAYER_COLORS[w.byIndex]?.wall ?? "#f3f4f6" : null;
            const hoverable =
              mode.kind === "wall" && canPlaceWall(size, wallsSet, "v", r, c);
            const hovered = hoverWall === key;
            return (
              <rect
                key={`vw-${key}`}
                x={x}
                y={y}
                width={EDGE}
                height={CELL}
                fill={color ?? (hoverable && hovered ? "#52525b" : "transparent")}
                stroke={color ? color : hoverable && hovered ? "#a1a1aa" : "transparent"}
                strokeWidth={color ? 0 : 1}
                rx={2}
                onClick={hoverable ? () => onWallClick("v", r, c) : undefined}
                onMouseEnter={hoverable ? () => setHoverWall(key) : undefined}
                onMouseLeave={hoverable ? () => setHoverWall(null) : undefined}
                style={{ cursor: hoverable ? "pointer" : "default" }}
              />
            );
          }),
        )}

        {/* 말 */}
        {pieces.map((p) => {
          if (p.r < 0 || p.c < 0) return null;
          const cx = cellX(p.c) + CELL / 2;
          const cy = cellY(p.r) + CELL / 2;
          const color = PLAYER_COLORS[p.playerIndex]?.piece ?? "#9ca3af";
          const selectedThis = selectedPieceId === p.id;
          const clickable = mode.kind === "move" && p.playerIndex === mode.myPlayerIndex;
          const handleClick = clickable
            ? () => onPickPiece(selectedPieceId === p.id ? null : p.id)
            : undefined;
          const cursor = clickable ? "pointer" : "default";
          const PIECE_SIZE = CELL - 20;
          return (
            <g key={`piece-${p.id}`}>
              {selectedThis && (
                <circle
                  cx={cx}
                  cy={cy}
                  r={CELL / 2 - 4}
                  fill="none"
                  stroke="#22d3ee"
                  strokeWidth={2.5}
                />
              )}
              {p.kind === "square" ? (
                <rect
                  x={cx - PIECE_SIZE / 2}
                  y={cy - PIECE_SIZE / 2}
                  width={PIECE_SIZE}
                  height={PIECE_SIZE}
                  rx={6}
                  fill={color}
                  stroke="#0c0c10"
                  strokeWidth={2}
                  style={{ cursor }}
                  onClick={handleClick}
                />
              ) : (
                <circle
                  cx={cx}
                  cy={cy}
                  r={PIECE_SIZE / 2}
                  fill={color}
                  stroke="#0c0c10"
                  strokeWidth={2}
                  style={{ cursor }}
                  onClick={handleClick}
                />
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
