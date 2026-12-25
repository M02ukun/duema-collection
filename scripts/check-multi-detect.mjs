// 「まとめて撮る」のカード位置検出（shared/cardRegions.mjs）を Node で確かめる。
//
//   node scripts/check-multi-detect.mjs [写真 [期待枚数]]... [--verbose]
//
// - 写真を渡すと、アプリと同じく長辺 640px に縮小して検出し、見つかった枚数と各 box（元画像の座標）を出す。
//   写真ごとに期待枚数を続けて書くと、枚数が違ったときに失敗扱いにする
// - 写真がなくても、スクリプト内で作る合成シーン（無地の机にカードらしい長方形を並べたもの）で
//   検出数を確かめる。こちらは毎回必ず実行する
//   合成シーンでは枚数だけでなく、各カードの外枠と検出した box が十分重なる（IoU 0.7 以上）ことも確かめる
//   （カードのイラスト欄だけを1枚と見誤っても枚数は合ってしまうため）
// - 重複の除去（dedupeQuads）も、四角形を直接与えるケースで確かめる（同じカードの取り直し・カードの一部・
//   2枚がくっついた四角形は1つにまとめ、同じカードを2枚並べた・少し重ねた2枚は消さないこと）
// - --repeat N を付けると、各写真・シーンを N 回検出して所要時間の中央値と初回を出す（速度の比較用）
// - どれか1つでも期待と違えば終了コード 1
import sharp from 'sharp';
import { dedupeQuads, findCardRegionsCore } from '../shared/cardRegions.mjs';

const MAXDIM = 640;
const args = process.argv.slice(2);
const verbose = args.includes('--verbose');
const ri = args.indexOf('--repeat');
const repeat = ri >= 0 ? Math.max(1, Number(args[ri + 1]) || 1) : 1;
const rest = args.filter((a, i) => a !== '--verbose' && (ri < 0 || (i !== ri && i !== ri + 1)));
let failed = false;

/** 2つの box（x, y, w, h）の IoU */
function iou(a, b) {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  return inter / (a.w * a.h + b.w * b.h - inter);
}

function report(name, regions, expected, ms, W, H, dbg, truth, times) {
  let ok = expected == null || regions.length === expected;
  // 正解の外枠ごとに、いちばんよく重なる検出 box を探す
  const bad = (truth ?? []).filter((t) => Math.max(0, ...regions.map((r) => iou(r.box, t))) < 0.7);
  if (bad.length) ok = false;
  if (!ok) failed = true;
  const t = times && times.length > 1
    ? `初回 ${times[0].toFixed(0)}ms・中央値 ${[...times].sort((a, b) => a - b)[times.length >> 1].toFixed(0)}ms（${times.length}回）`
    : `${ms.toFixed(0)}ms`;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}: ${regions.length}枚${expected != null ? `（期待 ${expected}）` : ''} ${t}`);
  for (const r of regions) {
    const b = r.box;
    console.log(`       box x=${Math.round(b.x)} y=${Math.round(b.y)} w=${Math.round(b.w)} h=${Math.round(b.h)}  fill=${r.fill.toFixed(2)} aspect=${r.aspect.toFixed(2)}`);
  }
  for (const t of bad) console.log(`       形が合わない: 正解 x=${Math.round(t.x)} y=${Math.round(t.y)} w=${Math.round(t.w)} h=${Math.round(t.h)} に重なる box がない`);
  if (verbose && dbg) {
    for (const c of dbg.comps) {
      if (c.n < W * H * 0.005) continue;
      console.log(`       候補 ${JSON.stringify(c.param)} n=${c.n} fill=${c.fill.toFixed(2)} aspect=${c.aspect.toFixed(2)} box=${c.box.join(',')}`);
    }
  }
}

function run(name, rgba, W, H, scale, expected, truth) {
  const dbg = verbose ? { comps: [] } : undefined;
  const times = [];
  let regions;
  for (let k = 0; k < repeat; k++) {
    const t = performance.now();
    regions = findCardRegionsCore(rgba, W, H, scale, k === 0 ? dbg : undefined);
    times.push(performance.now() - t);
  }
  report(name, regions, expected, times[0], W, H, dbg, truth, times);
  return regions;
}

// ---- 実写真 ----
for (let i = 0; i < rest.length; i++) {
  const file = rest[i];
  const expected = rest[i + 1] != null && /^\d+$/.test(rest[i + 1]) ? Number(rest[++i]) : null;
  // ブラウザの <img> と同じく EXIF の向きを反映してから縮小する
  const img = sharp(file).rotate();
  const { data, info } = await img.clone().raw().ensureAlpha().toBuffer({ resolveWithObject: true });
  const s = Math.min(1, MAXDIM / Math.max(info.width, info.height));
  const W = Math.round(info.width * s), H = Math.round(info.height * s);
  const small = await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
    .resize(W, H, { fit: 'fill' }).raw().toBuffer();
  run(`${file} (${info.width}x${info.height})`, small, W, H, s, expected);
}

// ---- 合成シーン ----
// 乱数は毎回同じ列にする（結果を再現できるように）
let seed = 12345;
const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

/** 無地の机（少しノイズ入り）に、カードらしい長方形（枠＋中に絵柄と文字のような模様）を置いた画像を作る */
function scene(W, H, bgColor, cards, noise = 6) {
  const px = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const n = (rand() - 0.5) * 2 * noise;
    px[i * 4] = bgColor[0] + n; px[i * 4 + 1] = bgColor[1] + n; px[i * 4 + 2] = bgColor[2] + n; px[i * 4 + 3] = 255;
  }
  for (const c of cards) {
    const { cx, cy, w, h, angle = 0, frame = [200, 200, 205] } = c;
    const cs = Math.cos(angle), sn = Math.sin(angle);
    // 絵柄は色の違うマス目、文字欄は明るい地に細い横線。tile を渡すと同じ絵柄にする（同じカードを並べた場合）
    const tile = c.tile ?? Array.from({ length: 30 }, () => [rand() * 255, rand() * 255, rand() * 255]);
    // 光り物（foil）: 枠の内側全面に、画素ごとに色の変わる明るい虹色のざらつきと斜めの縞を入れる
    // （実物の箔押しと同じく、カードの中が全面エッジになる）。glare: カードの上の白い反射（中心 gu, gv・半径 gr はカードの幅に対する割合）
    const ph = c.foil ? rand() * 6.3 : 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const u = (x - cx) * cs + (y - cy) * sn, v = -(x - cx) * sn + (y - cy) * cs;
      if (Math.abs(u) > w / 2 || Math.abs(v) > h / 2) continue;
      const fu = u / w + 0.5, fv = v / h + 0.5;
      let col = frame;
      const inner = fu > 0.06 && fu < 0.94 && fv > 0.04 && fv < 0.96;
      if (c.foil && inner) {
        const t = (u + v) * 0.35 + ph;
        const k = 0.6 + 0.4 * Math.sin(t * 1.7);
        col = [0, 2.1, 4.2].map((o) => (120 + 120 * Math.sin(t + o)) * k + (rand() - 0.5) * 90);
      } else if (fu > 0.06 && fu < 0.94 && fv > 0.1 && fv < 0.56) col = tile[(Math.floor(fu * 5) + Math.floor(fv * 6) * 5) % 30];
      else if (fu > 0.06 && fu < 0.94 && fv > 0.6 && fv < 0.92) col = Math.floor(fv * h) % 4 === 0 && (Math.floor(fu * 9) % 3) ? [60, 60, 60] : [235, 235, 230];
      else if (fv <= 0.1 && fu > 0.06 && fu < 0.94) col = [40, 90, 170];
      if (c.glare) {
        const g = Math.hypot(fu - c.glare.gu, (fv - c.glare.gv) * h / w) / c.glare.gr;
        if (g < 1) col = col.map((q) => q + (255 - q) * (1 - g * g) * 0.9);
      }
      const i = (y * W + x) * 4;
      px[i] = col[0]; px[i + 1] = col[1]; px[i + 2] = col[2];
    }
  }
  return px;
}

/** cards を横一列（rows 段）に並べる配置を作る。gap はカード幅に対する間隔の割合 */
function grid(W, H, cols, rows, cw, gap, opts = {}) {
  const ch = cw * 88 / 63;
  const tw = cols * cw + (cols - 1) * cw * gap, th = rows * ch + (rows - 1) * cw * gap;
  const out = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    out.push({
      cx: (W - tw) / 2 + cw / 2 + c * cw * (1 + gap) + (rand() - 0.5) * 4,
      cy: (H - th) / 2 + ch / 2 + r * (ch + cw * gap) + (rand() - 0.5) * 4,
      w: cw, h: ch, angle: (opts.tilt ?? 0) * (rand() - 0.5), ...opts.card,
    });
  }
  return out;
}

/** 光り物を多く混ぜたカード（7 割が光り物、3 割に白い反射） */
const foilCard = () => ({ foil: rand() < 0.7, glare: rand() < 0.3 ? { gu: 0.2 + rand() * 0.6, gv: 0.2 + rand() * 0.6, gr: 0.25 + rand() * 0.2 } : undefined });

/** 横 5 枚 x 2 段を画面いっぱい（高さの 8 割強）に並べる。gaps は段ごとの間隔（カード幅に対する割合） */
function foilRows(W, H, gaps) {
  const cw = 74;
  return gaps.flatMap((gap, r) => grid(W, H / 2, 5, 1, cw, gap, { tilt: 0.04 }).map((c) => ({ ...c, cy: c.cy + r * (H / 2 - 4) + 4, ...foilCard() })));
}

/** 縦の写真に、横向きのカードを 2 列 x 5 段。左の列は接して並べる。右下の1枚だけ縦向き */
function foilCols(W, H) {
  const cl = 105, cs = cl * 63 / 88, out = [];
  for (let col = 0; col < 2; col++) for (let r = 0; r < 5; r++) {
    const gap = col === 0 ? 0 : 0.05 * cl;
    const upright = col === 1 && r === 4;
    out.push({
      cx: W / 2 + (col - 0.5) * (cl + 10) + (rand() - 0.5) * 3,
      cy: (H - 5 * cs - 4 * gap) / 2 + cs / 2 + r * (cs + gap) + (rand() - 0.5) * 2,
      w: upright ? cs : cl, h: upright ? cl : cs, angle: (rand() - 0.5) * 0.04, ...foilCard(),
    });
  }
  return out;
}

const SCENES = [
  // 無地の暗い机に、間をあけて横一列 5 枚（今回の写真と同じ並べ方の、素直な版）
  { name: '合成: 暗い机・横5枚・間隔あり', W: 640, H: 288, bg: [25, 25, 28], cards: () => grid(640, 288, 5, 1, 96, 0.25), expected: 5 },
  // 明るい木の机（ベージュ）に 2 段 × 3 枚
  { name: '合成: 明るい机・2段x3枚', W: 640, H: 480, bg: [190, 160, 120], cards: () => grid(640, 480, 3, 2, 120, 0.3), expected: 6 },
  // 少し傾けて置いた 4 枚
  { name: '合成: 白い机・4枚・少し傾き', W: 640, H: 360, bg: [225, 225, 220], cards: () => grid(640, 360, 4, 1, 110, 0.35, { tilt: 0.2 }), expected: 4 },
  // 縦長の写真に 1 枚だけ
  { name: '合成: 縦長・1枚', W: 360, H: 640, bg: [60, 70, 60], cards: () => grid(360, 640, 1, 1, 200, 0), expected: 1 },
  // 間隔が狭い（カード幅の 8%）横 4 枚
  { name: '合成: 暗い机・横4枚・間隔狭め', W: 640, H: 300, bg: [30, 30, 30], cards: () => grid(640, 300, 4, 1, 120, 0.08), expected: 4 },
  // ほぼ接するほど詰めて（カード幅の 3%）少し傾けた横 5 枚。間が太ったエッジで埋まり、エッジに沿って切らないと分かれない
  { name: '合成: 暗い机・横5枚・ほぼ接触', W: 640, H: 288, bg: [20, 20, 22], cards: () => grid(640, 288, 5, 1, 105, 0.03, { tilt: 0.06 }), expected: 5 },
  // 同じカード（同じ絵柄）を2枚、少し間をあけて並べた。重なりで重複を除いても2枚とも残ること
  { name: '合成: 同じカード2枚並び', W: 640, H: 360, bg: [28, 28, 30], cards: () => { const tile = Array.from({ length: 30 }, () => [rand() * 255, rand() * 255, rand() * 255]); return grid(640, 360, 2, 1, 150, 0.12, { card: { tile } }); }, expected: 2 },
  // 同じカードを4枚、狭い間隔（カード幅の 8%）で少し傾けて並べた
  // （同じ絵柄で 4% まで詰めると、変更前の検出でも真ん中の2枚がくっついて1枚になる。既知の弱点）
  { name: '合成: 同じカード4枚・間隔狭め', W: 640, H: 300, bg: [22, 22, 24], cards: () => { const tile = Array.from({ length: 30 }, () => [rand() * 255, rand() * 255, rand() * 255]); return grid(640, 300, 4, 1, 120, 0.08, { tilt: 0.05, card: { tile } }); }, expected: 4 },
  // 光り物（全面が虹色のざらつき＋白い反射）が大半の 10 枚を、画面いっぱいに大きく、狭い間隔（カード幅の 5%、
  // 640px 縮小で 3〜4px）で 2 段に並べた。間がエッジを太らせた分でふさがり、何枚もが1つのかたまりになりやすい
  { name: '合成: 光り物・大きいカード・2段x5枚・間隔狭め', W: 640, H: 288, bg: [18, 18, 20], cards: () => foilRows(640, 288, [0.05, 0.05]), expected: 10 },
  // 上の段は接して（間隔 0）並べた。間に机が見えないので、ほかのカードの大きさから枚数を割り出して分ける
  { name: '合成: 光り物・上の段は接して並べた2段x5枚', W: 640, H: 288, bg: [18, 18, 20], cards: () => foilRows(640, 288, [0, 0.05]), expected: 10 },
  // 縦の写真に横向き（長辺が水平）で 2 列 x 5 段。左の列は接して並べた（縦横混在の確認も兼ねて右下の1枚だけ縦向き）
  { name: '合成: 光り物・横向き2列x5段（縦の写真）', W: 288, H: 640, bg: [18, 18, 20], cards: () => foilCols(288, 640), expected: 10 },
  // カードなし（机だけ）。何も見つけないこと
  { name: '合成: 机だけ', W: 640, H: 360, bg: [120, 100, 80], cards: () => [], expected: 0, noise: 12 },
];

/** 傾けたカードの、画像の縦横に沿った外枠 */
function cardBox({ cx, cy, w, h, angle = 0 }) {
  const ex = (Math.abs(Math.cos(angle)) * w + Math.abs(Math.sin(angle)) * h) / 2;
  const ey = (Math.abs(Math.sin(angle)) * w + Math.abs(Math.cos(angle)) * h) / 2;
  return { x: cx - ex, y: cy - ey, w: 2 * ex, h: 2 * ey };
}

for (const sc of SCENES) {
  const cards = sc.cards();
  const px = scene(sc.W, sc.H, sc.bg, cards, sc.noise);
  run(sc.name, px, sc.W, sc.H, 1, sc.expected, cards.map(cardBox));
}

// ---- 重複の除去（四角形を直接与える） ----
/** 中心 (cx, cy)・幅 w・高さ h・傾き a の四角形の四隅（左上・右上・右下・左下） */
function rect(cx, cy, w, h, a = 0) {
  const c = Math.cos(a), s = Math.sin(a);
  return [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map(([u, v]) => ({ x: cx + u * c - v * s, y: cy + u * s + v * c }));
}
const DEDUPE = [
  // 実機で起きた「同じカードが2回」: 四隅がわずかにずれた同じカード。四隅の確かなほう（score 高）を残す
  { name: '同じカードの取り直し', items: [{ tag: 'a', quad: rect(200, 200, 126, 176), score: 0.6 }, { tag: 'b', quad: rect(204, 197, 120, 172, 0.03), score: 0.9 }], expect: ['b'] },
  // カード全体と、そのイラスト欄だけ（カードの一部）。カード全体を残す
  { name: 'カードとその一部', items: [{ tag: 'card', quad: rect(200, 200, 126, 176), score: 0.7 }, { tag: 'part', quad: rect(200, 175, 110, 80), score: 0.72 }], expect: ['card'] },
  // スリーブの外側と内側（大きさがほぼ同じ）。score が同じなら大きいほう（外側）を残す
  { name: 'スリーブの外と内', items: [{ tag: 'in', quad: rect(200, 200, 120, 168), score: 0.8 }, { tag: 'out', quad: rect(200, 200, 130, 180), score: 0.8 }], expect: ['out'] },
  // 2枚がくっついた四角形と、1枚ずつの四角形。1枚ずつを残す
  { name: '2枚がくっついた四角形', items: [{ tag: 'L', quad: rect(150, 200, 126, 176), score: 0.7 }, { tag: 'R', quad: rect(290, 200, 126, 176), score: 0.7 }, { tag: 'both', quad: rect(220, 200, 266, 176), score: 0.75 }], expect: ['L', 'R'] },
  // 同じカードを2枚、間をあけて並べた。どちらも残す
  { name: '同じカード2枚並び', items: [{ tag: 'L', quad: rect(150, 200, 126, 176), score: 0.7 }, { tag: 'R', quad: rect(285, 200, 126, 176), score: 0.7 }], expect: ['L', 'R'] },
  // 少し（幅の 15%）重ねて置いた2枚。どちらも残す
  { name: '少し重ねた2枚', items: [{ tag: 'L', quad: rect(150, 200, 126, 176), score: 0.7 }, { tag: 'R', quad: rect(257, 205, 126, 176, 0.05), score: 0.7 }], expect: ['L', 'R'] },
];
for (const t of DEDUPE) {
  const got = dedupeQuads(t.items).map((x) => x.tag);
  const ok = got.length === t.expect.length && t.expect.every((e) => got.includes(e));
  if (!ok) failed = true;
  console.log(`${ok ? 'OK  ' : 'FAIL'} 重複除去: ${t.name}: 残した ${got.join(',') || 'なし'}（期待 ${t.expect.join(',')}）`);
}

if (failed) {
  console.log('\n期待と違う結果がありました');
  process.exit(1);
}
console.log('\nすべて期待どおり');
