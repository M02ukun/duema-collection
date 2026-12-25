import Dexie, { type EntityTable } from 'dexie';
import type { Box, BoxItem, Card, Deck, DeckItem } from './types';

// 端末内（IndexedDB）に保存する。サーバーは使わない。
export const db = new Dexie('duema-collection') as Dexie & {
  cards: EntityTable<Card, 'id'>;
  boxes: EntityTable<Box, 'id'>;
  boxItems: EntityTable<BoxItem, 'id'>;
  decks: EntityTable<Deck, 'id'>;
  deckItems: EntityTable<DeckItem, 'id'>;
};

db.version(1).stores({
  cards: 'id, setCode, name, cost, type, count, createdAt, updatedAt',
});
// 箱（収納ケース）とデッキ
db.version(2).stores({
  cards: 'id, setCode, name, cost, type, count, createdAt, updatedAt',
  boxes: 'id, createdAt',
  boxItems: 'id, boxId, cardId',
  decks: 'id, updatedAt',
  deckItems: 'id, deckId, cardId',
});

const TABLES = ['cards', 'boxes', 'boxItems', 'decks', 'deckItems'] as const;

// 書き込みがあったことを知らせる（Googleドライブ同期の自動アップロード用）。
// Dexie のミドルウェアで全テーブルの put/add/delete/clear を拾うので、書き込み箇所ごとに手を入れなくてよい
const changeListeners = new Set<() => void>();
let suppressNotify = 0;
db.use({
  stack: 'dbcore',
  name: 'changeNotify',
  create: (down) => ({
    ...down,
    table: (name) => {
      const t = down.table(name);
      return {
        ...t,
        mutate: async (req) => {
          const res = await t.mutate(req);
          if (!suppressNotify) queueMicrotask(() => changeListeners.forEach((f) => f()));
          return res;
        },
      };
    },
  }),
});

/** 端末内のデータが書き換わったら呼ばれる。戻り値で登録を解除する */
export function onLocalChange(f: () => void) {
  changeListeners.add(f);
  return () => { changeListeners.delete(f); };
}

/** 同期でドライブの内容を取り込むときなど、変更通知を出さずに書き込む */
export async function withoutChangeNotify<T>(f: () => Promise<T>): Promise<T> {
  suppressNotify++;
  try { return await f(); } finally { suppressNotify--; }
}

/** カードを登録する。同じカードがすでにあれば枚数を足し、内容を最新に更新する */
export async function addCard(card: Omit<Card, 'createdAt' | 'updatedAt' | 'count'>, addCount: number) {
  const now = Date.now();
  await db.transaction('rw', db.cards, async () => {
    const existing = await db.cards.get(card.id);
    if (existing) {
      await db.cards.put({ ...existing, ...card, count: existing.count + addCount, updatedAt: now });
    } else {
      await db.cards.put({ ...card, count: addCount, createdAt: now, updatedAt: now });
    }
  });
}

/** 書き出し用のデータ（exportJson と同じ形のオブジェクト） */
export async function exportData(): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { app: 'duema-collection', version: 2, exportedAt: new Date().toISOString() };
  await db.transaction('r', TABLES.map((t) => db[t]), async () => {
    for (const t of TABLES) out[t] = await db[t].toArray();
  });
  return out;
}

/** 中身の比較用に、データ部分だけを決まった順で文字列にする（書き出し日時などは含めない） */
export function dataFingerprintSource(data: Record<string, unknown>): string {
  return JSON.stringify(TABLES.map((t) => data[t] ?? []));
}

export async function exportJson(): Promise<string> {
  return JSON.stringify(await exportData(), null, 2);
}

export async function importJson(text: string, mode: 'merge' | 'replace'): Promise<number> {
  const data = JSON.parse(text);
  const cards: Card[] = Array.isArray(data) ? data : data.cards;
  if (!Array.isArray(cards)) throw new Error('カードデータが見つかりません');
  await db.transaction('rw', TABLES.map((t) => db[t]), async () => {
    if (mode === 'replace') for (const t of TABLES) await db[t].clear();
    await db.cards.bulkPut(cards);
    for (const t of TABLES.slice(1)) if (!Array.isArray(data) && Array.isArray(data[t])) await (db[t] as typeof db.boxes).bulkPut(data[t]);
  });
  return cards.length;
}
