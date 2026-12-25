export interface ReleaseInfo { rank: number; year: number }
export type ReleaseIndex = Map<string, ReleaseInfo>;

export interface ViewCard {
  id: string;
  setCode: string;
  number: string;
  name: string;
  cost: number | null;
  civilizations: readonly string[];
  type: string;
  race: string;
  power: number | null;
  rarity: string;
  memo: string;
  count: number;
  createdAt: number;
}

export interface ViewFilters {
  kw?: string;
  civs?: readonly string[];
  civMode?: 'any' | 'all' | 'mono' | 'multi';
  costMin?: number | null;
  costMax?: number | null;
  types?: readonly string[];
  rarities?: readonly string[];
  setCode?: string;
  yearFrom?: number | null;
  yearTo?: number | null;
}

export interface Entry<C extends ViewCard> { key: string; rep: C; prints: C[]; total: number }

export type ViewSortKey = 'cost' | 'name' | 'createdAt' | 'count' | 'number' | 'power' | 'release' | 'price';

export declare const YEAR_ONLY_MONTH: number;
export declare const RARITY_ORDER: string[];
export declare const NO_RARITY: string;
export declare function releaseSetKey(setCode: string): string;
export declare function releaseRank(date: unknown): number | null;
export declare function buildReleaseIndex(json: unknown): ReleaseIndex | null;
export declare function releaseOf(setCode: string, index: ReleaseIndex | null | undefined): ReleaseInfo | null;
export declare function releaseYears(index: ReleaseIndex | null | undefined): number[];
export declare function numberSortKey(number: string): { prefix: string; n: number };
export declare function comparePackNumber(a: { setCode: string; number: string }, b: { setCode: string; number: string }): number;
export declare function compareRelease(
  a: { setCode: string; number: string },
  b: { setCode: string; number: string },
  index: ReleaseIndex | null | undefined,
  dir?: number,
): number;
export declare function rarityKey(rarity: string): string;
export declare function rarityOptions(cards: readonly { rarity: string }[]): string[];
export declare function cardTypesOf(type: string): string[];
export declare function typeOptions(cards: readonly { type: string }[], baseOrder?: readonly string[]): string[];
export declare function matchesFilters<C extends ViewCard>(
  c: C,
  f: ViewFilters,
  ctx?: { index?: ReleaseIndex | null; inPlace?: (c: C) => boolean },
): boolean;
export declare function toPrintEntries<C extends ViewCard>(cards: C[]): Entry<C>[];
export declare function groupEntries<C extends ViewCard>(
  cards: C[],
  normName: (s: string) => string,
  index: ReleaseIndex | null | undefined,
): Entry<C>[];
export declare function summarize(entries: readonly Entry<ViewCard>[]): { kinds: number; count: number };
export declare function sortEntries<C extends ViewCard>(
  entries: Entry<C>[],
  sortKey: ViewSortKey,
  desc: boolean,
  index: ReleaseIndex | null | undefined,
  priceIndex?: PriceIndex | null,
): Entry<C>[];

export interface PriceIndex {
  /** 調査日（最新スナップショットの date） */
  date: string;
  source: string;
  note: string;
  /** normName(カード名) → 1枚あたり価格（円） */
  byName: Map<string, number>;
  normName: (s: string) => string;
}
export declare function buildPriceIndex(json: unknown, normName: (s: string) => string): PriceIndex | null;
export declare function priceOf(name: string, pi: PriceIndex | null | undefined): number | null;
export declare function entryPrice(
  e: Entry<ViewCard>,
  pi: PriceIndex | null | undefined,
): { unit: number | null; subtotal: number | null };
export declare function priceSummary(
  items: readonly (ViewCard | Entry<ViewCard>)[],
  pi: PriceIndex | null | undefined,
): { value: number; pricedCount: number; count: number };
