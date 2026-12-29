export interface FillDeck { id: string; name: string; built: boolean; ownedRegistered?: boolean }
export interface FillDeckItem { deckId: string; cardId: string; name: string; count: number; zone?: 'main' | 'hyperspatial' | 'gr' | 'special' }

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
export interface ConfirmFillData {
  deckId: string;
  decks: FillDeck[];
  deckItems: FillDeckItem[];
  cards: { id: string; count: number }[];
}
export declare function cardShortage(
  data: ConfirmFillData,
  cardId: string,
): { need: number; usedElsewhere: number; owned: number; short: number };
export declare function planConfirmFill(
  data: ConfirmFillData,
  allNew?: boolean,
): { cardId: string; name: string; add: number }[];
export interface ConfirmFillDetail {
  cardId: string;
  name: string;
  /** 入っているゾーン（main／hyperspatial／gr。旧データは main） */
  zones: ('main' | 'hyperspatial' | 'gr' | 'special')[];
  /** このデッキでのその収録違いの枚数 */
  need: number;
  /** その収録違いの所持枚数 */
  owned: number;
  /** ほかの組んであるデッキで使っている枚数 */
  usedElsewhere: number;
  /** 収録違い単位の不足 */
  short: number;
  /** 通常時（不足分のみ）の追加枚数 */
  addNormal: number;
  /** 全て新規登録扱いの追加枚数（効かない状態では addNormal と同じ） */
  addAllNew: number;
  /** いまの選択での追加枚数 */
  add: number;
}
export declare function planConfirmFillDetail(
  data: ConfirmFillData,
  allNew?: boolean,
): ConfirmFillDetail[];
export declare function importMessage(r: { added: number; missCount?: number }): string;
