import { useLiveQuery } from 'dexie-react-hooks';
import { db } from './db';
import { codeKey, normName, type CardDb, type MasterCard } from './carddb';
import { addCard } from './db';
import { computeDeckLines, ownedByNameOf, planConfirmFill, planConfirmFillDetail, type ConfirmFillDetail } from '../shared/deckFill.mjs';
import { isHashCardId, mergeHashOwned } from '../shared/cardIdMerge.mjs';
import { CIVILIZATIONS, zoneForType, type Box, type BoxItem, type Card, type Deck, type DeckItem, type DeckZone } from './types';

/** 公式カードリストのカードを、所持カードとして1枚追加する */
export async function addMaster(m: MasterCard, n = 1) {
  await addCard(
    {
      id: m.id,
      setCode: m.set,
      number: m.no,
      name: m.name,
      cost: m.cost,
      civilizations: CIVILIZATIONS.filter((c) => m.civ.includes(c)),
      type: m.type,
      race: m.race,
      power: m.power,
      rarity: m.rarity,
      memo: '',
      img: m.img,
    },
    n,
  );
}



/**
 * 「セット#番号」形式のIDで記録された所持カードを公式カードIDへ統合する。
 * 手入力フォームが以前、公式リストにあるカードでもその形式で記録していたため、
 * デッキ項目の公式IDと一致せず絵柄単位の不足計算で未所持扱いになっていた。
 * 同じ公式IDの記録が既にあれば枚数を合算する。統合した件数を返す（無ければ0で何も書かない）。
 */
export async function migrateHashOwnedIds(cardDb: CardDb): Promise<number> {
  const [cards, boxItems, deckItems] = await Promise.all([
    db.cards.toArray(), db.boxItems.toArray(), db.deckItems.toArray(),
  ]);
  if (![...cards, ...boxItems, ...deckItems].some((r) => isHashCardId('cardId' in r ? r.cardId : r.id))) return 0;
  const masterByCode = new Map<string, MasterCard>();
  for (const m of cardDb.list.cards) {
    const k = codeKey(m.set, m.no);
    if (!masterByCode.has(k)) masterByCode.set(k, m);
  }
  const merged = mergeHashOwned(cards, boxItems, deckItems, masterByCode);
  if (!merged.merged.length) return 0;
  await db.transaction('rw', db.cards, db.boxItems, db.deckItems, async () => {
    await db.cards.clear();
    await db.cards.bulkPut(merged.cards);
    await db.boxItems.clear();
    await db.boxItems.bulkPut(merged.boxItems);
    await db.deckItems.clear();
    await db.deckItems.bulkPut(merged.deckItems);
  });
  return merged.merged.length;
}

/** 箱に入れる・出す。入れた枚数が所持枚数を超えたら、所持枚数も増やす（箱に入っている＝持っている） */
export async function changeBoxItem(boxId: string, card: MasterCard | Card, delta: number, syncOwned = true) {
  const id = `${boxId}|${card.id}`;
  const cur = (await db.boxItems.get(id))?.count ?? 0;
  const next = Math.max(0, cur + delta);
  if (next === 0) await db.boxItems.delete(id);
  else await db.boxItems.put({ id, boxId, cardId: card.id, name: card.name, count: next });
  if (delta > 0 && syncOwned) {
    const owned = (await db.cards.get(card.id))?.count ?? 0;
    const placed = (await db.boxItems.where('cardId').equals(card.id).toArray()).reduce((s, b) => s + b.count, 0);
    if (placed > owned) {
      if ('civ' in card) await addMaster(card, placed - owned);
      else {
        // 手入力のカード。所持記録が消えていても作り直す（update だと記録が無いときに何も起きず、箱だけに残ってしまう）
        const { count: _count, createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = card;
        await addCard(rest, placed - owned);
      }
    }
  }
  return next;
}

export async function changeDeckItem(deckId: string, card: { id: string; name: string }, delta: number, zone: DeckZone = 'main') {
  // main は旧データと同じID形式。超次元・GR・特殊はゾーン込みのIDにして、同じカードを別枠にも入れられるようにする
  const id = zone === 'main' ? `${deckId}|${card.id}` : `${deckId}|${zone}|${card.id}`;
  const cur = (await db.deckItems.get(id))?.count ?? 0;
  const next = Math.max(0, cur + delta);
  if (next === 0) await db.deckItems.delete(id);
  else await db.deckItems.put({ id, deckId, cardId: card.id, name: card.name, count: next, zone });
  await db.decks.update(deckId, { updatedAt: Date.now() });
  return next;
}

export async function deleteBox(id: string) {
  await db.transaction('rw', db.boxes, db.boxItems, async () => {
    await db.boxItems.where('boxId').equals(id).delete();
    await db.boxes.delete(id);
  });
}

export async function deleteDeck(id: string) {
  await db.transaction('rw', db.decks, db.deckItems, async () => {
    await db.deckItems.where('deckId').equals(id).delete();
    await db.decks.delete(id);
  });
}

export interface Place {
  kind: 'box' | 'deck';
  id: string;
  name: string;
  count: number;
}

export interface Storage {
  cards: Card[];
  boxes: Box[];
  decks: Deck[];
  boxItems: BoxItem[];
  deckItems: DeckItem[];
  owned: Map<string, number>;
  /** カードごとの置き場所（箱と、組んであるデッキ） */
  placesOf: (cardId: string) => Place[];
  /** 箱にも組んであるデッキにも入っていない枚数 */
  looseOf: (cardId: string) => number;
  /** 名前ごとの所持枚数（イラスト違いをまとめる） */
  ownedByName: Map<string, number>;
  /** 名前ごとの置き場所 */
  placesOfName: (name: string) => Place[];
}

/** 箱・デッキ・所持カードをまとめて読み、置き場所を引けるようにする */
export function useStorage(): Storage | undefined {
  const raw = useLiveQuery(readAll, []);
  if (!raw) return undefined;
  return buildStorage(raw.cards, raw.boxes, raw.decks, raw.boxItems, raw.deckItems);
}

async function readAll() {
  return {
    cards: await db.cards.toArray(),
    boxes: await db.boxes.orderBy('createdAt').toArray(),
    decks: (await db.decks.orderBy('updatedAt').reverse().toArray()),
    boxItems: await db.boxItems.toArray(),
    deckItems: await db.deckItems.toArray(),
  };
}

/** いまのデータベースの中身で Storage を作る（書き込み直後に、画面の再描画を待たずに計算したいとき） */
export async function loadStorage(): Promise<Storage> {
  const raw = await readAll();
  return buildStorage(raw.cards, raw.boxes, raw.decks, raw.boxItems, raw.deckItems);
}

function buildStorage(cards: Card[], boxes: Box[], decks: Deck[], boxItems: BoxItem[], deckItems: DeckItem[]): Storage {
  const owned = new Map(cards.map((c) => [c.id, c.count]));
  const ownedByName = ownedByNameOf(cards);
  const boxName = new Map(boxes.map((b) => [b.id, b.name]));
  const builtDeck = new Map(decks.filter((d) => d.built).map((d) => [d.id, d.name]));
  const byCard = new Map<string, Place[]>();
  const byName = new Map<string, Place[]>();
  const push = (m: Map<string, Place[]>, k: string, p: Place) => {
    const arr = m.get(k) ?? [];
    const same = arr.find((x) => x.kind === p.kind && x.id === p.id);
    if (same) same.count += p.count;
    else arr.push({ ...p });
    m.set(k, arr);
  };
  for (const it of boxItems) {
    const name = boxName.get(it.boxId);
    if (name == null) continue;
    const p: Place = { kind: 'box', id: it.boxId, name, count: it.count };
    push(byCard, it.cardId, p);
    push(byName, normName(it.name), p);
  }
  // 組んであるデッキは、実際に持っている枚数の分だけ置き場所として数える（足りない分は数えない）
  const remaining = new Map(owned);
  for (const it of boxItems) remaining.set(it.cardId, (remaining.get(it.cardId) ?? 0) - it.count);
  for (const it of deckItems) {
    const name = builtDeck.get(it.deckId);
    if (name == null) continue;
    const have = Math.max(0, Math.min(it.count, remaining.get(it.cardId) ?? 0));
    if (!have) continue;
    remaining.set(it.cardId, (remaining.get(it.cardId) ?? 0) - have);
    const p: Place = { kind: 'deck', id: it.deckId, name, count: have };
    push(byCard, it.cardId, p);
    push(byName, normName(it.name), p);
  }
  return {
    cards, boxes, decks, boxItems, deckItems, owned, ownedByName,
    placesOf: (id) => byCard.get(id) ?? [],
    looseOf: (id) => (owned.get(id) ?? 0) - (byCard.get(id) ?? []).reduce((s, p) => s + p.count, 0),
    placesOfName: (name) => byName.get(normName(name)) ?? [],
  };
}

export function placeLabel(p: Place) {
  return `${p.name} ${p.count}枚`;
}

/** デッキの不足を名前ごとに計算する（計算本体は shared/deckFill.mjs） */
export interface DeckLine {
  /** normName した名前 */
  key: string;
  name: string;
  items: DeckItem[];
  need: number;
  owned: number;
  /** ほかの組んであるデッキで使っている枚数 */
  usedElsewhere: { name: string; count: number }[];
  available: number;
  short: number;
  boxes: Place[];
}

export function deckLines(deck: Deck, st: Storage): DeckLine[] {
  return computeDeckLines(deck.id, st.decks, st.deckItems, st.ownedByName).map((l) => ({
    ...l,
    boxes: st.placesOfName(l.name).filter((p) => p.kind === 'box'),
  }));
}

/**
 * 「デッキ登録」を押した時点で所持へ追加される枚数（収録違い単位の不足の合計）。
 * カードを選んだ瞬間には所持へ入れないので、確定前なら押し間違いを直せる。
 */
export function deckPendingFillCount(deckId: string, st: Storage, allNew = false): number {
  return planConfirmFill({ deckId, decks: st.decks, deckItems: st.deckItems, cards: st.cards }, allNew)
    .reduce((sum, p) => sum + p.add, 0);
}

/**
 * 「所持未登録○枚」の内訳。収録違いごとに、デッキ枚数・その絵柄の所持・不足と、
 * 通常時／全て新規登録扱いそれぞれの追加枚数を返す（追加0の項目も含む）。
 */
export type PendingFillLine = ConfirmFillDetail;
export function deckPendingFillDetail(deckId: string, st: Storage, allNew = false): PendingFillLine[] {
  return planConfirmFillDetail({ deckId, decks: st.decks, deckItems: st.deckItems, cards: st.cards }, allNew);
}

/**
 * デッキ登録の確定。組んであるデッキについて、不足分（収録違い単位）を
 * デッキで選んだ絵柄そのものとして所持に追加し、所持登録済み（ownedRegistered）にする。
 * 「組みたい」デッキはまだ実物が無いので何もしない（所持済みにしない）。
 * allNew（全て新規登録扱い）は所持未登録のデッキでだけ効き、既存所持分を差し引かず全枚数を追加する。
 * 追加した枚数を返す。
 * 書き込み直後のデータベースから計算し直すので、画面の st が古くても二重に足さない。
 */
export async function confirmDeck(deckId: string, cardDb: CardDb | null, allNew = false): Promise<number> {
  // 「セット#番号」形式の旧記録が残っていたら、先に公式IDへ統合してから不足を計算する
  if (cardDb) await migrateHashOwnedIds(cardDb);
  const st = await loadStorage();
  const deck = st.decks.find((d) => d.id === deckId);
  if (!deck?.built) return 0;
  let added = 0;
  for (const p of planConfirmFill({ deckId, decks: st.decks, deckItems: st.deckItems, cards: st.cards }, allNew)) {
    const own = st.cards.find((c) => c.id === p.cardId);
    const m = cardDb?.byId.get(p.cardId);
    if (m) await addMaster(m, p.add);
    else if (own) {
      // 手入力のカード。いまの記録をそのまま使って枚数だけ増やす
      const { count: _count, createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = own;
      await addCard(rest, p.add);
    } else await addMaster(resolveCard(p.cardId, cardDb, st, p.name), p.add);
    added += p.add;
  }
  await db.decks.update(deckId, { ownedRegistered: true, updatedAt: Date.now() });
  return added;
}

/** 名前からカードを選ぶ。持っている収録違いがあればそれ（枚数の多い順）、無ければ公式リストの代表 */
export function pickCardByName(name: string, cardDb: CardDb | null, st: Storage): { id: string; name: string } | null {
  const n = normName(name);
  const ownedCards = st.cards.filter((c) => normName(c.name) === n && c.count > 0).sort((a, b) => b.count - a.count);
  if (ownedCards[0]) return ownedCards[0];
  if (!cardDb) return null;
  // sameName は表記ゆれ（半角/全角など）を吸収して引く
  const official = cardDb.sameName(name)[0];
  if (official) return official;
  // ツインパクトの片面の名前だけ書かれている場合。
  // byName のキーは正規化済みで「 / 」が消えているので、収録違いの名前（どの表記でも）を面ごとに分けて比べる
  for (const same of cardDb.byName.values()) {
    if (same.some((c) => c.name.includes(' / ') && c.name.split(' / ').some((p) => normName(p) === n))) return same[0];
  }
  return null;
}

/**
 * 貼り付けたデッキリストをデッキに入れる。所持は増やさない（収録違いが分からないため。不足はデッキ画面に残る）。
 * 見つからなかった行は「枚数 名前」の形で unmatched に返す（黙って落とさない）
 */
export async function importDeckText(deckId: string, text: string, cardDb: CardDb | null, st: Storage) {
  const unmatched: string[] = [];
  let added = 0;
  for (const r of parseDeckText(text)) {
    const c = pickCardByName(r.name, cardDb, st);
    if (!c) { unmatched.push(`${r.count} ${r.name}`); continue; }
    // 超次元・GR・特殊（零龍・ドルマゲドン等）はタイプで自動振り分けする
    const zone = zoneForType(resolveCard(c.id, cardDb, st, c.name).type);
    // 持っている収録違いが複数あれば、持っている枚数に合わせて振り分ける
    const n = normName(c.name);
    let left = r.count;
    for (const o of st.cards.filter((x) => normName(x.name) === n && x.count > 0).sort((a, b) => b.count - a.count)) {
      const k = Math.min(left, o.count);
      if (k > 0) { await changeDeckItem(deckId, o, k, zone); left -= k; }
    }
    if (left > 0) await changeDeckItem(deckId, c, left, zone);
    added += r.count;
  }
  return { added, unmatched };
}

/** 「4 ボルシャック・ドラゴン」「ボルシャック・ドラゴン ×4」のような行を読む */
export function parseDeckText(text: string): { name: string; count: number }[] {
  const out: { name: string; count: number }[] = [];
  for (let line of text.split(/\r?\n/)) {
    line = line.normalize('NFKC').trim();
    if (!line || /^[#＃【\[]/.test(line)) continue;
    let m = line.match(/^(\d{1,2})\s*(?:[x×*枚]\s*)?(.+)$/i);
    if (m) { out.push({ name: m[2].trim(), count: Number(m[1]) }); continue; }
    m = line.match(/^(.+?)\s*[x×*]\s*(\d{1,2})\s*(?:枚)?$/i) ?? line.match(/^(.+?)\s+(\d{1,2})\s*枚?$/);
    if (m) { out.push({ name: m[1].trim(), count: Number(m[2]) }); continue; }
    out.push({ name: line, count: 1 });
  }
  return out;
}

/** カードIDから表示用のカード情報を引く。公式リストに無い手入力カードは所持カードから作る */
export function resolveCard(id: string, cardDb: CardDb | null, st: Storage, name = ''): MasterCard {
  const m = cardDb?.byId.get(id);
  if (m) return m;
  const c = st.cards.find((x) => x.id === id);
  // 「セット#番号」形式の旧IDは、公式リストで引ければ公式カードとして扱う
  if (cardDb && isHashCardId(id)) {
    const [set, ...rest] = id.split('#');
    const official = cardDb.findByCode(c?.setCode || set, c?.number || rest.join('#'))[0];
    if (official) return official;
  }
  return {
    id, p: '', set: c?.setCode ?? '', no: c?.number ?? '', name: c?.name ?? name, cost: c?.cost ?? null,
    civ: c?.civilizations ?? [], type: c?.type ?? '', race: c?.race ?? '', power: c?.power ?? null, rarity: c?.rarity ?? '', img: c?.img,
  } as MasterCard;
}
