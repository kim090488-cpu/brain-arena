/**
 * 픽셀 넘버 퍼즐 생성기.
 *
 * 설계:
 *   1. 라운드별 목표 숫자(1~4R: 공개 3개, 5R: 공개 2 + 비공개 1)를 중복 없이 샘플.
 *   2. 각 목표 숫자의 ON 셀을 N(3~5)개 "파편"으로 분할. 파편 하나가 그 목표의 커버 카드가 된다.
 *      서로 다른 목표의 파편은 겹칠 수 있다(= 재사용). 15장을 꽉 채운다.
 *   3. 노이즈 카드: (a) 작은 목표 서브셋(유인) + (b) 2셀 정도만 ON + 다른 목표에도 등장하지 않은 셀.
 *   4. 카드 섞기(shuffleId).
 *   5. 검증: 모든 (라운드, 목표)가 15장 중 어떤 부분집합의 OR로 정확히 만들어지는지 bruteforce(2^15=32768).
 *      실패하면 처음부터 재생성.
 *   6. 생성기는 전체 재시도 횟수 상한을 둬 영구 loop 방지.
 *
 * 공정성:
 *   - mulberry32 PRNG + seed. 같은 seed+config는 항상 같은 결과.
 */

import {
  DIGIT_MASKS,
  GRID_CELLS,
  arrayToMask,
  maskEquals,
  maskSubset,
  maskToArray,
  maskUnion,
  type Mask,
} from "./digits";

export type PuzzleConfig = {
  cardCount: number; // default 15
  totalRounds: number; // default 5
  publicTargetsPerRound: number; // default 3
  hiddenTargetsOnFinalRound: number; // default 1
  seed: number;
};

export type TargetSpec = {
  digit: number;
  mask: number[]; // sorted cell indices
  hidden: boolean;
};

export type RoundSpec = {
  round: number; // 1-based
  targets: TargetSpec[];
};

export type Puzzle = {
  config: PuzzleConfig;
  cards: Array<{ id: number; mask: number[] }>; // id 0..cardCount-1
  rounds: RoundSpec[];
  /**
   * (roundIdx, targetIdx) → 해당 목표를 완성하는 카드 ID 조합 전체.
   * 구조: [round][target][solutionIdx][cardId].
   * 서버 메모리/DB 저장용. 클라에는 전송 금지.
   */
  solutions: number[][][][];
};

function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng: () => number, min: number, max: number): number {
  return Math.floor(rng() * (max - min + 1)) + min;
}

function shuffleInPlace<T>(rng: () => number, arr: T[]): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

function samplePick<T>(rng: () => number, arr: ReadonlyArray<T>, k: number): T[] {
  const cp = [...arr];
  shuffleInPlace(rng, cp);
  return cp.slice(0, k);
}

/** 목표 디지트들을 라운드별로 분배. 중복 없음. */
function pickRoundTargets(
  rng: () => number,
  cfg: PuzzleConfig,
): Array<{ digits: number[]; hiddenCount: number }> {
  const out: Array<{ digits: number[]; hiddenCount: number }> = [];
  for (let r = 0; r < cfg.totalRounds; r++) {
    const isFinal = r === cfg.totalRounds - 1;
    const hiddenCount = isFinal ? cfg.hiddenTargetsOnFinalRound : 0;
    const digits = samplePick(rng, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], cfg.publicTargetsPerRound);
    out.push({ digits, hiddenCount });
  }
  return out;
}

/** mask의 ON 셀을 pieceCount 조각으로 나눈다. 각 조각은 최소 1셀, 겹침 없음. */
function partitionMask(rng: () => number, mask: Mask, pieceCount: number): Mask[] {
  const cells = [...mask];
  shuffleInPlace(rng, cells);
  const n = cells.length;
  const k = Math.max(1, Math.min(pieceCount, n));
  const pieces: number[][] = Array.from({ length: k }, () => []);
  // 1차: 라운드 로빈으로 1셀씩 분배(각 조각 최소 1셀 보장)
  for (let i = 0; i < n; i++) pieces[i % k].push(cells[i]);
  return pieces.map((p) => new Set(p));
}

/** 모든 목표 마스크(공개+비공개 통합) 수집. */
function flattenTargets(rounds: Array<{ digits: number[] }>): number[] {
  const ds: number[] = [];
  for (const r of rounds) for (const d of r.digits) ds.push(d);
  return ds;
}

/**
 * 한 번의 생성 시도. 실패하면 null.
 * 성공 시 cards와 라운드별 target spec을 반환.
 */
function generateAttempt(
  rng: () => number,
  cfg: PuzzleConfig,
  roundsPlan: Array<{ digits: number[]; hiddenCount: number }>,
): { cards: Mask[]; rounds: RoundSpec[] } | null {
  // 모든 목표 digit들에 대해 2~4개 파편 생성.
  const cardsPool: Mask[] = [];
  const perTargetPieces = new Map<number, Mask[]>(); // digit → pieces

  for (const r of roundsPlan) {
    for (const d of r.digits) {
      if (perTargetPieces.has(d)) continue; // digit 재사용 시 같은 파편 집합 공유
      const dMask = DIGIT_MASKS[d];
      const pieceCount = randInt(rng, 2, 4);
      const pieces = partitionMask(rng, dMask, pieceCount);
      perTargetPieces.set(d, pieces);
      for (const p of pieces) cardsPool.push(p);
    }
  }

  // 15장을 넘으면 실패 → 상위에서 재시도
  if (cardsPool.length > cfg.cardCount) return null;

  // 노이즈 카드 추가해서 cardCount 맞춤.
  const allUnion = maskUnion([...perTargetPieces.values()].flat());
  const usedCells = new Set<number>(allUnion);
  const outsideCells: number[] = [];
  for (let i = 0; i < GRID_CELLS; i++) if (!usedCells.has(i)) outsideCells.push(i);

  while (cardsPool.length < cfg.cardCount) {
    // 50% 확률로 (a) 목표 마스크의 작은 서브셋(유인), 50% (b) 바깥 셀 포함 유인
    const coin = rng();
    if (coin < 0.5 && perTargetPieces.size > 0) {
      const digits = [...perTargetPieces.keys()];
      const d = digits[randInt(rng, 0, digits.length - 1)];
      const dMask = DIGIT_MASKS[d];
      const dCells = [...dMask];
      shuffleInPlace(rng, dCells);
      const size = randInt(rng, 1, Math.min(4, dCells.length));
      cardsPool.push(new Set(dCells.slice(0, size)));
    } else {
      // 바깥 셀 1~2개 + 가끔 목표 셀 1개 섞어 함정 생성
      const bag: number[] = [];
      if (outsideCells.length > 0) {
        const n = Math.min(outsideCells.length, randInt(rng, 1, 2));
        const shuffled = [...outsideCells];
        shuffleInPlace(rng, shuffled);
        bag.push(...shuffled.slice(0, n));
      }
      if (perTargetPieces.size > 0 && rng() < 0.5) {
        const digits = [...perTargetPieces.keys()];
        const d = digits[randInt(rng, 0, digits.length - 1)];
        const dCells = [...DIGIT_MASKS[d]];
        bag.push(dCells[randInt(rng, 0, dCells.length - 1)]);
      }
      if (bag.length === 0) bag.push(randInt(rng, 0, GRID_CELLS - 1));
      cardsPool.push(new Set(bag));
    }
  }

  // 중복 카드(완전히 같은 셀 집합) 제거 후 모자라면 실패
  const uniq: Mask[] = [];
  const seen = new Set<string>();
  for (const m of cardsPool) {
    const key = maskToArray(m).join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(m);
  }
  if (uniq.length < cfg.cardCount) return null;

  // 정확히 cardCount로 자르고 섞기
  const cards = uniq.slice(0, cfg.cardCount);
  shuffleInPlace(rng, cards);

  // 라운드 스펙 구성
  const rounds: RoundSpec[] = [];
  for (let i = 0; i < roundsPlan.length; i++) {
    const plan = roundsPlan[i];
    const targets: TargetSpec[] = plan.digits.map((d, idx) => ({
      digit: d,
      mask: maskToArray(DIGIT_MASKS[d]),
      hidden: idx >= plan.digits.length - plan.hiddenCount,
    }));
    rounds.push({ round: i + 1, targets });
  }

  return { cards, rounds };
}

/**
 * 15장 카드 중 어떤 부분집합의 OR이 targetMask와 **정확히** 일치하는 조합을 모두 찾는다.
 * 15장일 때 2^15=32768 반복. OR 상태를 incremental로 유지해 빠름.
 * 반환: 각 조합의 카드 ID 배열(sorted).
 */
function findExactCoverings(cards: ReadonlyArray<Mask>, target: Mask): number[][] {
  const n = cards.length;
  const cardArrs = cards.map((m) => [...m]);
  const result: number[][] = [];
  // DFS
  const chosen: number[] = [];
  const unionCounts = new Map<number, number>(); // cell → count
  const addCard = (idx: number) => {
    for (const c of cardArrs[idx]) unionCounts.set(c, (unionCounts.get(c) ?? 0) + 1);
  };
  const removeCard = (idx: number) => {
    for (const c of cardArrs[idx]) {
      const cur = (unionCounts.get(c) ?? 0) - 1;
      if (cur <= 0) unionCounts.delete(c);
      else unionCounts.set(c, cur);
    }
  };
  const isExact = (): boolean => {
    // union set == target set
    if (unionCounts.size !== target.size) return false;
    for (const c of unionCounts.keys()) if (!target.has(c)) return false;
    return true;
  };
  const hasOutside = (idx: number): boolean => {
    for (const c of cardArrs[idx]) if (!target.has(c)) return true;
    return false;
  };

  const dfs = (startIdx: number) => {
    if (isExact() && chosen.length > 0) {
      result.push([...chosen].sort((a, b) => a - b));
    }
    for (let i = startIdx; i < n; i++) {
      if (hasOutside(i)) continue; // target 바깥 셀 가진 카드는 불가
      chosen.push(i);
      addCard(i);
      dfs(i + 1);
      removeCard(i);
      chosen.pop();
    }
  };

  dfs(0);
  return result;
}

/** 공개 생성 함수. 실패 시 재시도. 최대 재시도 실패 시 throw. */
export function generatePuzzle(cfg: PuzzleConfig, maxAttempts = 60): Puzzle {
  const rng = mulberry32(cfg.seed);

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const roundsPlan = pickRoundTargets(rng, cfg);
    const made = generateAttempt(rng, cfg, roundsPlan);
    if (!made) continue;

    // 검증: 모든 (round, target)마다 exact covering이 1개 이상 존재
    const solutions: number[][][][] = [];
    let ok = true;
    for (const r of made.rounds) {
      const perTarget: number[][][] = [];
      for (const t of r.targets) {
        const targetMask = arrayToMask(t.mask);
        const covers = findExactCoverings(made.cards, targetMask);
        if (covers.length === 0) {
          ok = false;
          break;
        }
        perTarget.push(covers);
      }
      if (!ok) break;
      solutions.push(perTarget);
    }
    if (!ok) continue;

    return {
      config: cfg,
      cards: made.cards.map((m, id) => ({ id, mask: maskToArray(m) })),
      rounds: made.rounds,
      solutions,
    };
  }

  throw new Error(`generatePuzzle failed after ${maxAttempts} attempts`);
}

/**
 * 플레이어가 제출한 카드 ID 조합이 특정 목표를 만족하는지 검증.
 * exact match가 원칙이지만, solutions에 등재된 조합이면 바로 승인.
 */
export function verifyAnswer(
  puzzle: Puzzle,
  roundIdx: number, // 0-based
  targetIdx: number,
  submittedCardIds: ReadonlyArray<number>,
): boolean {
  const target = puzzle.rounds[roundIdx]?.targets[targetIdx];
  if (!target) return false;
  const targetMask = arrayToMask(target.mask);
  const unique = [...new Set(submittedCardIds)];
  if (unique.length === 0) return false;
  for (const id of unique) {
    if (id < 0 || id >= puzzle.cards.length) return false;
  }
  const selected = unique.map((id) => arrayToMask(puzzle.cards[id].mask));
  const union = maskUnion(selected);
  // (1) 바깥 셀 없어야
  if (!maskSubset(union, targetMask)) return false;
  // (2) 정확 일치
  return maskEquals(union, targetMask);
}
