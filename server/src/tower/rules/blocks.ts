/**
 * Tower of Equations — 블록 & 타워 상태 모델 (pure).
 *
 * 블록 두 종류:
 *   - digit: 숫자 블록 (0~9)
 *   - op:    연산 블록 (+N, -N, *N, /N, %N, ^N — N 은 0~9)
 *
 * 수식 유효성:
 *   - 맨 위(index 0) 는 반드시 digit 블록
 *   - 이후는 모두 op 블록
 *   - 수식 읽기: 위→아래
 */

export type Operator = "+" | "-" | "*" | "/" | "%" | "^";
export const ALL_OPS: ReadonlyArray<Operator> = ["+", "-", "*", "/", "%", "^"];

export type DigitBlock = { id: number; kind: "digit"; value: number };
export type OpBlock = { id: number; kind: "op"; op: Operator; value: number };
export type Block = DigitBlock | OpBlock;

/** 타워 = 블록 ID 배열. index 0 = 맨 위, 마지막 = 맨 아래. */
export type Tower = number[];
export type TowerBoard = Tower[];

export type BoardState = {
  blocks: Map<number, Block>;
  towers: TowerBoard;
};

export function makeBoard(blocks: Block[], towers: TowerBoard): BoardState {
  const map = new Map<number, Block>();
  for (const b of blocks) map.set(b.id, b);
  return { blocks: map, towers: towers.map((t) => [...t]) };
}

export function cloneBoard(b: BoardState): BoardState {
  return {
    blocks: b.blocks,
    towers: b.towers.map((t) => [...t]),
  };
}

// ---------------------------------------------------------------
// 이동: 한 타워의 맨 위 블록을 다른 타워 맨 위로.
// ---------------------------------------------------------------
export function canMove(board: BoardState, from: number, to: number): boolean {
  if (from === to) return false;
  if (from < 0 || from >= board.towers.length) return false;
  if (to < 0 || to >= board.towers.length) return false;
  return board.towers[from].length > 0;
}

export function applyMove(board: BoardState, from: number, to: number): BoardState {
  if (!canMove(board, from, to)) {
    throw new Error(`invalid move ${from}→${to}`);
  }
  const next = cloneBoard(board);
  const moved = next.towers[from].shift()!;
  next.towers[to].unshift(moved);
  return next;
}

// ---------------------------------------------------------------
// 뒤집기: 2개 이상 블록을 "좌표 리스트" 로 선택 → 선택 좌표에 역순 재배치.
// 좌표: { tower: number, index: number } — index 는 해당 타워 내 위치(0=맨위).
// ---------------------------------------------------------------
export type Coord = { tower: number; index: number };

export function canFlip(board: BoardState, coords: Coord[]): boolean {
  if (coords.length < 2) return false;
  // 중복 좌표 금지
  const seen = new Set<string>();
  for (const c of coords) {
    const key = `${c.tower}:${c.index}`;
    if (seen.has(key)) return false;
    seen.add(key);
    if (c.tower < 0 || c.tower >= board.towers.length) return false;
    const tw = board.towers[c.tower];
    if (c.index < 0 || c.index >= tw.length) return false;
  }
  return true;
}

export function applyFlip(board: BoardState, coords: Coord[]): BoardState {
  if (!canFlip(board, coords)) {
    throw new Error(`invalid flip`);
  }
  const next = cloneBoard(board);
  // 좌표 리스트에 있는 블록 ID 를 역순으로 재할당.
  const blockIds = coords.map((c) => next.towers[c.tower][c.index]);
  const reversed = [...blockIds].reverse();
  for (let i = 0; i < coords.length; i++) {
    const c = coords[i];
    next.towers[c.tower][c.index] = reversed[i];
  }
  return next;
}

// ---------------------------------------------------------------
// 특정 타워의 수식 블록 열. (위→아래 순서로 Block 반환)
// ---------------------------------------------------------------
export function towerBlocks(board: BoardState, towerIndex: number): Block[] {
  const tw = board.towers[towerIndex];
  if (!tw) return [];
  return tw.map((id) => {
    const b = board.blocks.get(id);
    if (!b) throw new Error(`block ${id} not found`);
    return b;
  });
}

/**
 * 수식 구조 유효성 — 첫 블록 digit, 나머지 op, 최소 길이 1.
 * 수식 평가는 evaluate.ts 참조.
 */
export function isValidFormulaStructure(blocks: Block[]): boolean {
  if (blocks.length === 0) return false;
  if (blocks[0].kind !== "digit") return false;
  for (let i = 1; i < blocks.length; i++) {
    if (blocks[i].kind !== "op") return false;
  }
  return true;
}
