// 所持カード一覧の並べ替え・絞り込み・まとめ表示の計算（ブラウザ API に依存しない純粋関数）。
// アプリ（src/components/CollectionList.tsx）と確認用スクリプト（scripts/check-collection-view.mjs）の両方から使う。
//
// 発売時期は public/data/setRelease.json（セット記号 → 発売年月）を使う。年度コードと発売年は
// 一致しないことがある（例: DM25-EX4 は 2026-02 発売）ので、記号から年を推測してはいけない。
//
// 決めごと:
// - 年だけ分かるセット（プロモ期 "YYYY"）は「その年の年末」扱い＝同じ年の年月が分かるセットすべての後ろ。
// - 発売時期が不明（表に無い・date が null）のカードは、昇順でも降順でも常に末尾。
// - 発売年で絞り込むとき、発売年不明のカードは外れる（コストで絞ると「コストなし」が外れるのと同じ）。
// - まとめ表示は normName（表記ゆれを無くした名前）が同じ刷をひとまとめにする。
//   絞り込みは刷ごとに判定し、条件に合った刷だけでまとめる（枚数も合った刷の合計）。

/** 年だけ分かるセットの月扱い（12月より後＝年末） */
export const YEAR_ONLY_MONTH = 13;

/**
 * セット記号をそろえる: 全角→半角・大文字化・区切り記号（空白・ハイフン等）の除去・先頭に DM を付ける。
 * "DM24-RP1" も "24rp1" も "DM24RP1" に、"DMBD07-a" と手入力の "DMBD07-A" は同じに。
 * "DMR16極" / "DMR16真" のような漢字は区別のため残す。
 */
const setKeyCache = new Map();
export function releaseSetKey(setCode) {
  const raw = String(setCode ?? '');
  let k = setKeyCache.get(raw);
  if (k === undefined) {
    const s = raw.normalize('NFKC').toUpperCase().replace(/[\s\-‐－ー_.・/]/g, '').replace(/^DM(?=.)/, '');
    k = s ? `DM${s}` : '';
    if (setKeyCache.size > 5000) setKeyCache.clear();
    setKeyCache.set(raw, k);
  }
  return k;
}

/**
 * setRelease.json の date（"YYYY-MM" / "YYYY" / null）を並べ替え用の値にする。
 * 年月 → 年*100+月、年だけ → 年*100+13（年末扱い）、不明 → null
 */
export function releaseRank(date) {
  if (typeof date !== 'string') return null;
  let m = date.match(/^(\d{4})-(\d{2})$/);
  if (m) {
    const mo = Number(m[2]);
    return mo >= 1 && mo <= 12 ? Number(m[1]) * 100 + mo : null;
  }
  m = date.match(/^(\d{4})$/);
  return m ? Number(m[1]) * 100 + YEAR_ONLY_MONTH : null;
}

/**
 * setRelease.json の中身から、セット記号 → { rank, year } の表を作る。形式が違えば null
 * @param {unknown} json
 * @returns {Map<string, { rank: number, year: number }> | null}
 */
export function buildReleaseIndex(json) {
  const sets = json && typeof json === 'object' ? /** @type {any} */ (json).sets : null;
  if (!sets || typeof sets !== 'object') return null;
  const idx = new Map();
  for (const [code, v] of Object.entries(sets)) {
    const rank = releaseRank(v && typeof v === 'object' ? v.date : null);
    const key = releaseSetKey(code);
    if (rank != null && key) idx.set(key, { rank, year: Math.floor(rank / 100) });
  }
  return idx;
}

/** カードのセット記号から発売時期を引く。不明なら null */
export function releaseOf(setCode, index) {
  if (!index) return null;
  return index.get(releaseSetKey(setCode)) ?? null;
}

/** 表にある発売年の範囲（年の絞り込みの選択肢用） */
export function releaseYears(index) {
  if (!index || !index.size) return [];
  let min = Infinity, max = -Infinity;
  for (const { year } of index.values()) { if (year < min) min = year; if (year > max) max = year; }
  const out = [];
  for (let y = min; y <= max; y++) out.push(y);
  return out;
}

/** カードリスト番号の並べ替え用の値（例: "12/77" → {prefix:'', n:12}、"S4/S10" → {prefix:'S', n:4}、"㊙5/㊙24" → {prefix:'㊙', n:5}） */
const numKeyCache = new Map();
export function numberSortKey(number) {
  const raw = String(number ?? '');
  let k = numKeyCache.get(raw);
  if (!k) {
    const m = raw.replace(/\s/g, '').toUpperCase().match(/^([^\d/]*)(\d+)/);
    k = Object.freeze({ prefix: m?.[1] ?? '', n: m ? Number(m[2]) : 9999 });
    if (numKeyCache.size > 50000) numKeyCache.clear();
    numKeyCache.set(raw, k);
  }
  return k;
}

const collator = new Intl.Collator('ja');
const numericCollator = new Intl.Collator('ja', { numeric: true });

/** 同じセット内での番号順 */
function compareNumber(a, b) {
  const ka = numberSortKey(a), kb = numberSortKey(b);
  return collator.compare(ka.prefix, kb.prefix) || ka.n - kb.n;
}

/** パック・番号順（従来の並び） */
export function comparePackNumber(a, b) {
  return collator.compare(a.setCode, b.setCode) || compareNumber(a.number, b.number);
}

/**
 * 収録順の比較（発売年月 → セット記号 → セット内番号）。不明は dir に関係なく末尾。
 * dir: 1 = 昇順（古い順）、-1 = 降順（新しい順）
 */
export function compareRelease(a, b, index, dir = 1) {
  const ra = releaseOf(a.setCode, index)?.rank ?? null;
  const rb = releaseOf(b.setCode, index)?.rank ?? null;
  if (ra == null && rb != null) return 1;
  if (ra != null && rb == null) return -1;
  const r = (ra ?? 0) - (rb ?? 0)
    || numericCollator.compare(releaseSetKey(a.setCode), releaseSetKey(b.setCode))
    || compareNumber(a.number, b.number);
  return r * dir;
}

// ---- レアリティ ----

/** 選択肢の並び（よく見る5種を先に、特殊レアリティはその後） */
export const RARITY_ORDER = [
  'SR', 'VR', 'R', 'U', 'C',
  'DMR', 'OR', 'MAS', 'LEG', 'KGM', 'KGR', 'VIC', 'WVC', 'SPR', 'DSR', 'MDG', 'MDS', 'MHZ', 'MSZ', 'MSS', 'DG',
];
/** レアリティなし（空欄・"-"）をまとめる値 */
export const NO_RARITY = '-';

export function rarityKey(rarity) {
  const r = String(rarity ?? '').trim().toUpperCase();
  return r === '' || r === '-' || r === '－' ? NO_RARITY : r;
}

/** 所持カードに実在するレアリティを、選択肢の順に並べる（なしは最後） */
export function rarityOptions(cards) {
  const found = new Set(cards.map((c) => rarityKey(c.rarity)));
  const rank = (r) => (r === NO_RARITY ? 1e6 : RARITY_ORDER.includes(r) ? RARITY_ORDER.indexOf(r) : 1e3);
  return [...found].sort((a, b) => rank(a) - rank(b) || collator.compare(a, b));
}

// ---- カードの種類 ----

/** "クリーチャー / 呪文" → ["クリーチャー", "呪文"] */
export function cardTypesOf(type) {
  return String(type ?? '').split(/\s*\/\s*/).map((t) => t.trim()).filter(Boolean);
}

/** 所持カードに実在する種類を、基本の種類の順（baseOrder）→ その他は名前順に並べる */
export function typeOptions(cards, baseOrder = []) {
  const found = new Set();
  for (const c of cards) for (const t of cardTypesOf(c.type)) found.add(t);
  const rank = (t) => (baseOrder.includes(t) ? baseOrder.indexOf(t) : 1e3);
  return [...found].sort((a, b) => rank(a) - rank(b) || collator.compare(a, b));
}

// ---- 絞り込み ----

/**
 * 刷1枚が絞り込み条件に合うか。
 * f: { kw, civs, civMode, costMin, costMax, types, rarities, setCode, yearFrom, yearTo }
 *   （数値は null で「指定なし」、配列は空で「指定なし」）
 * ctx: { index, inPlace?: (card) => boolean }
 */
export function matchesFilters(c, f, ctx = {}) {
  if (ctx.inPlace && !ctx.inPlace(c)) return false;
  const kw = (f.kw ?? '').trim().toLowerCase();
  if (kw && ![c.name, c.race, c.memo, c.setCode, c.number].some((s) => String(s ?? '').toLowerCase().includes(kw))) return false;
  if (f.costMin != null || f.costMax != null) {
    if (c.cost == null || c.cost < (f.costMin ?? -Infinity) || c.cost > (f.costMax ?? Infinity)) return false;
  }
  if (f.types?.length) {
    const ts = cardTypesOf(c.type);
    if (!f.types.some((t) => ts.includes(t))) return false;
  }
  if (f.rarities?.length && !f.rarities.includes(rarityKey(c.rarity))) return false;
  if (f.setCode && c.setCode !== f.setCode) return false;
  if (f.yearFrom != null || f.yearTo != null) {
    const y = releaseOf(c.setCode, ctx.index)?.year;
    if (y == null || y < (f.yearFrom ?? -Infinity) || y > (f.yearTo ?? Infinity)) return false;
  }
  const civs = f.civs ?? [];
  const mode = f.civMode ?? 'any';
  if (mode === 'mono' && c.civilizations.length !== 1) return false;
  if (mode === 'multi' && c.civilizations.length < 2) return false;
  if (civs.length) {
    if (mode === 'all') {
      if (!civs.every((x) => c.civilizations.includes(x))) return false;
    } else if (!civs.some((x) => c.civilizations.includes(x))) return false;
  }
  return true;
}

// ---- まとめ表示と並べ替え ----

/**
 * 一覧の1件。刷ごと表示なら prints は1枚、まとめ表示なら同名の刷すべて。
 * @typedef {{ key: string, rep: any, prints: any[], total: number }} Entry
 */

const countOf = (c) => (typeof c.count === 'number' && c.count > 0 ? c.count : 0);

/** 刷ごとの表示（従来どおり） */
export function toPrintEntries(cards) {
  return cards.map((c) => ({ key: c.id, rep: c, prints: [c], total: countOf(c) }));
}

/**
 * 同名カード（normName が同じ）をまとめる。
 * - prints は収録順（古い順、不明は末尾）
 * - 代表（rep: 絵・コスト等の表示に使う）は一番多く持っている刷。同数なら収録順で古い刷
 * - total は prints の枚数の合計
 */
export function groupEntries(cards, normName, index) {
  const map = new Map();
  for (const c of cards) {
    const k = normName(c.name) || c.id;
    const arr = map.get(k);
    if (arr) arr.push(c);
    else map.set(k, [c]);
  }
  const out = [];
  for (const [key, prints] of map) {
    prints.sort((a, b) => compareRelease(a, b, index, 1) || collator.compare(a.id, b.id));
    let rep = prints[0];
    for (const p of prints) if (countOf(p) > countOf(rep)) rep = p;
    out.push({ key: `name:${key}`, rep, prints, total: prints.reduce((s, p) => s + countOf(p), 0) });
  }
  return out;
}

/** 集計（○種 / ○枚）。まとめ表示なら「種」は名前の数 */
export function summarize(entries) {
  return { kinds: entries.length, count: entries.reduce((s, e) => s + e.total, 0) };
}

/** prints の中で、比較関数で一番前に来るもの */
function firstBy(prints, cmp) {
  let best = prints[0];
  for (const p of prints) if (cmp(p, best) < 0) best = p;
  return best;
}

/**
 * 一覧の並べ替え。sortKey: cost | name | createdAt | count | number | power | release | price
 * price は priceIndex（buildPriceIndex の結果）を使う。未調査は dir に関係なく末尾。
 * まとめ表示での値:
 * - count: 合計枚数
 * - createdAt: 一番最近登録した刷の日時
 * - number: パック・番号順で一番前の刷
 * - release: 一番古い刷（初収録）。発売時期の分かる刷が1つも無いグループは末尾
 * - cost / power / name: 代表の刷（同名なので基本的に同じ）
 * - price: 1枚あたりの価格（同額なら小計＝合計枚数分の額）
 * 同じ値どうしは名前順 → キー順で安定させる。
 */
export function sortEntries(entries, sortKey, desc, index, priceIndex = null) {
  const dir = desc ? -1 : 1;
  const prep = entries.map((e) => ({
    e,
    created: Math.max(...e.prints.map((p) => p.createdAt ?? 0)),
    firstPack: e.prints.length > 1 ? firstBy(e.prints, comparePackNumber) : e.rep,
    firstRel: e.prints.length > 1 ? firstBy(e.prints, (a, b) => compareRelease(a, b, index, 1)) : e.rep,
    price: sortKey === 'price' ? entryPrice(e, priceIndex) : null,
  }));
  prep.sort((x, y) => {
    const a = x.e, b = y.e;
    let r = 0;
    switch (sortKey) {
      case 'cost': r = ((a.rep.cost ?? 999) - (b.rep.cost ?? 999)) * dir; break;
      case 'power': r = ((a.rep.power ?? -1) - (b.rep.power ?? -1)) * dir; break;
      case 'count': r = (a.total - b.total) * dir; break;
      case 'createdAt': r = (x.created - y.created) * dir; break;
      case 'name': r = collator.compare(a.rep.name, b.rep.name) * dir; break;
      case 'number': r = comparePackNumber(x.firstPack, y.firstPack) * dir; break;
      case 'release': r = compareRelease(x.firstRel, y.firstRel, index, dir); break;
      case 'price': {
        const pa = x.price.unit, pb = y.price.unit;
        if (pa == null || pb == null) { r = pa == null ? (pb == null ? 0 : 1) : -1; break; }
        r = ((pa - pb) || (x.price.subtotal - y.price.subtotal)) * dir;
        break;
      }
    }
    return r || collator.compare(a.rep.name, b.rep.name) || collator.compare(a.key, b.key);
  });
  return prep.map((p) => p.e);
}

// ---- 価格（public/data/prices.json） ----
//
// 決めごと:
// - 価格は名前単位（normName で表記ゆれを吸収）。刷違い・別イラストも同じ価格として扱う。
// - 使うのは snapshots の最後（最新）。古いスナップショットは将来の前回比表示用に残してある。
// - 価格が分からない（未調査・壊れた値）は null。0円とは区別する。
// - 価格順は 1枚あたりの価格で並べる（まとめ表示でも同じ。同額なら小計で、さらに名前順）。
//   未調査は昇順でも降順でも常に末尾（収録順の「不明」と同じ扱い）。

/**
 * prices.json の中身から、名前 → 1枚あたり価格 の表を作る。形式が違えば null
 * @param {unknown} json
 * @param {(s: string) => string} normName
 */
export function buildPriceIndex(json, normName) {
  const snaps = json && typeof json === 'object' ? /** @type {any} */ (json).snapshots : null;
  if (!Array.isArray(snaps) || !snaps.length) return null;
  const snap = snaps.at(-1);
  if (!snap || typeof snap !== 'object' || !snap.prices || typeof snap.prices !== 'object') return null;
  const byName = new Map();
  for (const [name, v] of Object.entries(snap.prices)) {
    const price = v && typeof v === 'object' ? v.price : v;
    const k = normName(name);
    if (!k || typeof price !== 'number' || !Number.isFinite(price) || price < 0) continue;
    byName.set(k, Math.round(price));
  }
  return {
    date: typeof snap.date === 'string' ? snap.date : '',
    source: typeof snap.source === 'string' ? snap.source : '',
    note: typeof snap.note === 'string' ? snap.note : '',
    byName,
    normName,
  };
}

/** カード名から1枚あたりの価格を引く。未調査・表なしは null */
export function priceOf(name, pi) {
  if (!pi) return null;
  return pi.byName.get(pi.normName(String(name ?? ''))) ?? null;
}

/** 一覧1件の価格: { unit: 1枚あたり, subtotal: 1枚あたり×枚数 }。未調査はどちらも null */
export function entryPrice(e, pi) {
  const unit = priceOf(e.rep.name, pi);
  return { unit, subtotal: unit == null ? null : unit * e.total };
}

/**
 * 資産の集計。cards は刷ごとのカード（まとめた Entry でも可: total を枚数として使う）。
 * value: 調査済み分の合計額、pricedCount: 調査済みの枚数、count: 全枚数
 */
export function priceSummary(items, pi) {
  let value = 0, pricedCount = 0, count = 0;
  for (const it of items) {
    const n = 'prints' in it ? it.total : countOf(it);
    const unit = priceOf('prints' in it ? it.rep.name : it.name, pi);
    count += n;
    if (unit != null) { value += unit * n; pricedCount += n; }
  }
  return { value, pricedCount, count };
}
