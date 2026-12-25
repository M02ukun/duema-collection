// 所持カード一覧の並べ替え・絞り込み・まとめ表示（shared/collectionView.mjs）と、
// 発売年月の表（public/data/setRelease.json）・価格の表（public/data/prices.json）の確認。
// 実行: node scripts/check-collection-view.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  NO_RARITY, buildPriceIndex, buildReleaseIndex, cardTypesOf, compareRelease, entryPrice, groupEntries, matchesFilters,
  numberSortKey, priceOf, priceSummary, rarityKey, rarityOptions, releaseOf, releaseRank, releaseSetKey, releaseYears,
  sortEntries, summarize, toPrintEntries, typeOptions,
} from '../shared/collectionView.mjs';
import { normName } from '../shared/nameSearch.mjs';

let fail = 0;
const check = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  const ok = g === w;
  if (!ok) fail++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}: ${g.length > 160 ? `${g.slice(0, 160)}…` : g}${ok ? '' : `（期待 ${w}）`}`);
};
const readJson = (p) => JSON.parse(readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8'));

// ---- 発売年月の表そのもの ----
const rel = readJson('../public/data/setRelease.json');
const master = readJson('../public/data/cards.json');
const codes = Object.keys(rel.sets);
const keyOf = new Map();
for (const k of codes) keyOf.set(releaseSetKey(k), [...(keyOf.get(releaseSetKey(k)) ?? []), k]);
check('表のセット記号をそろえても別の記号とぶつからない', [...keyOf.values()].filter((v) => v.length > 1), []);
check('date の形式は YYYY-MM / YYYY / null のみ',
  codes.filter((k) => { const d = rel.sets[k].date; return !(d === null || (/^\d{4}(-(0[1-9]|1[0-2]))?$/.test(d))); }), []);
const kinds = { ym: 0, y: 0, none: 0 };
for (const k of codes) { const d = rel.sets[k].date; if (d == null) kinds.none++; else if (d.length === 4) kinds.y++; else kinds.ym++; }
check('件数（年月374・年25・不明1）', [codes.length, kinds.ym, kinds.y, kinds.none], [400, 374, 25, 1]);
const masterSets = [...new Set(master.cards.map((c) => c.set).filter(Boolean))];
check(`cards.json の全セット記号（${masterSets.length}件）が表にある`, masterSets.filter((s) => !(s in rel.sets) || !keyOf.has(releaseSetKey(s))), []);
check('セット記号が空のカードは発売時期不明', releaseOf('', buildReleaseIndex(rel)), null);

const idx = buildReleaseIndex(rel);
check('表から作った索引（日付の分かる399件）', idx.size, 399);
const yrs = releaseYears(idx);
check('発売年の範囲', [yrs[0], yrs.at(-1), yrs.length], [2002, 2026, 25]);

// ---- 日付の扱い ----
check('年月 → 年*100+月', releaseRank('2002-05'), 200205);
check('年だけ → 年末扱い（13月）', releaseRank('2002'), 200213);
check('null → 不明', releaseRank(null), null);
check('壊れた月 → 不明', releaseRank('2002-13'), null);
check('形式違い → 不明', releaseRank('2002/05'), null);
check('形式違いの表は使えない', buildReleaseIndex({ foo: 1 }), null);
check('null の表は使えない', buildReleaseIndex(null), null);

// ---- セット記号の引き当て ----
check('DM24-RP1 → DM24RP1', releaseSetKey('DM24-RP1'), 'DM24RP1');
check('手入力の 24rp1 → DM24RP1', releaseSetKey('24rp1'), 'DM24RP1');
check('空 → 空', releaseSetKey(''), '');
check('枝番の小文字（DMBD07-a）と手入力の大文字（DMBD07-A）は同じ', releaseSetKey('DMBD07-a') === releaseSetKey('DMBD07-A'), true);
check('漢字の付く記号（DMR16極 / DMR16真）は区別する', releaseSetKey('DMR16極') !== releaseSetKey('DMR16真'), true);
check('全角の手入力（ＤＭ２４－ＲＰ１）も引ける', releaseSetKey('ＤＭ２４－ＲＰ１'), 'DM24RP1');
check('年度コードと発売年がずれる: DM25EX4 は 2026年', releaseOf('DM25EX4', idx)?.year, 2026);
check('DM1 は 2002-05', releaseOf('DM1', idx)?.rank, 200205);
check('表に無い記号は不明', releaseOf('DMXYZ99', idx), null);
check('DMSI（特別商品限定）は不明', releaseOf('DMSI', idx), null);
check('表を読めなければ不明', releaseOf('DM1', null), null);

// ---- 番号 ----
check('番号 12/77', numberSortKey('12/77'), { prefix: '', n: 12 });
check('番号 S4/S10', numberSortKey('S4/S10'), { prefix: 'S', n: 4 });
check('番号 ㊙5/㊙24', numberSortKey('㊙5/㊙24'), { prefix: '㊙', n: 5 });
check('番号なし → 末尾', numberSortKey(''), { prefix: '', n: 9999 });

// ---- 収録順 ----
let seq = 0;
const card = (o) => ({
  id: o.id ?? `c${++seq}`, setCode: '', number: '', name: 'カード', cost: 3, civilizations: ['火'], type: 'クリーチャー',
  race: '', power: 1000, rarity: 'C', memo: '', count: 1, createdAt: seq, ...o,
});
const dm1a = card({ id: 'dm1-2', setCode: 'DM1', number: '2/110', name: 'A' });
const dm1b = card({ id: 'dm1-10', setCode: 'DM1', number: '10/110', name: 'B' });
const promo02 = card({ id: 'p02', setCode: 'DMPROMOY1', number: 'P1/Y1', name: 'C' });
const dm2 = card({ id: 'dm2', setCode: 'DM2', number: '1/55', name: 'D' });
const ex4 = card({ id: 'ex4', setCode: 'DM25EX4', number: '1/100', name: 'E' });
const manual = card({ id: 'manual:X', setCode: '', number: '', name: 'F' });
const si = card({ id: 'si', setCode: 'DMSI', number: '1/1', name: 'G' });
const all = [ex4, si, dm2, manual, promo02, dm1b, dm1a];
const names = (es) => es.map((e) => e.rep.name).join('');
const relDates = Object.fromEntries(['DM1', 'DM2', 'DMPROMOY1', 'DM25EX4'].map((k) => [k, rel.sets[k].date]));
console.log('     （参考）', JSON.stringify(relDates));
check('収録順・昇順: 発売年月→番号、年だけ（2002プロモ）は2002年の年末＝DM2(2002-07)の後、不明は末尾', names(sortEntries(toPrintEntries(all), 'release', false, idx)), 'ABDCEFG');
check('収録順・降順: 新しい順、不明は降順でも末尾', names(sortEntries(toPrintEntries(all), 'release', true, idx)), 'ECDBAGF');
check('compareRelease: 不明は昇順で後ろ', compareRelease(manual, dm1a, idx, 1) > 0, true);
check('compareRelease: 不明は降順でも後ろ', compareRelease(manual, dm1a, idx, -1) > 0, true);
check('同じ年月のセットは記号順で安定',
  (() => {
    const byDate = Map.groupBy(Object.entries(rel.sets).filter(([, v]) => v.date), ([, v]) => v.date);
    const same = [...byDate.values()].sort((a, b) => b.length - a.length)[0].map(([k]) => k);
    const cs = same.map((k) => card({ setCode: k, number: '1/1', name: k }));
    const a = sortEntries(toPrintEntries(cs), 'release', false, idx).map((e) => e.rep.setCode);
    const b = sortEntries(toPrintEntries([...cs].reverse()), 'release', false, idx).map((e) => e.rep.setCode);
    return a.length >= 2 && a.join() === b.join();
  })(), true);
check('表を読めないとき収録順でも壊れない（全件残る）', sortEntries(toPrintEntries(all), 'release', false, null).length, all.length);
check('名前順の降順が効く', names(sortEntries(toPrintEntries([dm1a, dm2, dm1b]), 'name', true, idx)), 'DBA');
check('パック・番号順（従来どおり）', names(sortEntries(toPrintEntries([dm2, dm1b, dm1a]), 'number', false, idx)), 'ABD');

// ---- レアリティ・種類 ----
check('レアリティなし（空・-）はひとつに', [rarityKey(''), rarityKey('-'), rarityKey(' sr ')], [NO_RARITY, NO_RARITY, 'SR']);
check('レアリティの選択肢は実在するものを SR/VR/R/U/C → 特殊 → なし の順',
  rarityOptions([{ rarity: 'C' }, { rarity: '-' }, { rarity: 'R' }, { rarity: 'DMR' }, { rarity: 'SR' }, { rarity: '' }, { rarity: 'ZZ' }]),
  ['SR', 'R', 'C', 'DMR', 'ZZ', NO_RARITY]);
check('種類の分割', cardTypesOf('サイキック・クリーチャー / '), ['サイキック・クリーチャー']);
check('種類の選択肢: 基本の順→その他名前順',
  typeOptions([{ type: '進化クリーチャー' }, { type: 'クリーチャー / 呪文' }, { type: 'タマシード' }], ['クリーチャー', '呪文', 'タマシード']),
  ['クリーチャー', '呪文', 'タマシード', '進化クリーチャー']);

// ---- 絞り込み ----
const spell = card({ id: 'sp', setCode: 'DM2', number: '2/55', name: 'H', type: '呪文', rarity: 'SR', civilizations: ['水'], cost: 5 });
const twin = card({ id: 'tw', setCode: 'DM25EX4', number: '2/100', name: 'I', type: 'クリーチャー / 呪文', rarity: 'VR', civilizations: ['水', '火'], cost: 7 });
const pool = [dm1a, spell, twin, manual, promo02];
const pick = (f) => pool.filter((c) => matchesFilters(c, f, { index: idx })).map((c) => c.name).join('');
check('種類を複数（呪文 or タマシード）', pick({ types: ['呪文', 'タマシード'] }), 'HI');
check('レアリティを複数', pick({ rarities: ['SR', 'VR'] }), 'HI');
check('発売年 2002〜2002（年だけのプロモも入る・不明は外れる）', pick({ yearFrom: 2002, yearTo: 2002 }), 'AHC');
check('発売年 2026〜（DM25EX4 は2026年扱い）', pick({ yearFrom: 2026 }), 'I');
check('発売年 〜2025 では DM25EX4 は外れる', pick({ yearTo: 2025 }).includes('I'), false);
check('発売年で絞ると不明は外れる', pick({ yearFrom: 2000 }).includes('F'), false);
check('発売年を指定しなければ不明も残る', pick({}).includes('F'), true);
check('文明・コスト・レアリティ・年の併用', pick({ civs: ['水'], costMin: 6, rarities: ['VR'], yearFrom: 2026 }), 'I');
check('置き場所（inPlace）も併用', pool.filter((c) => matchesFilters(c, { types: ['呪文'] }, { index: idx, inPlace: (x) => x.id === 'tw' })).length, 1);

// ---- まとめ表示 ----
const bolA = card({ id: 'b1', setCode: 'DM1', number: '5/110', name: 'ボルシャック・ドラゴン', count: 1, createdAt: 100 });
const bolB = card({ id: 'b2', setCode: 'DM25EX4', number: '9/100', name: 'ボルシャック ドラゴン', count: 3, createdAt: 50 });
const bolC = card({ id: 'b3', setCode: '', number: '', name: 'ボルシャック・ドラゴン', count: 3, createdAt: 10 });
const other = card({ id: 'o1', setCode: 'DM2', number: '1/55', name: 'アクア・ハルカス', count: 2, createdAt: 20 });
const groups = groupEntries([bolC, other, bolB, bolA], normName, idx);
const bol = groups.find((g) => g.prints.length === 3);
check('同名（表記ゆれ込み）を1件にまとめる', groups.length, 2);
check('刷の内訳は収録順（不明は最後）', bol?.prints.map((p) => p.id), ['b1', 'b2', 'b3']);
check('合計枚数', bol?.total, 7);
check('代表は一番多く持っている刷・同数なら古い刷', bol?.rep.id, 'b2');
check('集計（まとめ）: 種=名前の数、枚=合計', summarize(groups), { kinds: 2, count: 9 });
check('集計（刷ごと）', summarize(toPrintEntries([bolC, other, bolB, bolA])), { kinds: 4, count: 9 });
check('まとめの収録順は一番古い刷（DM1）で並ぶ', sortEntries(groups, 'release', false, idx).map((g) => g.prints.length), [3, 1]);
check('まとめの枚数順は合計で並ぶ', sortEntries(groups, 'count', true, idx).map((g) => g.total), [7, 2]);
check('まとめの登録日順は一番新しい登録で並ぶ', sortEntries(groups, 'createdAt', true, idx).map((g) => g.prints.length), [3, 1]);
const onlyUnknown = groupEntries([card({ id: 'u1', name: 'ZZ', setCode: '' }), card({ id: 'u2', name: 'ZZ', setCode: 'DMSI' })], normName, idx);
check('発売時期の分かる刷が無いまとめは収録順で末尾',
  sortEntries([...onlyUnknown, ...groups], 'release', true, idx).at(-1).rep.name, 'ZZ');
check('絞り込んだ刷だけでまとめる（DM1 だけ → 1刷・1枚）',
  summarize(groupEntries([bolA, bolB, bolC].filter((c) => matchesFilters(c, { setCode: 'DM1' }, { index: idx })), normName, idx)),
  { kinds: 1, count: 1 });

// ---- 価格（prices.json） ----
const pricesJson = readJson('../public/data/prices.json');
const latest = pricesJson.snapshots.at(-1);
const priceNames = Object.keys(latest.prices);
const pi = buildPriceIndex(pricesJson, normName);
check('価格表は最新スナップショットを使う（日付・出典）', [pi?.date, pi?.source], [latest.date, latest.source]);
check(`価格表の全件（${priceNames.length}件）が索引に入る（normName でぶつからない）`, pi?.byName.size, priceNames.length);
check('価格はすべて 0 以上の数値', priceNames.filter((n) => !(typeof latest.prices[n].price === 'number' && latest.prices[n].price >= 0)), []);
const masterByNorm = new Set(master.cards.map((c) => normName(c.name)));
const unmatched = priceNames.filter((n) => !masterByNorm.has(normName(n)));
check(`価格表の名前が cards.json の名前に normName で引ける（${priceNames.length - unmatched.length}/${priceNames.length}）`, unmatched, []);
check('cards.json の正式名でそのまま価格が引ける',
  priceNames.filter((n) => priceOf(master.cards.find((c) => normName(c.name) === normName(n))?.name ?? '', pi) == null).length, 0);
const ppName = priceNames.find((n) => n.includes('PP-')) ?? priceNames[0];
check('表記ゆれ（全角・空白）でも引ける', priceOf(` ${ppName.normalize('NFKC').replace('PP', 'ＰＰ')} `, pi), latest.prices[ppName].price);

// 小さな表で計算の確認
const fake = {
  snapshots: [
    { date: '2026-01-01', source: '旧', prices: { 'ボルシャック・ドラゴン': { price: 50 } } },
    {
      date: '2026-12-26', source: 'テスト', note: 'メモ',
      prices: {
        'ボルシャック・ドラゴン': { price: 300 }, 'アクア・ハルカス': { price: 20 }, 'ゼロ円カード': { price: 0 },
        '壊れた値': { price: 'abc' }, 'マイナス': { price: -5 }, '龍覇＝エンジェル': { price: 1000 },
      },
    },
  ],
};
const fpi = buildPriceIndex(fake, normName);
check('壊れた値・負の値は読み飛ばす', fpi?.byName.size, 4);
check('最新スナップショットの価格を使う', priceOf('ボルシャック・ドラゴン', fpi), 300);
check('＝/= ・中黒・空白の表記ゆれを吸収', [priceOf('龍覇=エンジェル', fpi), priceOf('ボルシャック ドラゴン', fpi), priceOf('ﾎﾞﾙｼｬｯｸﾄﾞﾗｺﾞﾝ', fpi)], [1000, 300, 300]);
check('0円は 0（未調査の null と区別）', [priceOf('ゼロ円カード', fpi), priceOf('未調査カード', fpi)], [0, null]);
check('表がなければ null', priceOf('ボルシャック・ドラゴン', null), null);
check('形式違いの表は使えない', [buildPriceIndex({}, normName), buildPriceIndex({ snapshots: [] }, normName), buildPriceIndex(null, normName)], [null, null, null]);

const pBol1 = card({ id: 'pb1', setCode: 'DM1', number: '5/110', name: 'ボルシャック・ドラゴン', count: 1 });
const pBol2 = card({ id: 'pb2', setCode: 'DM25EX4', number: '9/100', name: 'ボルシャック ドラゴン', count: 3 });
const pAqua = card({ id: 'pa', name: 'アクア・ハルカス', count: 5 });
const pZero = card({ id: 'pz', name: 'ゼロ円カード', count: 2 });
const pNone = card({ id: 'pn', name: '未調査カード', count: 4 });
const pNone2 = card({ id: 'pn2', name: '未調査カード2', count: 1 });
const pCards = [pNone, pAqua, pBol1, pZero, pNone2, pBol2];
check('刷違いは同じ価格（名前単位）', [entryPrice(toPrintEntries([pBol1])[0], fpi), entryPrice(toPrintEntries([pBol2])[0], fpi)],
  [{ unit: 300, subtotal: 300 }, { unit: 300, subtotal: 900 }]);
check('未調査の小計は null', entryPrice(toPrintEntries([pNone])[0], fpi), { unit: null, subtotal: null });
check('資産総額: 調査済みだけ合計、0円は調査済みに数える', priceSummary(pCards, fpi), { value: 300 + 900 + 100, pricedCount: 1 + 3 + 5 + 2, count: 16 });
const pGroups = groupEntries(pCards, normName, idx);
check('まとめ表示でも総額は同じ', priceSummary(pGroups, fpi), priceSummary(pCards, fpi));
check('まとめ表示の小計は合計枚数分', entryPrice(pGroups.find((g) => g.prints.length === 2), fpi), { unit: 300, subtotal: 1200 });
check('表がなければ総額0・調査済み0枚', priceSummary(pCards, null), { value: 0, pricedCount: 0, count: 16 });
const ids = (es) => es.map((e) => e.prints.map((p) => p.id).join('+'));
check('価格順・昇順（安い順）: 同額は小計順、未調査は末尾（名前順）',
  ids(sortEntries(toPrintEntries(pCards), 'price', false, idx, fpi)), ['pz', 'pa', 'pb1', 'pb2', 'pn', 'pn2']);
check('価格順・降順（高い順）: 未調査は降順でも末尾',
  ids(sortEntries(toPrintEntries(pCards), 'price', true, idx, fpi)), ['pb2', 'pb1', 'pa', 'pz', 'pn', 'pn2']);
check('まとめ表示の価格順は1枚あたりの価格で並ぶ（枚数の多いアクア・ハルカスより高いボルシャックが先）',
  ids(sortEntries(pGroups, 'price', true, idx, fpi)), ['pb1+pb2', 'pa', 'pz', 'pn', 'pn2']);
check('価格表がなくても価格順で壊れない（全件残る）', sortEntries(toPrintEntries(pCards), 'price', true, idx, null).length, pCards.length);

console.log(fail ? `\n${fail}件 失敗` : '\nすべて OK');
process.exit(fail ? 1 : 0);
