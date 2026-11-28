/**
 * 스나이퍼 홀덤 덱: 1~10 각 4장, 총 40장. 무늬 없음.
 */

export const DECK_SIZE = 40;

export function createDeck(): number[] {
  const deck: number[] = [];
  for (let n = 1; n <= 10; n++) {
    for (let k = 0; k < 4; k++) deck.push(n);
  }
  return deck;
}

export function shuffle<T>(arr: T[], rng: () => number = Math.random): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export type Deal = {
  privateCards: number[][];     // [[c1, c2], ...] playerCount개
  communityCards: number[];     // 4장
};

/**
 * playerCount명에게 개인 카드 2장씩 + 공용 4장을 분배.
 * 필요 카드 = playerCount*2 + 4. 최대 6명이면 16장 필요(덱 40장 여유 충분).
 */
export function deal(playerCount: number, rng?: () => number): Deal {
  const deck = shuffle(createDeck(), rng);
  const need = playerCount * 2 + 4;
  if (deck.length < need) throw new Error(`deck too small: ${deck.length} < ${need}`);
  const privateCards: number[][] = [];
  let idx = 0;
  for (let p = 0; p < playerCount; p++) {
    privateCards.push([deck[idx++], deck[idx++]]);
  }
  const communityCards = [deck[idx++], deck[idx++], deck[idx++], deck[idx++]];
  return { privateCards, communityCards };
}
