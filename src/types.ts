export const CIVILIZATIONS = ['光', '水', '闇', '火', '自然', 'ゼロ'] as const;
export type Civilization = (typeof CIVILIZATIONS)[number];

export const CIV_COLORS: Record<Civilization, string> = {
  光: '#e8c22e',
  水: '#2f7fd6',
  闇: '#4b4b55',
  火: '#e0453a',
  自然: '#2e9e4f',
  ゼロ: '#9a9aa5',
};

export const CARD_TYPES = [
  'クリーチャー',
  '呪文',
  'ツインパクト',
  'タマシード',
  'クロスギア',
  'D2フィールド',
  'フィールド',
  'オーラ',
  '城',
  'その他',
];

export interface Card {
  /** 公式カードID（例: "dm24rp1-012"）。公式リストに無い手入力カードは "manual:..." 等 */
  id: string;
  /** パック記号（例: DM24-RP1） */
  setCode: string;
  /** カードリスト番号（例: 12/77、S1/S11） */
  number: string;
  name: string;
  cost: number | null;
  civilizations: Civilization[];
  type: string;
  race: string;
  power: number | null;
  rarity: string;
  memo: string;
  /** 公式サイトのサムネイル画像ファイル名（公式カードリストから登録したとき） */
  img?: string;
  /** 所持枚数 */
  count: number;
  createdAt: number;
  updatedAt: number;
}

export function normalizeSetCode(s: string): string {
  return s.toUpperCase().replace(/[\s\-‐－ー_]/g, '');
}

export function normalizeNumber(s: string): string {
  return s.toUpperCase().replace(/\s/g, '').replace(/／/g, '/');
}

export function makeCardId(setCode: string, number: string, name: string): string {
  const sc = normalizeSetCode(setCode);
  const no = normalizeNumber(number);
  if (sc && no) return `${sc}#${no}`;
  return `manual:${name.trim()}`;
}

/** カードを入れておく箱（収納ケース）。QRコードに id を入れる */
export interface Box {
  id: string;
  name: string;
  memo: string;
  createdAt: number;
}

/** 箱に入っているカードと枚数。id は `${boxId}|${cardId}` */
export interface BoxItem {
  id: string;
  boxId: string;
  cardId: string;
  name: string;
  count: number;
}

/**
 * デッキ。built=true なら現物を組んであり、そのカードはこのデッキの中にある。
 * ownedRegistered=true なら、このデッキの中身を所持カードへ登録済み
 * （「デッキ登録」の確定で立つ。built とは別に管理し、全て新規登録扱いの二重追加を防ぐ）。
 * 旧データには無いことがある（undefined = 未登録として扱う）。
 */
export interface Deck {
  id: string;
  name: string;
  built: boolean;
  ownedRegistered?: boolean;
  memo: string;
  createdAt: number;
  updatedAt: number;
}

/** デッキの置き場所。main=メインデッキ、hyperspatial=超次元ゾーン、gr=GRゾーン */
export type DeckZone = 'main' | 'hyperspatial' | 'gr' | 'special';
export const DECK_ZONES: { id: DeckZone; label: string; limit: number }[] = [
  { id: 'main', label: 'メイン', limit: 40 },
  { id: 'hyperspatial', label: '超次元', limit: 8 },
  { id: 'gr', label: 'GR', limit: 12 },
  { id: 'special', label: '特殊', limit: 1 },
];
export const zoneLabel = (z: DeckZone) => DECK_ZONES.find((x) => x.id === z)?.label ?? z;

/**
 * デッキに入れるカードと枚数。id は main なら `${deckId}|${cardId}`（旧データと同じ）、
 * 超次元・GR は `${deckId}|${zone}|${cardId}`。同名カードはイラスト違いでも同じカードとして数える。
 * zone が無い旧データは main として扱う。
 */
export interface DeckItem {
  id: string;
  deckId: string;
  cardId: string;
  name: string;
  count: number;
  zone?: DeckZone;
}
export const zoneOf = (i: DeckItem): DeckZone => i.zone ?? 'main';

/** カードタイプから入るゾーンを推定する（サイキック・ドラグハート等は超次元、GRクリーチャーはGR） */
export function zoneForType(type: string): DeckZone {
  // 零龍・ドルマゲドン（最終禁断）等はデッキに添える特殊カード
  if (/零龍|最終禁断|禁断クリーチャー/.test(type)) return 'special';
  if (/GRクリーチャー/.test(type)) return 'gr';
  if (/サイキック|ドラグハート|キング・セル|デュエルメイト/.test(type)) return 'hyperspatial';
  return 'main';
}

export function newId(): string {
  return Math.random().toString(36).slice(2, 10);
}
