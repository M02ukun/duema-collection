// 同名カード（再録・別イラスト）のまとめ方。アプリ（src/carddb.ts）と Node の検証スクリプトで同じ計算を使う。
//
// 公式カードリストは刷によって表記がゆれる（大邪眼B・ロマノフ / 大邪眼Ｂ・ロマノフ、
// ミラダンテⅫ / XII、<ターボ.鬼> / ＜ターボ.鬼＞、エリカッチュ。/ エリカッチュ など）。
// 名前の文字列そのままでまとめると、同じカードの刷が別の名前に分かれて同名の刷一覧に出てこないため、
// normName（shared/nameSearch.mjs）が同じ名前を同じカードとしてまとめる。

import { normName } from './nameSearch.mjs';

/** 同名としてまとめるときのキー。normName が空になる名前（記号だけ等）はそのままの文字列を使う */
export function nameKey(name) {
  return normName(name) || name;
}

/**
 * カードを同名ごとにまとめた索引を作る。
 * byKey: nameKey → その名前のカード（cards の並び順のまま。cards.json は新しい刷が先）
 * displayOf: nameKey → 表示に使う代表の表記
 *
 * 代表の表記は、そのグループでいちばん刷数の多い表記にする（多くの刷で使われている表記が
 * いちばん見慣れているはずなので）。同数なら cards の並びで先に出る表記（＝新しい刷の表記）。
 */
export function buildNameIndex(cards) {
  const byKey = new Map();
  const spellings = new Map();
  for (const c of cards) {
    const k = nameKey(c.name);
    const arr = byKey.get(k);
    if (arr) arr.push(c);
    else byKey.set(k, [c]);
    let s = spellings.get(k);
    if (!s) spellings.set(k, (s = new Map()));
    s.set(c.name, (s.get(c.name) ?? 0) + 1);
  }
  const displayOf = new Map();
  for (const [k, s] of spellings) {
    let best = '';
    let bestN = -1;
    // Map は最初に入れた順に回るので、同数なら先に出た表記が残る
    for (const [name, n] of s) if (n > bestN) { best = name; bestN = n; }
    displayOf.set(k, best);
  }
  return { byKey, displayOf };
}

/**
 * カードを名前ごとにまとめ、それぞれに同名の別イラスト（表記ゆれの収録違いも含む）を全部くっつける。
 * グループ内の並びは公式リスト順（index.byKey の順）で固定する。入力カード（検索で当たった
 * 収録違いや、押して選んだ収録違い）を先頭へ移動させない。押した後に並びが変わると、
 * 次に押そうとした位置に別のカードが来て誤登録の原因になるため。
 * cards に入っているカードの id は first に入れて、強調表示にだけ使う。
 * グループの name は代表の表記。
 */
export function groupCardsByName(index, cards, maxGroups = 30) {
  const groups = new Map();
  for (const c of cards) {
    const k = nameKey(c.name);
    let g = groups.get(k);
    if (!g) {
      if (groups.size >= maxGroups) continue;
      g = { name: index.displayOf.get(k) ?? c.name, cards: [...(index.byKey.get(k) ?? [])], first: new Set() };
      groups.set(k, g);
    }
    g.first.add(c.id);
  }
  return [...groups.values()];
}
