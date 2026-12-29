export interface FillDeck { id: string; name: string; built: boolean }
export interface FillDeckItem { deckId: string; cardId: string; name: string; count: number }

export interface ComputedDeckLine<I extends FillDeckItem> {
  /** normName した名前 */
  key: string;
  name: string;
  items: I[];
  need: number;
  owned: number;
  usedElsewhere: { name: string; count: number }[];
  available: number;
  short: number;
}

export declare function ownedByNameOf(cards: { name: string; count: number }[]): Map<string, number>;
export declare function computeDeckLines<I extends FillDeckItem>(
  deckId: string,
  decks: FillDeck[],
  deckItems: I[],
  ownedByName: Map<string, number>,
): ComputedDeckLine<I>[];
export declare function fillTarget<I extends { count: number }>(items: I[]): I | null;
export declare function planFill(
  lines: { key: string; short: number; items: { cardId: string; name: string; count: number }[] }[],
  onlyKeys?: Set<string>,
): { cardId: string; name: string; add: number }[];
export interface PickFillData {
  deckId: string;
  decks: FillDeck[];
  deckItems: FillDeckItem[];
  cards: { id: string; count: number }[];
}
export declare function cardShortage(
  data: PickFillData,
  cardId: string,
): { need: number; usedElsewhere: number; owned: number; short: number };
export declare function planPickFill(
  data: PickFillData,
  card: { id: string; name: string },
  delta: number,
): { cardId: string; name: string; add: number }[];
export declare function importMessage(r: { added: number; missCount?: number }): string;
