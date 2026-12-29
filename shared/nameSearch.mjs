// カード名のあいまい検索。アプリ（src/carddb.ts）と Node の検証スクリプトで同じ計算を使う。
//
// cards.json には読み仮名がないため、漢字の読みをひらがなで打っても引けない。
// 代わりに、漢字の一部・空白区切りの断片の組み合わせ・難しい漢字を飛ばした
// 飛び飛びの入力でも引けるようにして、手打ち登録の負担を下げる。

const SMALL_KANA = {
  'ぁ': 'あ', 'ぃ': 'い', 'ぅ': 'う', 'ぇ': 'え', 'ぉ': 'お',
  'っ': 'つ', 'ゃ': 'や', 'ゅ': 'ゆ', 'ょ': 'よ', 'ゎ': 'わ',
  'ゐ': 'い', 'ゑ': 'え', 'を': 'お',
};

/**
 * 名前検索用に表記をそろえる:
 * 全角英数→半角（NFKC）、カタカナ→ひらがな、小さい仮名→大きい仮名、
 * 記号・空白・長音を除いて小文字に。
 */
export function normName(s) {
  return s
    .normalize('NFKC')
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/[ぁぃぅぇぉっゃゅょゎゐゑを]/g, (c) => SMALL_KANA[c])
    .replace(/[\s・=＝\-ー〜~「」『』“”"'!！?？.,、。/♪]/g, '')
    .toLowerCase();
}

/** 漢字などを除いた仮名・英数字だけの骨格（例: 大獄の封殺ディアスZ → のでぃあすz） */
export function kanaSkeleton(normed) {
  return normed.replace(/[^\u3040-\u309f\u30a0-\u30ffa-z0-9]/g, '');
}

/** query の文字が順序を保って name の中に現れるか（飛び飛び一致）。当たれば広がり幅、なければ -1 */
function subsequenceSpan(name, query) {
  let pos = 0;
  let first = -1;
  let last = -1;
  for (const ch of query) {
    const idx = name.indexOf(ch, pos);
    if (idx < 0) return -1;
    if (first < 0) first = idx;
    last = idx;
    pos = idx + 1;
  }
  return last - first + 1;
}

/**
 * 1件の名前に対する当たり具合。大きいほど良い。当たらなければ -1。
 * 完全一致 > 前方一致 > 部分一致 > 仮名骨格の部分一致 > 断片AND > 飛び飛び一致。
 */
export function scoreName(normed, skeleton, tokens) {
  if (!tokens.length) return -1;
  const joined = tokens.join('');
  if (normed === joined) return 1000;
  if (normed.startsWith(joined)) return 900 - Math.min(90, normed.length - joined.length);
  const idx = normed.indexOf(joined);
  if (idx > 0) return 800 - Math.min(90, idx * 4 + (normed.length - joined.length));
  // 漢字に挟まれた仮名部分だけを打った場合（例: のでぃあす）
  if (skeleton && skeleton !== normed) {
    const sIdx = skeleton.indexOf(joined);
    if (sIdx >= 0) return 700 - Math.min(90, sIdx * 4 + (skeleton.length - joined.length));
  }
  // 空白区切りの断片が全部含まれている（例: 大獄 ディアス）
  if (tokens.length > 1 && tokens.every((t) => normed.includes(t) || (skeleton && skeleton.includes(t)))) {
    return 600 - Math.min(90, normed.length - joined.length);
  }
  // 難しい漢字を飛ばして打った場合（例: 大封ディアス）
  if (joined.length >= 2) {
    const span = subsequenceSpan(normed, joined);
    if (span > 0) return 500 - Math.min(190, (span - joined.length) * 12 + (normed.length - joined.length));
    if (skeleton && skeleton !== normed) {
      const sSpan = subsequenceSpan(skeleton, joined);
      if (sSpan > 0) return 400 - Math.min(190, (sSpan - joined.length) * 12);
    }
  }
  return -1;
}

/** 検索語を空白区切りの断片に分けて正規化する */
export function queryTokens(query) {
  return query.split(/[\s　]+/).map(normName).filter(Boolean);
}

/**
 * 名前で検索する。cards と同じ並びの正規化済み名前・仮名骨格を受け取り、
 * 当たったカードを良い順に返す。同じ名前の刷が上限を埋めて他の名前が
 * 押し出されないよう、各名前の代表を先に並べてから残りの刷を続ける
 * （呼び出し側の groupByName が同名の刷を全部くっつける前提）。
 */
export function searchByName(cards, names, skeletons, query, limit = 200) {
  const tokens = queryTokens(query);
  if (!tokens.length) return [];
  const scored = [];
  for (let i = 0; i < cards.length; i++) {
    const score = scoreName(names[i], skeletons[i], tokens);
    if (score >= 0) scored.push({ i, score });
  }
  scored.sort((a, b) => b.score - a.score || names[a.i].length - names[b.i].length || a.i - b.i);
  // 代表の重複除去は正規化済みの名前で行う（大邪眼B・ロマノフ / 大邪眼Ｂ・ロマノフ のような
  // 表記ゆれの刷が、別々の代表として並ばないように。shared/nameGroup.mjs のまとめ方と同じ）
  const seenNames = new Set();
  const representatives = [];
  const rest = [];
  for (const { i } of scored) {
    const name = names[i] || cards[i].name;
    if (seenNames.has(name)) rest.push(cards[i]);
    else { seenNames.add(name); representatives.push(cards[i]); }
  }
  return [...representatives, ...rest].slice(0, limit);
}
