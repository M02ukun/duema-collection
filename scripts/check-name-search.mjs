// 名前検索（shared/nameSearch.mjs）と同名グループ化（shared/nameGroup.mjs）の検証。
// 実データ public/data/cards.json で引けるか、表記ゆれの刷が1グループにまとまるか確かめる。
// 使い方: node scripts/check-name-search.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { kanaSkeleton, normName, searchByName } from '../shared/nameSearch.mjs';
import { buildNameIndex, groupCardsByName, nameKey } from '../shared/nameGroup.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const list = JSON.parse(readFileSync(join(root, 'public', 'data', 'cards.json'), 'utf8'));
const cards = list.cards;
const names = cards.map((c) => normName(c.name));
const skeletons = names.map(kanaSkeleton);
const search = (q, limit = 200) => searchByName(cards, names, skeletons, q, limit);
const topNames = (q, n = 5) => [...new Set(search(q).map((c) => c.name))].slice(0, n);

let failed = 0;
function check(label, cond, detail = '') {
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failed++;
}

// 漢字の一部だけで引ける
check('漢字の一部「封殺」', topNames('封殺').some((n) => n.includes('大獄の封殺ディアス')), topNames('封殺').join(' / '));
// ひらがな入力でカタカナ名が引ける
check('ひらがな「どらごん」', topNames('どらごん').some((n) => n.includes('ドラゴン')), topNames('どらごん').join(' / '));
// 小さい仮名のゆれ（でぃ / でい）
check('小さい仮名「でぃあす」', topNames('でぃあす').some((n) => n.includes('ディアス')), topNames('でぃあす').join(' / '));
// 記号の有無（＝・ ・）を吸収
check('記号なし「サーイサイクル」', topNames('サーイサイクル')[0] === 'サーイ=サイクル', topNames('サーイサイクル').join(' / '));
check('記号なし「アルカディアスモモキング」', topNames('アルカディアスモモキング')[0]?.includes('アルカディアス・モモキング'), topNames('アルカディアスモモキング').join(' / '));
// 空白区切りの断片AND
check('断片AND「大獄 ディアス」', topNames('大獄 ディアス')[0]?.includes('大獄の封殺ディアス'), topNames('大獄 ディアス').join(' / '));
// 難しい漢字を飛ばした飛び飛び入力
check('飛び飛び「大封ディアス」', topNames('大封ディアス').some((n) => n.includes('大獄の封殺ディアス')), topNames('大封ディアス').join(' / '));
// 漢字に挟まれた仮名部分だけ
check('仮名骨格「のでぃあす」', topNames('のでぃあす').some((n) => n.includes('大獄の封殺ディアス')), topNames('のでぃあす').join(' / '));
// 全角英数
check('全角「ディアス Ｚ」', topNames('ディアス Ｚ').some((n) => n.includes('ディアス')), topNames('ディアス Ｚ').join(' / '));
// 完全一致が先頭に来る
check('完全一致優先「学校男」', topNames('学校男')[0] === '学校男', topNames('学校男').join(' / '));
// 同じ名前の刷が上限を埋めず、色々な名前が候補に出る
const dragonNames = new Set(search('ドラゴン').map((c) => c.name));
check('刷で埋まらない「ドラゴン」', dragonNames.size >= 30, `${dragonNames.size}種`);
// 当たらない入力は空
check('該当なし', search('存在しないカード名xyz').length === 0);

// ---- 同名グループ化（CardDb.byName / sameName / groupByName の核） ----
const index = buildNameIndex(cards);
// アプリの CardDb.groupByName と同じ呼び方
const groupByName = (hits, maxGroups = 30) => groupCardsByName(index, hits, maxGroups);
const sameName = (name) => index.byKey.get(nameKey(name)) ?? [];

// ユーザー報告: 「Bロマノフ」で DMC66 の 大邪眼B・ロマノフ（半角B）が全角Ｂの刷と別グループになり出てこなかった
{
  const groups = groupByName(search('Bロマノフ'));
  const romanov = groups.filter((g) => g.cards.some((c) => normName(c.name) === normName('大邪眼B・ロマノフ')));
  const sets = romanov.flatMap((g) => g.cards.map((c) => c.set));
  const want = ['DMC66', 'DM34', 'DMPCD03', 'DMX14', 'DMX12', 'DMD25'];
  check('「Bロマノフ」→ 大邪眼B/Ｂ・ロマノフが1グループ', romanov.length === 1, `${romanov.length}グループ: ${romanov.map((g) => g.name).join(' / ')}`);
  check('そのグループに全刷（DMC66・DM34・DMPCD03・DMX14・DMX12・DMD25）', want.every((x) => sets.includes(x)) && sets.length === want.length, sets.join(' '));
  check('半角B・全角Ｂどちらの表記でも sameName が同じ6枚', sameName('大邪眼B・ロマノフ').length === 6 && sameName('大邪眼Ｂ・ロマノフ').length === 6);
  // 代表の表記は刷数の多い全角Ｂ（4刷）
  check('代表の表記は刷数の多い「大邪眼Ｂ・ロマノフ」', romanov[0]?.name === '大邪眼Ｂ・ロマノフ', romanov[0]?.name);
}

// 表記ゆれ（normName が同じで表記が違う名前）をすべて洗い出し、どれも1グループにまとまるか
{
  const spellings = new Map();
  for (const c of cards) {
    const k = normName(c.name);
    if (!spellings.has(k)) spellings.set(k, new Set());
    spellings.get(k).add(c.name);
  }
  const variants = [...spellings].filter(([, s]) => s.size > 1);
  const variantNames = variants.reduce((n, [, s]) => n + s.size, 0);
  const variantCards = cards.filter((c) => spellings.get(normName(c.name)).size > 1).length;
  console.log(`  表記ゆれ: ${variants.length}組・${variantNames}表記・${variantCards}枚`);
  check('表記ゆれの組が見つかる（2026-12-29 時点 65組・130表記・243枚）', variants.length >= 65, `${variants.length}組`);
  let bad = [];
  for (const [k, s] of variants) {
    const all = cards.filter((c) => normName(c.name) === k);
    const ids = new Set(all.map((c) => c.id));
    for (const name of s) {
      // どの表記の刷から引いても、同名の全刷（表記違いも含む）が1グループに入る
      const one = all.find((c) => c.name === name);
      const gs = groupByName([one]);
      const ok = gs.length === 1 && gs[0].cards.length === ids.size && gs[0].cards.every((c) => ids.has(c.id))
        && sameName(name).length === ids.size;
      if (!ok) bad.push(`${name}（${gs.map((g) => g.cards.length).join(',')}/${ids.size}）`);
    }
    // 全刷をまとめて渡しても1グループ
    const gAll = groupByName(all);
    if (gAll.length !== 1) bad.push(`${[...s].join(' / ')}: ${gAll.length}グループ`);
    // 検索結果の代表（各名前の先頭）に、同じカードの表記違いが2つ並ばない
    const hits = search([...s][0], 600);
    const seen = new Set();
    let reps = 0;
    for (const c of hits) { const n = normName(c.name); if (!seen.has(n)) { seen.add(n); reps++; } }
    const firstK = hits.slice(0, reps).map((c) => normName(c.name));
    if (new Set(firstK).size !== reps) bad.push(`${[...s].join(' / ')}: 検索の代表が重複`);
  }
  check(`表記ゆれ ${variants.length}組すべてが1グループ・代表の重複なし`, bad.length === 0, bad.slice(0, 5).join(' ; '));
  // 表記ゆれの無い名前も含め、全カードで「normName が同じ ⇔ 同じグループ」
  const keyCount = new Set(cards.map((c) => normName(c.name))).size;
  check('全カードで normName が同じ名前は同一グループ', index.byKey.size === keyCount && [...index.byKey].every(([k, cs]) => cs.every((c) => normName(c.name) === k)),
    `${index.byKey.size}グループ / normName ${keyCount}種`);
}

// 収録違いの並びは入力（検索で当たった収録違い・押して選んだ収録違い）によらず公式リスト順で固定。
// 左端にないものを押したときに左端へ移動すると、次に押す位置がずれて誤登録になるため
{
  const romanov = sameName('大邪眼B・ロマノフ');
  const want = romanov.map((c) => c.id);
  const orders = [
    groupByName([romanov[romanov.length - 1]])[0].cards.map((c) => c.id),
    groupByName([romanov[2]])[0].cards.map((c) => c.id),
    groupByName([...romanov].reverse())[0].cards.map((c) => c.id),
    groupByName(search('Bロマノフ')).find((g) => g.cards.some((c) => c.id === want[0])).cards.map((c) => c.id),
  ];
  check('収録違いの並びは入力順によらず一定（選んだものが左端へ移動しない）',
    orders.every((o) => JSON.stringify(o) === JSON.stringify(want)),
    orders.map((o) => o[0]).join(' / '));
  // 当たった収録違いは first で分かる（強調表示用。並びは変えない）
  const g = groupByName([romanov[romanov.length - 1]])[0];
  check('当たった収録違いは first に入る', g.first.has(romanov[romanov.length - 1].id) && g.cards[0].id === want[0]);
}

if (failed) {
  console.log(`\n${failed}件失敗`);
  process.exit(1);
}
console.log('\nすべて合格');
