export interface CardRegionPt { x: number; y: number }
export interface CardRegion {
  /** 外枠（元画像の座標） */
  box: { x: number; y: number; w: number; h: number };
  /** 形への詰まり具合（0〜1） */
  fill: number;
  /** 縦横比（短辺÷長辺） */
  aspect: number;
  /** 縮小画像全体に対する面積の割合 */
  area: number;
  /** 縮小画像（W×H）でのマスク。lab[i] === id がこのかたまり */
  lab: Uint8Array;
  id: number;
  /** かたまりの四隅（左上・右上・右下・左下、元画像の座標） */
  quad: [CardRegionPt, CardRegionPt, CardRegionPt, CardRegionPt];
  W: number;
  H: number;
  /** 元画像 → 縮小画像の縮小率 */
  scale: number;
}
/** 2つの四角形の重なり。iou は共通部分÷合わせた面積、inner は共通部分÷小さいほうの面積 */
export declare function quadOverlap(a: CardRegionPt[], b: CardRegionPt[]): { iou: number; inner: number };
/** 同じ物理カードを指す検出（四角形が大きく重なるもの）を1つにする。残したものを元の順で返す */
export declare function dedupeQuads<T extends { quad: CardRegionPt[]; score: number }>(items: T[]): T[];
export interface CardRegionsDebug { mask?: Uint8Array; W?: number; H?: number; comps?: unknown[] }
export declare function findCardRegionsCore(
  rgba: Uint8Array | Uint8ClampedArray,
  W: number,
  H: number,
  scale?: number,
  debug?: CardRegionsDebug,
): CardRegion[];
