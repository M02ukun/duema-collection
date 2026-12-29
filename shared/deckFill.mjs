// デッキの不足計算と「不足分を所持に追加」の計画。アプリ（src/storage.ts）と Node の検証スクリプトで同じ計算を使う。
// 実行時の検証: node scripts/check-deck-fill.mjs
import { normName } from './nameSearch.mjs';

/** 所持カードから、名前（normName）ごとの所持枚数を数える。収録違いをまとめる */
export function ownedByNameOf(cards) {
  const m = new Map();
  for (const c of cards) {
    const k = normName(c.name);
    m.set(k, (m.get(k) ?? 0) + Math.max(0, Number.isFinite(c.count) ? c.count : 0));
  }
  return m;
}

/**
 * デッキの不足を名前ごとに計算する。
 * available = 所持 − ほかの「組んである」デッキで使っている枚数。short = need − max(0, available)。
 * 自分のデッキが組んであるかどうかは計算に影響しない（自分の分は usedElsewhere に入らない）
 */
export function computeDeckLines(deckId, decks, deckItems, ownedByName) {
  const groups = new Map();
  for (const it of deckItems) {
    if (it.deckId !== deckId) continue;
    const k = normName(it.name);
    const arr = groups.get(k) ?? [];
    arr.push(it);
    groups.set(k, arr);
  }
  const deckById = new Map(decks.map((d) => [d.id, d]));
  return [...groups.entries()].map(([key, items]) => {
    const need = items.reduce((s, i) => s + i.count, 0);
    const owned = ownedByName.get(key) ?? 0;
    const used = new Map();
    for (const i of deckItems) {
      if (i.deckId === deckId || normName(i.name) !== key) continue;
      const d = deckById.get(i.deckId);
      if (d?.built) used.set(d.name, (used.get(d.name) ?? 0) + i.count);
    }
    const usedElsewhere = [...used.entries()].map(([name, count]) => ({ name, count }));
    const available = owned - usedElsewhere.reduce((s, u) => s + u.count, 0);
    return { key, name: items[0].name, items, need, owned, usedElsewhere, available, short: Math.max(0, need - Math.max(0, available)) };
  });
}

/**
 * 収録違い（cardId）単位の不足。need = このデッキでのその cardId の枚数、
 * usedElsewhere = ほかの「組んである」デッキでのその cardId の枚数（組みたいデッキの分は差し引かない）、
 * owned = その cardId の所持枚数。short = max(0, need + usedElsewhere − owned)。
 * 別の収録違い（同名の別絵柄）の所持・使用は数えない
 */
export function cardShortage({ deckId, decks, deckItems, cards }, cardId) {
  const built = new Set(decks.filter((d) => d.built).map((d) => d.id));
  let need = 0, usedElsewhere = 0, owned = 0;
  for (const i of deckItems) {
    if (i.cardId !== cardId) continue;
    if (i.deckId === deckId) need += i.count;
    else if (built.has(i.deckId)) usedElsewhere += i.count;
  }
  for (const c of cards) if (c.id === cardId) owned += Math.max(0, Number.isFinite(c.count) ? c.count : 0);
  return { need, usedElsewhere, owned, short: Math.max(0, need + usedElsewhere - owned) };
}

/**
 * 「デッキ登録」を押した時点で、不足分を所持に追加する計画。
 * カードを選んだ瞬間には所持へ入れず、確定時にまとめて足す（押し間違えても確定前なら直せる）。
 * 不足は収録違い（cardId）単位（cardShortage）で、デッキで選んだ絵柄そのものに追加する。
 * 同名の別絵柄を持っていても、選んだ絵柄が足りなければその絵柄を足す。
 * data は確定時点の { deckId, decks, deckItems, cards }
 * 「組みたい」デッキ（built=false）はまだ実物パーツが無いので、所持へは一切追加しない。
 * allNew=true（全て新規登録扱い）は、組んであるデッキを初めて所持登録するときだけ効く:
 * 既存所持分を差し引かず、デッキに入れた枚数分すべてを追加する。ストレージ分だけ登録済みで、
 * デッキの中身は未登録の実物、という場合に使う。
 * 所持登録済み（ownedRegistered=true）のデッキでは allNew は効かず、不足分のみ追加する
 * （二重登録の防止は built ではなく ownedRegistered で管理する）。
 */
export function planConfirmFill(data, allNew = false) {
  const deck = data.decks.find((d) => d.id === data.deckId);
  if (!deck?.built) return [];
  const useAllNew = allNew && !deck.ownedRegistered;
  // 同じ収録違いが複数ゾーン（メイン／超次元／GR）に入っていても、所持追加は合算して1件にする
  const byCard = new Map();
  for (const i of data.deckItems) {
    if (i.deckId !== data.deckId) continue;
    const e = byCard.get(i.cardId) ?? { cardId: i.cardId, name: i.name, count: 0 };
    e.count += i.count;
    byCard.set(i.cardId, e);
  }
  const out = [];
  for (const e of byCard.values()) {
    const add = useAllNew ? e.count : cardShortage(data, e.cardId).short;
    if (add > 0) out.push({ cardId: e.cardId, name: e.name, add });
  }
  return out;
}

/**
 * 「所持未登録○枚」の内訳。デッキの項目（収録違い）ごとに、
 * デッキ枚数 need・その絵柄の所持 owned・他デッキ使用 usedElsewhere・絵柄単位の不足 short と、
 * 通常時（不足分のみ）の追加 addNormal、全て新規登録扱いの追加 addAllNew、
 * いまの選択（allNew）での追加 add を返す。追加が0の項目も含む
 * （「全て新規のチェックを外すと何が減るのか」を出すため）。
 * 組みたいデッキでは add / addNormal / addAllNew はすべて0（不足 short はそのまま見せる）。
 */
export function planConfirmFillDetail(data, allNew = false) {
  const deck = data.decks.find((d) => d.id === data.deckId);
  const canAllNew = !!deck?.built && !deck.ownedRegistered;
  // 同じ収録違いが複数ゾーンに入っていても1行にまとめ、入っているゾーンを zones に出す
  const byCard = new Map();
  for (const i of data.deckItems) {
    if (i.deckId !== data.deckId) continue;
    const e = byCard.get(i.cardId) ?? { cardId: i.cardId, name: i.name, zones: [] };
    const z = i.zone ?? 'main';
    if (!e.zones.includes(z)) e.zones.push(z);
    byCard.set(i.cardId, e);
  }
  const out = [];
  for (const e of byCard.values()) {
    const { need, usedElsewhere, owned, short } = cardShortage(data, e.cardId);
    const addNormal = deck?.built ? short : 0;
    const addAllNew = canAllNew ? need : addNormal;
    out.push({
      cardId: e.cardId, name: e.name, zones: e.zones, need, owned, usedElsewhere, short,
      addNormal, addAllNew, add: allNew && canAllNew ? addAllNew : addNormal,
    });
  }
  return out;
}

/** 貼り付け結果の通知文。例:「40枚を追加 · 2行は該当なし」 */
export function importMessage({ added, missCount = 0 }) {
  return `${added}枚を追加${missCount ? ` · ${missCount}行は該当なし` : ''}`;
}
