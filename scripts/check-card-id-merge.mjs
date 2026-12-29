// 「セット#番号」形式の所持記録IDを公式IDへ統合する処理（shared/cardIdMerge.mjs）の確認。
// 実行: node scripts/check-card-id-merge.mjs [エクスポートJSONのパス]
// エクスポートを渡すと、その実データでも統合前後の「所持未登録」枚数を確かめる。
import { readFileSync } from 'node:fs';
import { codeKey } from '../shared/cardCode.mjs';
import { isHashCardId, mergeHashOwned } from '../shared/cardIdMerge.mjs';
import { planConfirmFill } from '../shared/deckFill.mjs';

let fail = 0;
const check = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  const ok = g === w;
  if (!ok) fail++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}: ${g}${ok ? '' : `（期待 ${w}）`}`);
};

const masterByCode = new Map([
  [codeKey('DM24BD6', '29/60'), { id: 'dm24bd6-029', set: 'DM24BD6', no: '29/60', img: 'dm24bd6-029a.jpg' }],
  [codeKey('DM26EX1', 'N17/N25'), { id: 'dm26ex1-N017', set: 'DM26EX1', no: 'N17/N25', img: 'dm26ex1-N017.jpg' }],
]);

// ハッシュ形式だけの記録は公式IDに改名され、枚数はそのまま
{
  const r = mergeHashOwned(
    [{ id: 'DM24BD6#29/60', setCode: 'DM24BD6', number: '29/60', name: 'コットン', count: 4, memo: '', createdAt: 1, updatedAt: 2 }],
    [{ id: 'box1|DM24BD6#29/60', boxId: 'box1', cardId: 'DM24BD6#29/60', name: 'コットン', count: 4 }],
    [{ id: 'deck1|dm24bd6-029', deckId: 'deck1', cardId: 'dm24bd6-029', name: 'コットン', count: 4 }],
    masterByCode,
  );
  check('改名: 公式IDになる', r.cards.map((c) => [c.id, c.count, c.img]), [['dm24bd6-029', 4, 'dm24bd6-029a.jpg']]);
  check('改名: 箱の cardId も寄る', r.boxItems.map((b) => [b.id, b.cardId]), [['box1|dm24bd6-029', 'dm24bd6-029']]);
  check('改名: 統合一覧', r.merged, [{ from: 'DM24BD6#29/60', to: 'dm24bd6-029', count: 4 }]);
}

// 公式IDの記録が既にあれば枚数を合算する（箱・デッキ項目の重複も合算）
{
  const r = mergeHashOwned(
    [
      { id: 'dm26ex1-N017', setCode: 'DM26EX1', number: 'N17/N25', name: 'ラビィ', count: 1, memo: '', createdAt: 5, updatedAt: 6 },
      { id: 'DM26EX1#N17/N25', setCode: 'DM26EX1', number: 'N17/N25', name: 'ラビィ', count: 4, memo: 'デッキ用', createdAt: 1, updatedAt: 9 },
    ],
    [
      { id: 'box1|dm26ex1-N017', boxId: 'box1', cardId: 'dm26ex1-N017', name: 'ラビィ', count: 1 },
      { id: 'box1|DM26EX1#N17/N25', boxId: 'box1', cardId: 'DM26EX1#N17/N25', name: 'ラビィ', count: 4 },
    ],
    [],
    masterByCode,
  );
  check('合算: 1件にまとまり枚数が足される', r.cards.map((c) => [c.id, c.count, c.memo, c.createdAt, c.updatedAt]),
    [['dm26ex1-N017', 5, 'デッキ用', 1, 9]]);
  check('合算: 箱も1件にまとまる', r.boxItems.map((b) => [b.id, b.count]), [['box1|dm26ex1-N017', 5]]);
}

// 公式リストで引けないハッシュ形式・manual: はそのまま残す
{
  const r = mergeHashOwned(
    [
      { id: 'DM99XX9#1/1', setCode: 'DM99XX9', number: '1/1', name: '謎', count: 2 },
      { id: 'manual:手入力', setCode: '', number: '', name: '手入力', count: 1 },
    ],
    [], [], masterByCode,
  );
  check('引けないものは残す', [r.cards.map((c) => c.id), r.merged], [['DM99XX9#1/1', 'manual:手入力'], []]);
}

// 実データ（エクスポート）での確認: 統合で総枚数が変わらず、ハッシュ形式が消え、
// 組んであるデッキの「所持未登録」が正しくなること
const exportPath = process.argv[2];
if (exportPath) {
  const data = JSON.parse(readFileSync(exportPath, 'utf8'));
  const master = JSON.parse(readFileSync(new URL('../public/data/cards.json', import.meta.url), 'utf8'));
  const byCode = new Map();
  for (const m of master.cards) {
    const k = codeKey(m.set, m.no);
    if (!byCode.has(k)) byCode.set(k, m);
  }
  const before = data.cards.reduce((s, c) => s + c.count, 0);
  const r = mergeHashOwned(data.cards, data.boxItems ?? [], data.deckItems ?? [], byCode);
  const after = r.cards.reduce((s, c) => s + c.count, 0);
  console.log(`実データ: 所持 ${data.cards.length}件/${before}枚 → ${r.cards.length}件/${after}枚、統合 ${r.merged.length}件`);
  for (const m of r.merged) console.log(`  ${m.from} → ${m.to}（${m.count}枚）`);
  check('実データ: 総枚数は変わらない', after, before);
  check('実データ: ハッシュ形式IDが残らない', r.cards.filter((c) => isHashCardId(c.id)).length, 0);
  for (const deck of data.decks ?? []) {
    const pend = (cards, deckItems) => planConfirmFill(
      { deckId: deck.id, decks: data.decks, deckItems, cards }).reduce((s, p) => s + p.add, 0);
    console.log(`  デッキ「${deck.name}」所持未登録: 統合前 ${pend(data.cards, data.deckItems ?? [])}枚 → 統合後 ${pend(r.cards, r.deckItems)}枚`);
  }
}

console.log(fail === 0 ? 'すべて期待どおり' : `${fail}件が期待と違います`);
process.exit(fail === 0 ? 0 : 1);
