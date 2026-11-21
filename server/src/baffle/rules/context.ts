import type { SymbolId } from "./types";

/**
 * 한 라운드 종료 시점의 "확정된" 데이터. 모든 규칙은 이 컨텍스트로 평가된다.
 * 동일 기준 시점이라 평가 순서에 상관없이 결과가 결정적.
 *
 * 기획서 §5.6:
 *   - A 유형(다른 종목 상승/하락) → prevDeltas (라운드 N-1 결과)
 *   - B 유형(거래량)            → volume (라운드 N 거래) + prevVolume (N-1)
 *   - C 유형(보유량)            → totalHeld / playerHoldings / prevTotalHeld
 *   - D 유형(매수매도)          → volume (N 거래)
 *   - E 유형(가격)              → startingPrices + prevStartingPrices
 */
export type RoundContext = {
  /** 평가 대상 라운드 (1-based). 디버깅용. */
  round: number;

  /** 라운드 N 시작 가격 (= 라운드 N-1 평가로 정해진 값). */
  startingPrices: Record<SymbolId, number>;
  /** 라운드 N-1 시작 가격. 라운드 1에선 initial_price와 동일. */
  prevStartingPrices: Record<SymbolId, number>;

  /** 라운드 N-1의 상승/하락 결과. 라운드 1에선 전부 false, deltaPct=0. */
  prevDeltas: Record<SymbolId, { rose: boolean; fell: boolean; deltaPct: number }>;

  /** 라운드 N의 거래 집계. */
  volume: Record<SymbolId, { buy: number; sell: number; total: number }>;
  /** 라운드 N-1의 거래량 (증감 판단용). 라운드 1에선 모두 0. */
  prevVolume: Record<SymbolId, { buy: number; sell: number; total: number }>;

  /** 라운드 N 종료 시점 전체 플레이어 보유량 합. */
  totalHeld: Record<SymbolId, number>;
  /** 라운드 N-1 종료 시점. 라운드 1에선 모두 0. */
  prevTotalHeld: Record<SymbolId, number>;

  /** 라운드 N 종료 시점 플레이어별 보유량 ("any_player_held_at_least"용). */
  playerHoldings: Array<Record<SymbolId, number>>;
};
