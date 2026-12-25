import Dexie, { type EntityTable } from 'dexie';
import type { Box, BoxItem, Card, Deck, DeckItem } from './types';
import { dropEmptyOwned, nextOwnedCount, ownedWrite } from '../shared/ownedCount.mjs';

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

/**
 * 所持記録を消す。箱に入っている＝持っている、なので箱（boxItems）からも外す。
 * デッキ（deckItems）は「組みたいカードのリスト」なので残す（不足計算では所持0として扱われる）。
 * cards と boxItems を含むトランザクションの中で呼ぶこと
 */
async function removeOwned(ids: string[]) {
  if (!ids.length) return;
  await db.cards.bulkDelete(ids);
  await db.boxItems.where('cardId').anyOf(ids).delete();
}

/** 所持枚数が0以下の記録のid（count の索引だけを引くので、件数が多くても速い） */
export function emptyOwnedIds(): Promise<string[]> {
  return db.cards.where('count').belowOrEqual(0).primaryKeys();
}

/** 所持枚数が0以下の記録を消す（起動時の掃除用。何度呼んでもよい）。消した件数を返す */
export async function purgeEmptyOwned(): Promise<number> {
  return db.transaction('rw', db.cards, db.boxItems, async () => {
    const ids = await emptyOwnedIds();
    await removeOwned(ids);
    return ids.length;
  });
}

/**
 * カードを登録する。同じカードがすでにあれば枚数を足し、内容を最新に更新する。
 * 足した結果が0枚以下なら所持記録を消す（新しいカードなら何も登録しない）
 */
export async function addCard(card: Omit<Card, 'createdAt' | 'updatedAt' | 'count'>, addCount: number) {
  const now = Date.now();
  await db.transaction('rw', db.cards, db.boxItems, async () => {
    const existing = await db.cards.get(card.id);
    const w = ownedWrite(nextOwnedCount(existing?.count, addCount));
    if (w.action === 'delete') {
      if (existing) await removeOwned([card.id]);
    } else if (existing) {
      await db.cards.put({ ...existing, ...card, count: w.count, updatedAt: now });
    } else {
      await db.cards.put({ ...card, count: w.count, createdAt: now, updatedAt: now });
    }
  });
}

/**
 * 登録済みのカードの所持枚数を増減する。0枚になったら所持記録を消す。
 * 記録の無いカードには何もしない（新しく持つときは addCard / addMaster）。増減後の枚数を返す
 */
export async function changeOwnedCount(id: string, delta: number): Promise<number> {
  return db.transaction('rw', db.cards, db.boxItems, async () => {
    const existing = await db.cards.get(id);
    if (!existing) return 0;
    const w = ownedWrite(nextOwnedCount(existing.count, delta));
    if (w.action === 'delete') {
      await removeOwned([id]);
      return 0;
    }
    await db.cards.update(id, { count: w.count, updatedAt: Date.now() });
    return w.count;
  });
}

/**
 * カードの所持記録を書き込む（編集フォームの保存用。更新日時はここで付ける）。枚数が0以下なら記録を消す。
 * replaceId を渡すと、そのidの記録を置き換える（パック記号・番号を直してidが変わったとき）
 */
export async function putOwnedCard(card: Omit<Card, 'updatedAt'>, replaceId?: string) {
  await db.transaction('rw', db.cards, db.boxItems, async () => {
    if (replaceId != null && replaceId !== card.id) await db.cards.delete(replaceId);
    const w = ownedWrite(card.count);
    if (w.action === 'delete') await removeOwned([card.id, ...(replaceId != null && replaceId !== card.id ? [replaceId] : [])]);
    else await db.cards.put({ ...card, count: w.count, updatedAt: Date.now() });
  });
}

/** 所持記録を消す（一覧の「このカードを削除」）。箱からも外す */
export async function deleteOwnedCard(id: string) {
  await db.transaction('rw', db.cards, db.boxItems, () => removeOwned([id]));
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
  const rawCards: Card[] = Array.isArray(data) ? data : data.cards;
  if (!Array.isArray(rawCards)) throw new Error('カードデータが見つかりません');
  // 所持枚数0以下のカードは取り込まない（箱からも外す）。merge で端末側に同じカードがあれば、それも消す
  const rawBoxItems = !Array.isArray(data) && Array.isArray(data.boxItems) ? (data.boxItems as BoxItem[]) : undefined;
  const { cards, boxItems, removedIds } = dropEmptyOwned(rawCards, rawBoxItems);
  await db.transaction('rw', TABLES.map((t) => db[t]), async () => {
    if (mode === 'replace') for (const t of TABLES) await db[t].clear();
    await db.cards.bulkPut(cards);
    for (const t of TABLES.slice(1)) {
      const rows = t === 'boxItems' ? boxItems : !Array.isArray(data) && Array.isArray(data[t]) ? data[t] : undefined;
      if (rows) await (db[t] as typeof db.boxes).bulkPut(rows);
    }
    // 端末側に残っていた0枚の記録も、ついでに掃除する
    await removeOwned([...new Set([...removedIds, ...(await emptyOwnedIds())])]);
  });
  return cards.length;
}
