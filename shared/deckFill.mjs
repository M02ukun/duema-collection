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

/** 不足分を所持に足すときの追加先。デッキ項目のうち枚数がいちばん多い収録違い（同数なら先のもの） */
export function fillTarget(items) {
  let best = null;
  for (const it of items) if (it.count > 0 && (!best || it.count > best.count)) best = it;
  return best;
}

/**
 * 不足分を所持に追加する計画。onlyKeys（normName の集合）を渡すと、その名前の行だけを対象にする
 * （貼り付けで追加した行だけ埋め、もともとあった不足には触れないため）
 */
export function planFill(lines, onlyKeys) {
  const out = [];
  for (const l of lines) {
    if (l.short <= 0) continue;
    if (onlyKeys && !onlyKeys.has(l.key)) continue;
    const t = fillTarget(l.items);
    if (!t) continue;
    out.push({ cardId: t.cardId, name: t.name, add: l.short });
  }
  return out;
}

/** 貼り付け結果の通知文。例:「40枚を追加（うち所持に12枚追加）· 2行は該当なし」 */
export function importMessage({ added, ownedAdded = 0, missCount = 0 }) {
  return `${added}枚を追加${ownedAdded ? `（うち所持に${ownedAdded}枚追加）` : ''}${missCount ? ` · ${missCount}行は該当なし` : ''}`;
}
