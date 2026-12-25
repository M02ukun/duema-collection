/**
 * カード価格の調査結果（public/data/prices.json）を読み込む。
 * 価格の更新はファイルを差し替えて push する運用で、アプリは静的ファイルを読むだけ（メルカリには直接アクセスしない）。
 * 読み込めなかったときは null のまま（一覧は動き、価格の表示・総額・価格順だけ使えなくなる）。
 */
import { useEffect, useState } from 'react';
import { buildPriceIndex, type PriceIndex } from '../shared/collectionView.mjs';
import { normName } from '../shared/nameSearch.mjs';

let cached: Promise<PriceIndex | null> | null = null;

export function loadPrices(): Promise<PriceIndex | null> {
  cached ??= (async () => {
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}data/prices.json`, { cache: 'no-cache' });
      if (!res.ok) return null;
      const idx = buildPriceIndex(await res.json(), normName);
      return idx && idx.byName.size ? idx : null;
    } catch {
      return null; // オフラインで未キャッシュ・形式違いなど
    }
  })();
  // 失敗したら次に一覧を開いたときにもう一度試す
  cached.then((r) => { if (!r) cached = null; });
  return cached;
}

/** undefined = 読み込み中、null = 使えない */
export function usePrices(): PriceIndex | null | undefined {
  const [idx, setIdx] = useState<PriceIndex | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    loadPrices().then((r) => { if (alive) setIdx(r); });
    return () => { alive = false; };
  }, []);
  return idx;
}
