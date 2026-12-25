// 所持枚数の扱い（shared/ownedCount.mjs）の確認。
// 0枚以下になったら所持記録を消す・取り込み時に0枚の記録を除く、の判断をすべて通す。
// 実行: node scripts/check-owned-count.mjs
import { dropEmptyOwned, isOwnedCount, nextOwnedCount, ownedWrite } from '../shared/ownedCount.mjs';

let fail = 0;
const check = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  const ok = g === w;
  if (!ok) fail++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}: ${g}${ok ? '' : `（期待 ${w}）`}`);
};

check('1枚は所持', isOwnedCount(1), true);
check('0枚は所持でない', isOwnedCount(0), false);
check('負の枚数は所持でない', isOwnedCount(-2), false);
check('NaN は所持でない', isOwnedCount(NaN), false);
check('数でない値は所持でない', isOwnedCount('3'), false);
check('undefined は所持でない', isOwnedCount(undefined), false);

check('増やす 2+1', nextOwnedCount(2, 1), 3);
check('減らす 1-1 → 0', nextOwnedCount(1, -1), 0);
check('減らしすぎても0未満にしない', nextOwnedCount(1, -5), 0);
check('記録なし（undefined）+2', nextOwnedCount(undefined, 2), 2);
check('壊れた枚数（NaN）は0扱い', nextOwnedCount(NaN, 1), 1);
check('負の記録は0扱い', nextOwnedCount(-3, 1), 1);
check('増減が NaN なら変えない', nextOwnedCount(2, NaN), 2);

check('書き込み: 3枚 → put', ownedWrite(3), { action: 'put', count: 3 });
check('書き込み: 0枚 → delete', ownedWrite(0), { action: 'delete' });
check('書き込み: -1枚 → delete', ownedWrite(-1), { action: 'delete' });
check('書き込み: 新規で0枚登録（addCard の addCount=0）→ delete（何も作らない）', ownedWrite(nextOwnedCount(undefined, 0)), { action: 'delete' });
check('書き込み: 既存1枚に -1（addCard）→ delete', ownedWrite(nextOwnedCount(1, -1)), { action: 'delete' });

const cards = [
  { id: 'a', count: 2 }, { id: 'b', count: 0 }, { id: 'c', count: -1 }, { id: 'd' }, { id: 'e', count: 1 },
];
const boxItems = [
  { id: 'x|a', cardId: 'a', count: 1 }, { id: 'x|b', cardId: 'b', count: 1 }, { id: 'y|c', cardId: 'c', count: 2 },
];
const r = dropEmptyOwned(cards, boxItems);
check('取り込み: 1枚以上だけ残す', r.cards.map((c) => c.id), ['a', 'e']);
check('取り込み: 除いたid', r.removedIds, ['b', 'c', 'd']);
check('取り込み: 除いたカードは箱からも外す', r.boxItems.map((b) => b.id), ['x|a']);
check('取り込み: 箱データが無ければ undefined のまま', dropEmptyOwned(cards, undefined).boxItems, undefined);
check('取り込み: 0枚が無ければそのまま', dropEmptyOwned([{ id: 'a', count: 1 }], []).removedIds, []);
const twice = dropEmptyOwned(r.cards, r.boxItems);
check('取り込み: 2回かけても同じ（冪等）', [twice.cards.length, twice.boxItems.length, twice.removedIds.length], [2, 1, 0]);

console.log(fail === 0 ? 'すべて期待どおり' : `${fail}件が期待と違います`);
process.exit(fail === 0 ? 0 : 1);
