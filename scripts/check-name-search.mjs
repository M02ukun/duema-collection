// 名前検索（shared/nameSearch.mjs）の検証。実データ public/data/cards.json で引けるか確かめる。
// 使い方: node scripts/check-name-search.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { kanaSkeleton, normName, searchByName } from '../shared/nameSearch.mjs';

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

if (failed) {
  console.log(`\n${failed}件失敗`);
  process.exit(1);
}
console.log('\nすべて合格');
