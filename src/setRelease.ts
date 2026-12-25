/**
 * セット記号 → 発売年月の表（public/data/setRelease.json）を読み込む。
 * 読み込めなかったときは null のまま（一覧は動き、収録順・発売年の絞り込みだけ使えなくなる）。
 */
import { useEffect, useState } from 'react';
import { buildReleaseIndex, type ReleaseIndex } from '../shared/collectionView.mjs';

let cached: Promise<ReleaseIndex | null> | null = null;

export function loadSetRelease(): Promise<ReleaseIndex | null> {
  cached ??= (async () => {
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}data/setRelease.json`, { cache: 'no-cache' });
      if (!res.ok) return null;
      const idx = buildReleaseIndex(await res.json());
      return idx && idx.size ? idx : null;
    } catch {
      return null; // オフラインで未キャッシュ・形式違いなど
    }
  })();
  // 失敗したら次に一覧を開いたときにもう一度試す
  cached.then((r) => { if (!r) cached = null; });
  return cached;
}

/** undefined = 読み込み中、null = 使えない */
export function useSetRelease(): ReleaseIndex | null | undefined {
  const [idx, setIdx] = useState<ReleaseIndex | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    loadSetRelease().then((r) => { if (alive) setIdx(r); });
    return () => { alive = false; };
  }, []);
  return idx;
}
