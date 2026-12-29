// デッキの不足計算と「不足分を所持に追加」の計画（shared/deckFill.mjs）の確認。
// 実行: node scripts/check-deck-fill.mjs
import { cardShortage, computeDeckLines, importMessage, ownedByNameOf, planConfirmFill, planConfirmFillDetail } from '../shared/deckFill.mjs';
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
  check('所持2・必要4 → 確定時の追加計画', planConfirmFill({ deckId: 'A', decks, deckItems: items, cards: [{ id: 'X#1', count: 2 }] }),
    [{ cardId: 'X#1', name: 'カードX', add: 2 }]);
  // 追加後に再計算すると不足0（二重に増やさない）
  const after = computeDeckLines('A', decks, items, ownedByNameOf([{ name: 'カードX', count: 4 }]));
  check('追加後は不足0・計画なし', [after[0].short,
    planConfirmFill({ deckId: 'A', decks, deckItems: items, cards: [{ id: 'X#1', count: 4 }] })], [0, []]);
}

// 2) すでに足りている → 何も追加しない
{
  check('所持5・必要3 → 追加なし',
    planConfirmFill({ deckId: 'A', decks: [{ id: 'A', name: 'A', built: true }], deckItems: [item('A', 'X#1', 'カードX', 3)], cards: [{ id: 'X#1', count: 5 }] }), []);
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
  // 確定時計画は収録違い単位: X#1 は必要4 + 他デッキ（Bは X#2 なので数えない）0 − 所持5 = 不足0
  check('他デッキ使用（別絵柄）: 確定時追加なし',
    planConfirmFill({ deckId: 'A', decks, deckItems: items, cards: [{ id: 'X#1', count: 5 }] }), []);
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
  // 確定時計画は絵柄ごと: X#1 は必要1−所持1=0、X#2 は必要3−所持0=3
  check('収録違い: 確定時は絵柄ごとに不足分', planConfirmFill({ deckId: 'A', decks, deckItems: items, cards: [{ id: 'X#1', count: 1 }] }),
    [{ cardId: 'X#2', name: 'ｶｰﾄﾞX', add: 3 }]);
}

// 6) 確定時計画はそのデッキの項目だけを対象にする（ほかのデッキの不足には触れない）
{
  const decks = [{ id: 'A', name: 'A', built: true }, { id: 'B', name: 'B', built: true }];
  const items = [item('A', 'X#1', 'カードX', 4), item('A', 'Y#1', 'カードY', 2), item('B', 'Z#1', 'カードZ', 4)];
  check('確定時計画: デッキAの項目だけ',
    planConfirmFill({ deckId: 'A', decks, deckItems: items, cards: [] }).map((p) => p.cardId), ['X#1', 'Y#1']);
}

// 7) 該当なし行はデッキに入らないので、計画にも出ない（ほかのデッキの項目も混ざらない）
{
  const decks = [{ id: 'A', name: 'A', built: true }, { id: 'B', name: 'B', built: true }];
  const items = [item('A', 'X#1', 'カードX', 2), item('B', 'Z#1', 'カードZ', 4)];
  check('該当なし: 計画はデッキAの項目だけ',
    planConfirmFill({ deckId: 'A', decks, deckItems: items, cards: [] }), [{ cardId: 'X#1', name: 'カードX', add: 2 }]);
  check('空のデッキ: 行も計画もなし', [computeDeckLines('Q', decks, items, new Map()).length,
    planConfirmFill({ deckId: 'Q', decks, deckItems: items, cards: [] })], [0, []]);
}

// 8) 「デッキ登録」を押した時点の追加計画（planConfirmFill）: 不足は収録違い（cardId）単位。
// カードを選んだ瞬間には所持へ入れないので、計画は確定時点のデッキ項目だけで決まる
{
  const decks = [
    { id: 'A', name: '新デッキ', built: true },
    { id: 'B', name: '赤単', built: true },
    { id: 'C', name: '構想中', built: false },
  ];
  const data = (deckItems, cards) => ({ deckId: 'A', decks, deckItems, cards });

  // 別絵柄 X#1 を4枚所持（ほかのデッキでは未使用）。デッキAには選んだ X#9 が4枚
  // → 名前単位では不足0だが、X#9 の所持は0なので確定時に X#9 が足される
  const other4 = data([item('A', 'X#9', 'カードX', 4)], [{ id: 'X#1', count: 4 }]);
  check('別絵柄を十分所持: 名前単位の不足は0',
    computeDeckLines('A', decks, other4.deckItems, ownedByNameOf([{ name: 'カードX', count: 4 }]))[0].short, 0);
  check('別絵柄を十分所持: 選んだ X#9 の不足4', cardShortage(other4, 'X#9'), { need: 4, usedElsewhere: 0, owned: 0, short: 4 });
  check('別絵柄を十分所持: 確定時に X#9 が4枚足される', planConfirmFill(other4), [{ cardId: 'X#9', name: 'カードX', add: 4 }]);

  // 押し間違いを確定前に直した場合: X#9 を4枚入れた後、確定前に全部減らした（項目なし）
  // → 確定しても所持には何も入らない。2枚まで減らしたら不足は2枚分だけ
  check('確定前に取り消し: 追加なし', planConfirmFill(data([], [{ id: 'X#1', count: 4 }])), []);
  check('確定前に2枚へ修正: 追加は2枚だけ',
    planConfirmFill(data([item('A', 'X#9', 'カードX', 2)], [{ id: 'X#1', count: 4 }])),
    [{ cardId: 'X#9', name: 'カードX', add: 2 }]);
  // 別の絵柄へ選び直した場合も、確定時点の絵柄だけが足される
  check('確定前に絵柄を変更: 変更後の絵柄だけ追加',
    planConfirmFill(data([item('A', 'X#2', 'カードX', 4)], [])),
    [{ cardId: 'X#2', name: 'カードX', add: 4 }]);

  // 選んだ絵柄自体を十分所持 → 足さない
  check('選んだ絵柄を十分所持: 追加なし',
    planConfirmFill(data([item('A', 'X#9', 'カードX', 4)], [{ id: 'X#9', count: 4 }, { id: 'X#1', count: 0 }])), []);
  // 選んだ絵柄を一部所持 → 足りない分だけ
  check('選んだ絵柄を2枚所持・必要4 → 2枚',
    planConfirmFill(data([item('A', 'X#9', 'カードX', 4)], [{ id: 'X#9', count: 2 }])),
    [{ cardId: 'X#9', name: 'カードX', add: 2 }]);

  // 二重計上回避: X#9 を5枚所持、うち3枚は組んであるデッキBで使用中。組みたいデッキCの X#9 は差し引かない。
  // 別絵柄 X#1 をBで使っている分は X#9 の計算に入らない
  const sharedItems = [
    item('A', 'X#9', 'カードX', 3),
    item('B', 'X#9', 'カードX', 3),
    item('B', 'X#1', 'カードX', 4),
    item('C', 'X#9', 'カードX', 4),
  ];
  const shared = data(sharedItems, [{ id: 'X#9', count: 5 }, { id: 'X#1', count: 4 }]);
  check('二重計上回避: X#9 の不足 = 3 + 3 − 5 = 1', cardShortage(shared, 'X#9'), { need: 3, usedElsewhere: 3, owned: 5, short: 1 });
  check('二重計上回避: 確定時追加は1枚', planConfirmFill(shared), [{ cardId: 'X#9', name: 'カードX', add: 1 }]);
  // 追加後に再計算 → 不足0、計画なし（二重に増やさない）
  check('追加後は不足0・計画なし', planConfirmFill(data(sharedItems, [{ id: 'X#9', count: 6 }, { id: 'X#1', count: 4 }])), []);

  // 貼り付け取り込み等で残っていた不足も、確定時にまとめて足される
  check('残っていた不足も確定時に追加',
    planConfirmFill(data([item('A', 'X#9', 'カードX', 5)], [])),
    [{ cardId: 'X#9', name: 'カードX', add: 5 }]);
  // 壊れた所持枚数は0扱い
  check('所持の壊れた枚数は0扱い', cardShortage(data([item('A', 'X#9', 'カードX', 2)], [{ id: 'X#9', count: NaN }]), 'X#9').short, 2);
}

// 8b) 全て新規登録扱い（allNew）: 組んであるデッキを初めて所持登録するとき、
// 既存所持分を差し引かず、デッキの全枚数を追加する。
// ストレージ分だけ登録済みで、デッキの中身は未登録の実物、という場合用
{
  const decks = [{ id: 'A', name: '新デッキ', built: true }, { id: 'B', name: '赤単', built: true }];
  const data = (deckItems, cards) => ({ deckId: 'A', decks, deckItems, cards });
  // ユーザーの例: ストレージに1枚登録済み、デッキに3枚 → 通常は2枚だけ新規、全て新規なら3枚
  const ex = data([item('A', 'X#1', 'カードX', 3)], [{ id: 'X#1', count: 1 }]);
  check('通常: 所持1・デッキ3 → 新規は2枚', planConfirmFill(ex), [{ cardId: 'X#1', name: 'カードX', add: 2 }]);
  check('全て新規: 所持1・デッキ3 → 3枚すべて追加', planConfirmFill(ex, true), [{ cardId: 'X#1', name: 'カードX', add: 3 }]);
  // 所持が十分でも全枚数追加される
  check('全て新規: 所持5・デッキ3 → 3枚追加',
    planConfirmFill(data([item('A', 'X#1', 'カードX', 3)], [{ id: 'X#1', count: 5 }]), true),
    [{ cardId: 'X#1', name: 'カードX', add: 3 }]);
  // 複数カード・絵柄ごと。ほかのデッキの項目は含めない
  check('全て新規: 絵柄ごとに全枚数、他デッキは含めない',
    planConfirmFill(data(
      [item('A', 'X#1', 'カードX', 2), item('A', 'X#9', 'カードX', 2), item('A', 'Y#1', 'カードY', 4), item('B', 'Z#1', 'カードZ', 4)],
      [{ id: 'X#1', count: 2 }, { id: 'Y#1', count: 4 }]), true),
    [{ cardId: 'X#1', name: 'カードX', add: 2 }, { cardId: 'X#9', name: 'カードX', add: 2 }, { cardId: 'Y#1', name: 'カードY', add: 4 }]);
  // 確定前に押し間違いを直せば、その分は追加されない（全て新規でも確定時点の項目だけ）
  check('全て新規でも確定前に取り消せば追加なし', planConfirmFill(data([], [{ id: 'X#1', count: 1 }]), true), []);
  check('全て新規でも確定前に1枚へ修正すれば1枚だけ',
    planConfirmFill(data([item('A', 'X#1', 'カードX', 1)], [{ id: 'X#1', count: 1 }]), true),
    [{ cardId: 'X#1', name: 'カードX', add: 1 }]);
}

// 9) 組みたいデッキでも不足は見えるが、所持へは一切追加しない
// （まだ実物パーツが無いので所持済みにしてはいけない。全て新規登録扱いでも同じ）
{
  const decks = [{ id: 'C', name: '構想中', built: false }];
  const items = [item('C', 'X#9', 'カードX', 4)];
  const lines = computeDeckLines('C', decks, items, new Map());
  check('組みたいデッキ: 不足4が残る', lines[0].short, 4);
  check('組みたいデッキ: 確定しても追加なし',
    planConfirmFill({ deckId: 'C', decks, deckItems: items, cards: [] }), []);
  check('組みたいデッキ: 全て新規でも追加なし',
    planConfirmFill({ deckId: 'C', decks, deckItems: items, cards: [] }, true), []);
}

// 10) 所持登録済み（ownedRegistered）のデッキでは全て新規登録扱いは効かず、不足分のみ追加する。
// 二重登録の防止は built ではなく ownedRegistered で管理する
{
  const decks = [{ id: 'A', name: '登録済みデッキ', built: true, ownedRegistered: true }];
  const items = [item('A', 'X#1', 'カードX', 3)];
  // ストレージ1枚 + デッキ3枚を全て新規で登録済みなら所持は4枚。再度確定しても追加なし
  check('所持登録済み: 全て新規でも追加なし（所持4・デッキ3）',
    planConfirmFill({ deckId: 'A', decks, deckItems: items, cards: [{ id: 'X#1', count: 4 }] }, true), []);
  // 後からデッキを増やして不足が出たら、不足分だけ追加される
  check('所持登録済み: 不足分だけ追加（所持2・デッキ3）',
    planConfirmFill({ deckId: 'A', decks, deckItems: items, cards: [{ id: 'X#1', count: 2 }] }, true),
    [{ cardId: 'X#1', name: 'カードX', add: 1 }]);
  // 所持登録をやり直す（ownedRegistered=false に戻す）と、全て新規が再び効く
  const reset = [{ id: 'A', name: '登録済みデッキ', built: true, ownedRegistered: false }];
  check('やり直し後: 全て新規が再び効く',
    planConfirmFill({ deckId: 'A', decks: reset, deckItems: items, cards: [{ id: 'X#1', count: 4 }] }, true),
    [{ cardId: 'X#1', name: 'カードX', add: 3 }]);
}

// 11) 「所持未登録○枚」の内訳（planConfirmFillDetail）: 絵柄ごとに need/owned/short と
// 通常時・全て新規それぞれの追加が分かり、追加0の項目も残る（チェックのオン／オフ差の表示用）
{
  const decks = [{ id: 'A', name: 'ドロマー', built: true }];
  const items = [item('A', 'X#1', 'カードX', 4), item('A', 'Y#1', 'カードY', 3), item('A', 'Z#1', 'カードZ', 2)];
  const cards = [{ id: 'X#1', count: 1 }, { id: 'Y#1', count: 3 }];
  const detail = planConfirmFillDetail({ deckId: 'A', decks, deckItems: items, cards });
  check('内訳: 絵柄ごとの不足と追加', detail, [
    { cardId: 'X#1', name: 'カードX', zones: ['main'], need: 4, owned: 1, usedElsewhere: 0, short: 3, addNormal: 3, addAllNew: 4, add: 3 },
    { cardId: 'Y#1', name: 'カードY', zones: ['main'], need: 3, owned: 3, usedElsewhere: 0, short: 0, addNormal: 0, addAllNew: 3, add: 0 },
    { cardId: 'Z#1', name: 'カードZ', zones: ['main'], need: 2, owned: 0, usedElsewhere: 0, short: 2, addNormal: 2, addAllNew: 2, add: 2 },
  ]);
  check('内訳: 合計は確定時計画と一致',
    detail.reduce((s, p) => s + p.add, 0),
    planConfirmFill({ deckId: 'A', decks, deckItems: items, cards }).reduce((s, p) => s + p.add, 0));
  const allNew = planConfirmFillDetail({ deckId: 'A', decks, deckItems: items, cards }, true);
  check('内訳: 全て新規では add が全枚数になる', allNew.map((p) => p.add), [4, 3, 2]);
  check('内訳: チェックのオン／オフ差は所持登録済み分',
    allNew.filter((p) => p.addAllNew !== p.addNormal).map((p) => [p.name, p.addAllNew - p.addNormal]),
    [['カードX', 1], ['カードY', 3]]);
  const want = planConfirmFillDetail({ deckId: 'A', decks: [{ id: 'A', name: '構想中', built: false }], deckItems: items, cards }, true);
  check('内訳: 組みたいデッキは追加0だが不足は見える', want.map((p) => [p.short, p.add]), [[3, 0], [0, 0], [2, 0]]);
}


// ゾーン（超次元・GR・特殊）込み: 不足計算・内訳・全て新規に含まれる。同じ収録違いが複数ゾーンでも合算
{
  const decks = [{ id: 'A', name: 'A', built: true }];
  const zitem = (cardId, name, count, zone) => ({ id: `A|${zone}|${cardId}`, deckId: 'A', cardId, name, count, zone });
  const items = [
    item('A', 'M#1', 'メインのカード', 4),
    zitem('H#1', 'サイキック', 2, 'hyperspatial'),
    zitem('G#1', 'GRクリーチャー', 3, 'gr'),
    zitem('S#1', '零龍', 1, 'special'),
    zitem('H#1', 'サイキック', 1, 'special'),
  ];
  const cards = [{ id: 'M#1', count: 4 }, { id: 'H#1', count: 1 }];
  check('ゾーン: 確定時計画に超次元・GR・特殊が含まれ、複数ゾーンは合算',
    planConfirmFill({ deckId: 'A', decks, deckItems: items, cards }),
    [{ cardId: 'H#1', name: 'サイキック', add: 2 }, { cardId: 'G#1', name: 'GRクリーチャー', add: 3 }, { cardId: 'S#1', name: '零龍', add: 1 }]);
  check('ゾーン: 全て新規では全ゾーンの全枚数',
    planConfirmFill({ deckId: 'A', decks, deckItems: items, cards }, true).reduce((s, x) => s + x.add, 0), 11);
  const detail = planConfirmFillDetail({ deckId: 'A', decks, deckItems: items, cards });
  check('ゾーン: 内訳にゾーンが出る', detail.map((p) => [p.name, p.zones]),
    [['メインのカード', ['main']], ['サイキック', ['hyperspatial', 'special']], ['GRクリーチャー', ['gr']], ['零龍', ['special']]]);
  const lines = computeDeckLines('A', decks, items, ownedByNameOf(cards.map((c) => ({ name: c.id === 'M#1' ? 'メインのカード' : 'サイキック', count: c.count }))));
  check('ゾーン: 名前単位の不足にも全ゾーンが入る', lines.map((l) => [l.name, l.need, l.short]),
    [['メインのカード', 4, 0], ['サイキック', 3, 2], ['GRクリーチャー', 3, 3], ['零龍', 1, 1]]);
}

// 通知文（貼り付け取り込みは所持を増やさない）
check('通知: 追加のみ', importMessage({ added: 40 }), '40枚を追加');
check('通知: 該当なしあり', importMessage({ added: 38, missCount: 2 }), '38枚を追加 · 2行は該当なし');

console.log(fail === 0 ? 'すべて期待どおり' : `${fail}件が期待と違います`);
process.exit(fail === 0 ? 0 : 1);
