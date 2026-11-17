/**
 * 보드 생성. 기획서 3.2 분포를 따른다.
 *   0번(시작)은 고정, 1~23번은 셔플.
 *
 * 총 24칸:
 *   start   × 1   (0번 고정)
 *   minigame × 12 (subtype: deduction/memory/math/pattern/logic)
 *   item     × 3
 *   pvp      × 2
 *   group    × 1
 *   bonus    × 2
 *   penalty  × 2
 *   event    × 1
 */

export type BoardCellType =
  | "start"
  | "minigame"
  | "item"
  | "pvp"
  | "group"
  | "bonus"
  | "penalty"
  | "event";

export type MinigameType = "deduction" | "memory" | "math" | "pattern" | "logic";

export type BoardCell = {
  index: number;
  type: BoardCellType;
  subtype: string;
};

const MINIGAME_TYPES: MinigameType[] = [
  "deduction",
  "memory",
  "math",
  "pattern",
  "logic",
];

function fisherYates<T>(arr: T[]): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function generateBoard(): BoardCell[] {
  // 미니게임 12칸: 5종을 거의 균등하게 배분 (2 or 3개씩)
  const minigameSubtypes: string[] = [];
  for (let i = 0; i < 12; i++) {
    minigameSubtypes.push(MINIGAME_TYPES[i % MINIGAME_TYPES.length]);
  }

  const nonStart: Array<{ type: BoardCellType; subtype: string }> = [
    ...minigameSubtypes.map((s) => ({ type: "minigame" as const, subtype: s })),
    ...Array.from({ length: 3 }, () => ({ type: "item" as const, subtype: "" })),
    ...Array.from({ length: 2 }, () => ({ type: "pvp" as const, subtype: "" })),
    { type: "group" as const, subtype: "" },
    ...Array.from({ length: 2 }, () => ({ type: "bonus" as const, subtype: "" })),
    ...Array.from({ length: 2 }, () => ({ type: "penalty" as const, subtype: "" })),
    { type: "event" as const, subtype: "" },
  ];

  if (nonStart.length !== 23) {
    throw new Error(`board compose bug: expected 23 cells, got ${nonStart.length}`);
  }

  const shuffled = fisherYates(nonStart);
  const cells: BoardCell[] = [
    { index: 0, type: "start", subtype: "" },
    ...shuffled.map((c, i) => ({ index: i + 1, type: c.type, subtype: c.subtype })),
  ];
  return cells;
}
