// デッキの不足計算と「不足分を所持に追加」の計画（shared/deckFill.mjs）の確認。
// 実行: node scripts/check-deck-fill.mjs
import { computeDeckLines, fillTarget, importMessage, ownedByNameOf, planFill } from '../shared/deckFill.mjs';
import { normName } from '../shared/nameSearch.mjs';

let fail = 0;
const check = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  const ok = g === w;
  if (!ok) fail++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}: ${g}${ok ? '' : `（期待 ${w}）`}`);
};
const item = (deckId, cardId, name, count) => ({ id: `${deckId}|${cardId}`, deckId, cardId, name, count });

// 所持枚数（名前ごと、収録違いをまとめる・表記ゆれを吸収・0以下や壊れた枚数は0扱い）
const owned = ownedByNameOf([
  { name: 'ボルシャック・ドラゴン', count: 2 },
  { name: 'ﾎﾞﾙｼｬｯｸ・ドラゴン', count: 1 },
  { name: '壊れた', count: NaN },
  { name: '負', count: -3 },
]);
check('所持: 表記ゆれの収録違いを合算', owned.get(normName('ボルシャック・ドラゴン')), 3);
check('所持: 壊れた枚数は0', owned.get(normName('壊れた')), 0);
check('所持: 負の枚数は0', owned.get(normName('負')), 0);

// 1) 所持2枚・必要4枚 → 不足2、追加2
{
  const decks = [{ id: 'A', name: 'A', built: true }];
  const items = [item('A', 'X#1', 'カードX', 4)];
  const lines = computeDeckLines('A', decks, items, ownedByNameOf([{ name: 'カードX', count: 2 }]));
  check('所持2・必要4 → short', lines[0].short, 2);
  check('所持2・必要4 → 追加計画', planFill(lines), [{ cardId: 'X#1', name: 'カードX', add: 2 }]);
  // 追加後に再計算すると不足0（二重に増やさない）
  const after = computeDeckLines('A', decks, items, ownedByNameOf([{ name: 'カードX', count: 4 }]));
  check('追加後は不足0・計画なし', [after[0].short, planFill(after)], [0, []]);
}

// 2) すでに足りている → 何も追加しない
{
  const lines = computeDeckLines('A', [{ id: 'A', name: 'A', built: true }], [item('A', 'X#1', 'カードX', 3)],
    ownedByNameOf([{ name: 'カードX', count: 5 }]));
  check('所持5・必要3 → 追加なし', planFill(lines), []);
}

// 3) ほかの組んであるデッキで使っている分を差し引く（組みたいデッキの分は差し引かない）
{
  const decks = [
    { id: 'A', name: '新デッキ', built: true },
    { id: 'B', name: '赤単', built: true },
    { id: 'C', name: '構想中', built: false },
  ];
  const items = [
    item('A', 'X#1', 'カードX', 4),
    item('B', 'X#2', 'カードX', 3),
    item('C', 'X#1', 'カードX', 4),
  ];
  const lines = computeDeckLines('A', decks, items, ownedByNameOf([{ name: 'カードX', count: 5 }]));
  const l = lines[0];
  check('他デッキ使用: usedElsewhere は組んであるデッキだけ', l.usedElsewhere, [{ name: '赤単', count: 3 }]);
  check('他デッキ使用: available = 5 - 3', l.available, 2);
  check('他デッキ使用: short = 4 - 2', l.short, 2);
  check('他デッキ使用: 追加2', planFill(lines).map((p) => p.add), [2]);
  // 所持が他デッキ使用より少ない（available が負）→ 必要数まるごと不足
  const neg = computeDeckLines('A', decks, items, ownedByNameOf([{ name: 'カードX', count: 1 }]));
  check('available が負なら必要数ぶん不足', [neg[0].available, neg[0].short], [-2, 4]);
}

// 4) 自分のデッキが組みたい（built=false）でも計算は同じ（自分の分は usedElsewhere に入らない）
{
  const decks = [{ id: 'A', name: 'A', built: false }];
  const lines = computeDeckLines('A', decks, [item('A', 'X#1', 'カードX', 4)], ownedByNameOf([{ name: 'カードX', count: 1 }]));
  check('組みたいデッキ: short はそのまま見える', [lines[0].short, lines[0].usedElsewhere], [3, []]);
}

// 5) 同名の収録違いが複数入っている → 名前ごとにまとめ、追加先は枚数の多い収録違い
{
  const decks = [{ id: 'A', name: 'A', built: true }];
  const items = [item('A', 'X#1', 'カードX', 1), item('A', 'X#2', 'ｶｰﾄﾞX', 3)];
  const lines = computeDeckLines('A', decks, items, ownedByNameOf([{ name: 'カードX', count: 1 }]));
  check('収録違い: 1行にまとまる', lines.length, 1);
  check('収録違い: need=4, short=3', [lines[0].need, lines[0].short], [4, 3]);
  check('収録違い: 追加先は枚数の多い X#2', planFill(lines), [{ cardId: 'X#2', name: 'ｶｰﾄﾞX', add: 3 }]);
  check('fillTarget: 同数なら先のもの', fillTarget([{ cardId: 'a', count: 2 }, { cardId: 'b', count: 2 }]).cardId, 'a');
  check('fillTarget: 空なら null', fillTarget([]), null);
}

// 6) onlyKeys: 貼り付けた名前の行だけ埋め、もともとの不足には触れない
{
  const decks = [{ id: 'A', name: 'A', built: true }];
  const items = [item('A', 'X#1', 'カードX', 4), item('A', 'Y#1', 'カードY', 2)];
  const lines = computeDeckLines('A', decks, items, new Map());
  check('onlyKeys なし: 両方', planFill(lines).map((p) => p.cardId), ['X#1', 'Y#1']);
  check('onlyKeys=カードY: Y だけ', planFill(lines, new Set([normName('カードY')])), [{ cardId: 'Y#1', name: 'カードY', add: 2 }]);
}

// 7) 該当なし行はデッキに入らないので、計画にも出ない（ほかのデッキの項目も混ざらない）
{
  const decks = [{ id: 'A', name: 'A', built: true }, { id: 'B', name: 'B', built: true }];
  const items = [item('A', 'X#1', 'カードX', 2), item('B', 'Z#1', 'カードZ', 4)];
  const lines = computeDeckLines('A', decks, items, new Map());
  check('該当なし: 計画はデッキAの項目だけ', planFill(lines), [{ cardId: 'X#1', name: 'カードX', add: 2 }]);
  check('空のデッキ: 行も計画もなし', [computeDeckLines('Q', decks, items, new Map()).length, planFill([])], [0, []]);
}

// 通知文
check('通知: 所持追加あり', importMessage({ added: 40, ownedAdded: 12 }), '40枚を追加（うち所持に12枚追加）');
check('通知: 所持追加なし', importMessage({ added: 40 }), '40枚を追加');
check('通知: 該当なしあり', importMessage({ added: 38, ownedAdded: 5, missCount: 2 }), '38枚を追加（うち所持に5枚追加） · 2行は該当なし');

console.log(fail === 0 ? 'すべて期待どおり' : `${fail}件が期待と違います`);
process.exit(fail === 0 ? 0 : 1);
