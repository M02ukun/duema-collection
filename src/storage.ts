import { useLiveQuery } from 'dexie-react-hooks';
import { db } from './db';
import { normName, type CardDb, type MasterCard } from './carddb';
import { addCard } from './db';
import { computeDeckLines, ownedByNameOf, planFill, planPickFill } from '../shared/deckFill.mjs';
import { CIVILIZATIONS, type Box, type BoxItem, type Card, type Deck, type DeckItem } from './types';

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

export async function changeDeckItem(deckId: string, card: { id: string; name: string }, delta: number) {
  const id = `${deckId}|${card.id}`;
  const cur = (await db.deckItems.get(id))?.count ?? 0;
  const next = Math.max(0, cur + delta);
  if (next === 0) await db.deckItems.delete(id);
  else await db.deckItems.put({ id, deckId, cardId: card.id, name: card.name, count: next });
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

type FillPlan = { cardId: string; name: string; add: number }[];

/**
 * デッキの不足分を所持に追加する（組んであるデッキ＝実物を持っている前提）。
 * 不足は deckLines の short と同じ考え方（ほかの組んであるデッキで使っている分を差し引く）。
 * plan で追加先と枚数を決める（行と書き込み直後の st を受け取る）。既定は planFill（名前ごとに、いちばん枚数の多い収録違いへ）。
 * 書き込み直後のデータベースから計算し直すので、画面の st が古くても二重に足さない。追加した枚数を返す
 */
export async function fillDeckShortage(
  deckId: string, cardDb: CardDb | null, plan: (lines: DeckLine[], st: Storage) => FillPlan = (lines) => planFill(lines),
): Promise<number> {
  const st = await loadStorage();
  const deck = st.decks.find((d) => d.id === deckId);
  if (!deck) return 0;
  let added = 0;
  for (const p of plan(deckLines(deck, st), st)) {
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
  return added;
}

/**
 * デッキのカードを増減する。組んであるデッキに入れた（delta > 0）とき、選んだ収録違い（cardId）の所持が足りなければ、
 * 足りない分（最大 delta 枚）をその収録違いとして所持に追加する。同名の別絵柄の所持では埋めない。減らしても所持は減らさない。
 * 所持に追加した枚数を返す
 */
export async function changeDeckItemAutoFill(deck: Deck, card: { id: string; name: string }, delta: number, cardDb: CardDb | null): Promise<number> {
  await changeDeckItem(deck.id, card, delta);
  if (!deck.built || delta <= 0) return 0;
  return fillDeckShortage(deck.id, cardDb, (_lines, st) =>
    planPickFill({ deckId: deck.id, decks: st.decks, deckItems: st.deckItems, cards: st.cards }, card, delta));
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
    // 持っている収録違いが複数あれば、持っている枚数に合わせて振り分ける
    const n = normName(c.name);
    let left = r.count;
    for (const o of st.cards.filter((x) => normName(x.name) === n && x.count > 0).sort((a, b) => b.count - a.count)) {
      const k = Math.min(left, o.count);
      if (k > 0) { await changeDeckItem(deckId, o, k); left -= k; }
    }
    if (left > 0) await changeDeckItem(deckId, c, left);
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
  return {
    id, p: '', set: c?.setCode ?? '', no: c?.number ?? '', name: c?.name ?? name, cost: c?.cost ?? null,
    civ: c?.civilizations ?? [], type: c?.type ?? '', race: c?.race ?? '', power: c?.power ?? null, rarity: c?.rarity ?? '', img: c?.img,
  } as MasterCard;
}
