// 「セット#番号」形式の所持記録IDを公式カードIDへ統合する。
// 手入力フォームが以前、公式リストにあるカードでも makeCardId の「DM24BD6#29/60」形式で
// 記録していたため、デッキ項目の公式ID（dm24bd6-029）と一致せず、絵柄単位の不足計算で
// 未所持扱いになっていた。公式リストで引けるものは公式IDへ寄せ、同じ公式IDがあれば枚数を合算する。
// 実行時の検証: node scripts/check-card-id-merge.mjs
import { normNo, normSet } from './cardCode.mjs';

/** 「DM24BD6#29/60」のような、セット#番号形式のIDか */
export function isHashCardId(id) {
  return typeof id === 'string' && id.includes('#');
}

/** ハッシュ形式IDから公式リスト引き用のキー（normSet#normNo）を作る。形式が違えば null */
export function hashIdCodeKey(id) {
  if (!isHashCardId(id)) return null;
  const [set, ...rest] = id.split('#');
  const no = rest.join('#');
  if (!set || !no) return null;
  return `${normSet(set)}#${normNo(no)}`;
}

/**
 * 所持記録・箱・デッキ項目のハッシュ形式IDを公式IDへ統合する。
 * masterByCode: codeKey（normSet#normNo）→ 公式カード { id, set, no, img }
 * 公式リストで引けないハッシュ形式IDはそのまま残す。
 * 戻り値の merged は統合した記録の一覧 [{ from, to, count }]。
 */
export function mergeHashOwned(cards, boxItems, deckItems, masterByCode) {
  const resolve = (id, setCode, number) => {
    if (!isHashCardId(id)) return id;
    const key = hashIdCodeKey(id)
      ?? (setCode && number ? `${normSet(setCode)}#${normNo(number)}` : null);
    return (key && masterByCode.get(key)?.id) || id;
  };

  const merged = [];
  const byId = new Map();
  for (const c of cards) {
    const to = resolve(c.id, c.setCode, c.number);
    const master = to !== c.id ? masterByCode.get(hashIdCodeKey(c.id)) : null;
    if (to !== c.id) merged.push({ from: c.id, to, count: c.count });
    const renamed = to === c.id ? c : {
      ...c,
      id: to,
      setCode: master?.set ?? c.setCode,
      number: master?.no ?? c.number,
      img: master?.img ?? c.img,
    };
    const cur = byId.get(to);
    if (!cur) { byId.set(to, { ...renamed }); continue; }
    // 同じ公式IDの記録が既にある: 枚数を合算し、公式ID側の内容を残す
    const keep = cur.id === to && !isHashCardId(cur.id) ? cur : renamed;
    const other = keep === cur ? renamed : cur;
    byId.set(to, {
      ...keep,
      count: (cur.count ?? 0) + (renamed.count ?? 0),
      memo: keep.memo || other.memo || '',
      createdAt: Math.min(cur.createdAt ?? Infinity, renamed.createdAt ?? Infinity),
      updatedAt: Math.max(cur.updatedAt ?? 0, renamed.updatedAt ?? 0),
    });
  }

  const remapItems = (items, ownerKey) => {
    const map = new Map();
    for (const it of items) {
      const to = resolve(it.cardId);
      const next = to === it.cardId ? it : { ...it, cardId: to, id: `${it[ownerKey]}|${to}` };
      const cur = map.get(next.id);
      if (cur) cur.count += next.count;
      else map.set(next.id, { ...next });
    }
    return [...map.values()];
  };

  return {
    cards: [...byId.values()],
    boxItems: remapItems(boxItems ?? [], 'boxId'),
    deckItems: remapItems(deckItems ?? [], 'deckId'),
    merged,
  };
}
