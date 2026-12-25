// 所持枚数の扱い（ブラウザ API に依存しない純粋関数）。
// アプリ（src/db.ts）と確認用スクリプト（scripts/check-owned-count.mjs）の両方から使う。
//
// 方針: 所持枚数が 0 以下になったカードは、所持記録（cards）ごと消す。
// 「箱に入っている＝持っている」なので、所持記録を消すときはそのカードを箱（boxItems）からも外す。
// デッキ（deckItems）は「組みたいカードのリスト」なので残す（不足計算では所持0として扱われる）。

/**
 * 所持記録として残す枚数か（1枚以上の有限の数）
 * @param {unknown} count
 */
export function isOwnedCount(count) {
  return typeof count === 'number' && Number.isFinite(count) && count > 0;
}

/**
 * 増減したあとの所持枚数（0 未満にはしない。数でない値は 0 として扱う）
 * @param {unknown} current
 * @param {number} delta
 */
export function nextOwnedCount(current, delta) {
  const cur = isOwnedCount(current) ? /** @type {number} */ (current) : 0;
  const d = Number.isFinite(delta) ? delta : 0;
  return Math.max(0, cur + d);
}

/**
 * 所持枚数を書き込むときにすること。0 以下なら記録を消し、それ以外は枚数を書く
 * @param {unknown} count
 * @returns {{ action: 'delete' } | { action: 'put', count: number }}
 */
export function ownedWrite(count) {
  return isOwnedCount(count) ? { action: 'put', count: /** @type {number} */ (count) } : { action: 'delete' };
}

/**
 * 取り込むデータ（書き出しファイル・同期ファイル）から、所持枚数 0 以下のカードを除く。
 * 除いたカードは箱からも外す（デッキは残す）。
 * @template {{ id: string, count?: unknown }} C
 * @template {{ cardId: string }} B
 * @param {C[]} cards
 * @param {B[] | undefined} boxItems
 * @returns {{ cards: C[], boxItems: B[] | undefined, removedIds: string[] }}
 */
export function dropEmptyOwned(cards, boxItems) {
  const keep = [];
  const removedIds = [];
  for (const c of cards) {
    if (isOwnedCount(c.count)) keep.push(c);
    else removedIds.push(c.id);
  }
  const removed = new Set(removedIds);
  return {
    cards: keep,
    boxItems: boxItems && boxItems.filter((b) => !removed.has(b.cardId)),
    removedIds,
  };
}
