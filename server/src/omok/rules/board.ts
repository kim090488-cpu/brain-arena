/**
 * 포인트 오목 보드 로직.
 *   - 보드: boardSize × boardSize 교차점 (기본 15×15)
 *   - 셀 상태: ownerUserId | null
 *   - 좌표는 { r, c } (0-based). 외부 표기 "A1..O15" 는 A=col0, 1=row0.
 *
 * 선택 유효성:
 *   - 연속 3개 교차점 (가로/세로/대각선 두 방향)
 *   - 모두 빈 칸
 *
 * 승리 판정:
 *   - exactFive=true: 정확히 5개만 승리. 6개 이상 장목은 거부.
 *   - exactFive=false: 5개 이상 연속 모두 승리 인정.
 *   - 완성한 "5목 수" 를 센다. 다른 방향에 또 있으면 +1.
 */

export type Coord = { r: number; c: number };
export type Board = ReadonlyArray<ReadonlyArray<string | null>>; // [row][col] → userId | null
export type MutableBoard = Array<Array<string | null>>;

export function createEmptyBoard(size: number): MutableBoard {
  return Array.from({ length: size }, () => Array<string | null>(size).fill(null));
}

const DIRS: ReadonlyArray<[number, number]> = [
  [0, 1],   // 가로
  [1, 0],   // 세로
  [1, 1],   // ↘ 대각
  [1, -1],  // ↙ 대각
];

export function inBounds(size: number, r: number, c: number): boolean {
  return r >= 0 && r < size && c >= 0 && c < size;
}

export function isEmpty(board: Board, r: number, c: number): boolean {
  return inBounds(board.length, r, c) && board[r][c] === null;
}

/**
 * 세 교차점이 "연속된 직선" 인지 검사.
 * 입력 positions(순서 무관, 중복 없음). boardSize/보드와 모두 빈 칸인지 체크.
 */
export function validateContiguousTriple(
  board: Board,
  positions: ReadonlyArray<Coord>,
  count: number,
): { ok: true } | { ok: false; reason: string } {
  if (positions.length !== count) return { ok: false, reason: "count_mismatch" };

  const size = board.length;
  // 유효 셀 + 중복 체크
  const seen = new Set<string>();
  for (const p of positions) {
    if (!inBounds(size, p.r, p.c)) return { ok: false, reason: "out_of_bounds" };
    const key = `${p.r},${p.c}`;
    if (seen.has(key)) return { ok: false, reason: "duplicate" };
    seen.add(key);
    if (board[p.r][p.c] !== null) return { ok: false, reason: "cell_occupied" };
  }

  // 정렬: 아무 방향이든 상관없이, 두 포인트 간 "델타 벡터" 가 count-1 번 반복돼 세 번째에 도달해야 함.
  // 가장 간단한 방법: 각 방향 d 에 대해, 모든 포지션이 어떤 기준점 start 에서 d·k (k=0..count-1) 로 표현 가능한지.
  for (const [dr, dc] of DIRS) {
    // 양방향(d 와 -d) 모두 같은 "직선" 이므로 한 방향만 검사하되, start 를 찾는다.
    // start = 양 끝점 중 d 방향에서 가장 "앞" 인 점.
    const candidates = findSequence(positions, dr, dc, count);
    if (candidates) return { ok: true };
  }
  return { ok: false, reason: "not_contiguous_line" };
}

function findSequence(
  positions: ReadonlyArray<Coord>,
  dr: number,
  dc: number,
  count: number,
): boolean {
  // 모든 포지션을 (r,c) 집합에 넣고, "어떤 하나의 start"에서 d·k 로 count 개를 생성했을 때
  // 전체 positions 집합과 일치하는지.
  const set = new Set(positions.map((p) => `${p.r},${p.c}`));
  // start 후보는 positions 중 하나.
  for (const p of positions) {
    let ok = true;
    for (let k = 0; k < count; k++) {
      const r = p.r + dr * k;
      const c = p.c + dc * k;
      if (!set.has(`${r},${c}`)) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

/**
 * 돌 배치 후 승자/5목 개수를 전체 보드에서 센다.
 *   - return: Map<userId, fiveCount>
 *   - exactFive=true 이면 6목 이상 연속은 해당 유저의 5목으로 세지 않음.
 *   - exactFive=false 면 5목 이상 연속마다 1개로 집계.
 *
 * 한 유저의 같은 "선" 안에서는 "최대로 연속된 run" 하나당 1 five count (유저가 길이 6짜리 run 가지면 exactFive=true에선 0, false 에선 1).
 */
export function countFives(
  board: Board,
  exactFive: boolean,
): Map<string, number> {
  const size = board.length;
  const counts = new Map<string, number>();

  for (const [dr, dc] of DIRS) {
    for (let r0 = 0; r0 < size; r0++) {
      for (let c0 = 0; c0 < size; c0++) {
        // run 시작 조건: 앞 칸이 다른 색(또는 보드 밖)이어야 run 시작.
        const prevR = r0 - dr;
        const prevC = c0 - dc;
        const cur = board[r0][c0];
        if (!cur) continue;
        if (inBounds(size, prevR, prevC) && board[prevR][prevC] === cur) continue;

        // 길이 재기
        let len = 0;
        let r = r0;
        let c = c0;
        while (inBounds(size, r, c) && board[r][c] === cur) {
          len += 1;
          r += dr;
          c += dc;
        }

        if (exactFive) {
          if (len === 5) counts.set(cur, (counts.get(cur) ?? 0) + 1);
        } else {
          if (len >= 5) counts.set(cur, (counts.get(cur) ?? 0) + 1);
        }
      }
    }
  }
  return counts;
}
