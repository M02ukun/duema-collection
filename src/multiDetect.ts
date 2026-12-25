/**
 * 1枚の写真に並べた複数のカードを見つける。
 *
 * 1. 長辺 640px に縮小し、カードのだいたいの場所（かたまり）を見つける（shared/cardRegions.mjs。Node の検証と同じ計算）
 * 2. かたまりの周りを少し広めに切り出し、1枚用の輪郭検出（detectCard）で四隅を正確に決める
 * 3. 四隅を決め直した結果、同じカードに寄ったもの（四角形が大きく重なるもの）は1つにする（dedupeQuads）
 */
import { detectCard, type Pt } from './cardDetect';
import { dedupeQuads, findCardRegionsCore, type CardRegionsDebug } from '../shared/cardRegions.mjs';

type Src = HTMLCanvasElement | HTMLImageElement;
// 位置探しは粗くてよいので縮小して速くする。スリーブのふち〜カードの枠の幅が数 px 残る大きさ
const MAXDIM = 640;

export interface Found {
  corners: [Pt, Pt, Pt, Pt];
  confidence: number;
  /** 大まかな位置（元画像の座標） */
  box: { x: number; y: number; w: number; h: number };
  /** 輪郭検出で四隅が取れず、かたまりの四隅をそのまま使った */
  fallback?: boolean;
}

function size(src: Src) {
  return src instanceof HTMLImageElement ? { w: src.naturalWidth, h: src.naturalHeight } : { w: src.width, h: src.height };
}

/** 写真を縮小して、カードのだいたいの場所（かたまり）を見つける。box・quad は元画像の座標 */
export function findCardRegions(src: Src, debug?: CardRegionsDebug) {
  const { w: W0, h: H0 } = size(src);
  const s = Math.min(1, MAXDIM / Math.max(W0, H0));
  const W = Math.round(W0 * s), H = Math.round(H0 * s);
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(src, 0, 0, W, H);
  return findCardRegionsCore(ctx.getImageData(0, 0, W, H).data, W, H, s, debug);
}

/**
 * 切り出し（warpCard。四隅を縦長のカードの左上・右上・右下・左下として引き伸ばす）に渡す四隅の並び。
 * 検出の四隅は写真の上下左右で決まるので、写真の中でカードが横向き（長辺が水平）だと、
 * そのままでは横長のカードを縦長に押しつぶしてしまう。そのときは並びを 90 度ずらして長辺を縦にする。
 * 90 度ずらす向き（カードの上が写真の右か左か）は四隅の形からは決まらないので、両方を返す。
 * どちらが正立かは、呼び出し側でAIの照合を両方で行い、1位の似ている度合いが高いほうを選ぶ。
 * - 根拠: 縦の写真に横向きで並べた10枚（scripts/check-illust-identify.mjs で確認）で、名前が正しく出た6枚は
 *   すべて正立の向きのほうが 1 位の似ている度合いが 0.022〜0.052 高かった（逆さまのイラストはどのカードにも似にくい）
 * - コストの円の位置（正立なら左上）で決める案は、光り物では円の周りも反射で色が乱れて読みにくいのでやめた
 * - 速さ: 横向きのカードだけAIの計算が1枚 2 回 → 4 回になる。縦向き（ふつうの撮り方）のカードは変わらない
 */
export function portraitOrders(c: Found['corners']): Found['corners'][] {
  const d = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
  if (d(c[0], c[1]) + d(c[3], c[2]) <= d(c[0], c[3]) + d(c[1], c[2])) return [c];
  // カードの上が写真の左（左下の角がカードの左上）／写真の右（右上の角がカードの左上）
  return [[c[3], c[0], c[1], c[2]], [c[1], c[2], c[3], c[0]]];
}

/** 写真の中のカードをすべて見つけ、それぞれの四隅を返す */
export function detectCards(src: Src): Found[] {
  const { w: W0, h: H0 } = size(src);
  const res: Found[] = [];
  for (const r of findCardRegions(src)) {
    // 周りを少し広めに切り出す。隣のカードの縁に引っぱられないよう、かたまりの外は塗りつぶす
    const m = 0.06 * Math.max(r.box.w, r.box.h);
    const x = Math.max(0, r.box.x - m), y = Math.max(0, r.box.y - m);
    const w = Math.min(W0, r.box.x + r.box.w + m) - x, h = Math.min(H0, r.box.y + r.box.h + m) - y;
    const c = document.createElement('canvas');
    const cs = Math.min(1, 900 / Math.max(w, h));
    c.width = Math.round(w * cs); c.height = Math.round(h * cs);
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(src, x, y, w, h, 0, 0, c.width, c.height);
    const im = g.getImageData(0, 0, c.width, c.height);
    const d = im.data;
    const pad = 3; // かたまりの縁より少し外までは残す（マスクの粗さの分）
    const inBlob = (px: number, py: number) => {
      const mx = Math.round(((px / cs + x) * r.scale)), my = Math.round(((py / cs + y) * r.scale));
      for (let dy = -pad; dy <= pad; dy++) for (let dx = -pad; dx <= pad; dx++) {
        const xx = mx + dx, yy = my + dy;
        if (xx >= 0 && yy >= 0 && xx < r.W && yy < r.H && r.lab[yy * r.W + xx] === r.id) return true;
      }
      return false;
    };
    for (let py = 0; py < c.height; py++) for (let px = 0; px < c.width; px++) {
      if (inBlob(px, py)) continue;
      const i = (py * c.width + px) * 4;
      d[i] = d[i + 1] = d[i + 2] = 128;
    }
    g.putImageData(im, 0, 0);
    const prior = {
      x: Math.min(r.quad[0].x, r.quad[3].x) - x, y: Math.min(r.quad[0].y, r.quad[1].y) - y,
      w: 0, h: 0,
    };
    prior.w = Math.max(r.quad[1].x, r.quad[2].x) - x - prior.x;
    prior.h = Math.max(r.quad[2].y, r.quad[3].y) - y - prior.y;
    const det = detectCard(c, { x: prior.x / w, y: prior.y / h, w: prior.w / w, h: prior.h / h }, undefined, { nested: false });
    const quadArea = (q: Pt[]) => Math.abs(q.reduce((s2, p, j) => { const n2 = q[(j + 1) % 4]; return s2 + p.x * n2.y - n2.x * p.y; }, 0)) / 2;
    const blobArea = quadArea(r.quad);
    const corners = det && det.confidence >= 0.4
      ? det.corners.map((p) => ({ x: p.x / cs + x, y: p.y / cs + y })) as Found['corners']
      : null;
    // 輪郭検出の結果が、かたまりと大きさが大きく違うときは、かたまりの四隅を使う
    if (corners && Math.abs(Math.log(quadArea(corners) / blobArea)) < 0.2) res.push({ corners, confidence: det!.confidence, box: r.box });
    else res.push({ corners: r.quad, confidence: 0.4, box: r.box, fallback: true });
  }
  // 別々のかたまりから、四隅を合わせ直した結果が同じカードに寄ることがある（同じカードが2回出る）ので、
  // 四角形が大きく重なるものは1つにする。輪郭検出で四隅が取れたもの（confidence 0.4 以上）を、
  // かたまりの四隅のままのもの（0.3 扱い）より優先する
  return dedupeQuads(res.map((f) => ({ f, quad: f.corners, score: f.fallback ? 0.3 : f.confidence }))).map((d) => d.f);
}
