import { describe, expect, it } from "vitest";
import { colorOf, countByColor, isValidTile, type Tile } from "../tiles";
import { finalWinner, isEarlyEnd, isGameOver, judge, nextLeader } from "../judge";
import { pickRandomRemaining, remainingTiles, validateSubmit } from "../validate";

describe("tiles", () => {
  it("짝수는 흑, 홀수는 백", () => {
    expect(colorOf(0)).toBe("black");
    expect(colorOf(2)).toBe("black");
    expect(colorOf(8)).toBe("black");
    expect(colorOf(1)).toBe("white");
    expect(colorOf(7)).toBe("white");
  });

  it("각 플레이어 흑 5장(0,2,4,6,8), 백 4장(1,3,5,7)", () => {
    const full: Tile[] = [0, 1, 2, 3, 4, 5, 6, 7, 8];
    expect(countByColor(full)).toEqual({ black: 5, white: 4 });
  });

  it("isValidTile 범위 체크", () => {
    expect(isValidTile(0)).toBe(true);
    expect(isValidTile(8)).toBe(true);
    expect(isValidTile(-1)).toBe(false);
    expect(isValidTile(9)).toBe(false);
    expect(isValidTile(3.5)).toBe(false);
  });
});

describe("judge", () => {
  it("큰 숫자가 이긴다", () => {
    expect(judge(8, 0)).toBe("a_win");
    expect(judge(3, 7)).toBe("b_win");
  });
  it("같은 숫자는 무승부", () => {
    expect(judge(4, 4)).toBe("draw");
  });
});

describe("nextLeader", () => {
  it("이긴 쪽이 다음 선", () => {
    expect(nextLeader("a", "b_win")).toBe("b");
    expect(nextLeader("b", "a_win")).toBe("a");
  });
  it("무승부면 이전 선 유지 — a가 선이었다면 a 유지", () => {
    expect(nextLeader("a", "draw")).toBe("a");
    expect(nextLeader("b", "draw")).toBe("b");
  });
});

describe("isEarlyEnd (조기 종료)", () => {
  it("diff > remaining이면 종료", () => {
    // A=5, B=0, 남은 라운드=4 → B가 4번 다 이겨도 4점, A는 5점이므로 뒤집기 불가
    expect(isEarlyEnd(5, 0, 4)).toBe(true);
    expect(isEarlyEnd(0, 5, 4)).toBe(true);
  });
  it("diff == remaining이면 동률 가능하므로 종료 X", () => {
    // A=5, B=1, 남은=4 → B가 4번 이기면 5-5 동률. 종료 X.
    expect(isEarlyEnd(5, 1, 4)).toBe(false);
  });
  it("diff < remaining이면 종료 X", () => {
    expect(isEarlyEnd(3, 2, 4)).toBe(false);
  });
  it("0점 vs 0점은 당연히 종료 X", () => {
    expect(isEarlyEnd(0, 0, 9)).toBe(false);
  });
});

describe("isGameOver", () => {
  it("9라운드 완료 시 종료", () => {
    expect(isGameOver(5, 4, 9, 9)).toBe(true);
  });
  it("남은 라운드로 추격 가능하면 미종료", () => {
    // 5라운드 완료, A=3 B=2. 남은=4라운드. diff=1, 종료 X.
    expect(isGameOver(3, 2, 5, 9)).toBe(false);
  });
  it("5R 끝 A=5 B=0 남은 4 → diff(5)>remaining(4) 종료", () => {
    expect(isGameOver(5, 0, 5, 9)).toBe(true);
  });
});

describe("finalWinner", () => {
  it("점수 큰 쪽이 승자, 동점은 draw", () => {
    expect(finalWinner(5, 4)).toBe("a");
    expect(finalWinner(3, 7)).toBe("b");
    expect(finalWinner(4, 4)).toBe("draw");
  });
});

describe("validateSubmit", () => {
  it("정상 입력은 통과", () => {
    const r = validateSubmit(3, [1, 5]);
    expect(r).toEqual({ ok: true, tile: 3 });
  });
  it("범위 밖은 invalid_range", () => {
    expect(validateSubmit(9, [])).toEqual({ ok: false, error: "invalid_range" });
    expect(validateSubmit(-1, [])).toEqual({ ok: false, error: "invalid_range" });
    expect(validateSubmit(3.5, [])).toEqual({ ok: false, error: "invalid_range" });
    expect(validateSubmit("abc", [])).toEqual({ ok: false, error: "invalid_range" });
    expect(validateSubmit(null, [])).toEqual({ ok: false, error: "invalid_range" });
  });
  it("이미 낸 타일 재제출은 already_used", () => {
    const r = validateSubmit(3, [3, 5]);
    expect(r).toEqual({ ok: false, error: "already_used" });
  });
  it("문자열로 와도 숫자 변환해서 처리", () => {
    expect(validateSubmit("4", [])).toEqual({ ok: true, tile: 4 });
  });
});

describe("remainingTiles / pickRandomRemaining", () => {
  it("사용한 타일 제외", () => {
    expect(remainingTiles([0, 1, 2])).toEqual([3, 4, 5, 6, 7, 8]);
    expect(remainingTiles([])).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });
  it("랜덤 선택은 remaining 안에서만", () => {
    const pick = pickRandomRemaining([0, 1, 2, 3, 4], () => 0.5);
    expect([5, 6, 7, 8]).toContain(pick);
  });
  it("남은 타일 없으면 null", () => {
    expect(pickRandomRemaining([0, 1, 2, 3, 4, 5, 6, 7, 8])).toBeNull();
  });
});
