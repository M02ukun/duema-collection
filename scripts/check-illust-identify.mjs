// 「まとめて撮る」のイラストだけの判別（src/identify.ts の identifyByIllust）を Node で確かめる。
//
//   node scripts/check-illust-identify.mjs 写真 [正解の名前...] [--repeat N] [--ocr-bench]
//
// - 写真からカードを見つけ（shared/cardRegions.mjs。アプリと同じく長辺 640px に縮小）、まっすぐに切り出して
//   （幅 1300px。アプリと同じ）、画像認識AI（DINOv2-small、onnxruntime-node）で全カードと照合する。
//   AIの入力はアプリと同じく「そのまま＋四辺 3% 内側」の2つで、カードごとに似ているほうを使う。
//   写真の中で横向きのカードは、アプリと同じく 90 度ずらした2通りで照合し、1位の似ている度合いが高い向きを使う
// - 確かさ（sure / check / notCard）は shared/illustJudge.mjs の illustVerdict で決める（アプリと同じ関数）。
//   参考として、枠の色（文明）の読み取り（src/costciv.ts の readCiv。canvas の代わりに画素の配列を渡す）が
//   1位のカードと合うかも表示する（アプリのイラストだけの判別では使わない。illustVerdict の説明）
// - 正解の名前を左から順に渡すと、1位の名前が合っているかを確かめる（ツインパクトは「 / 」の前の上側の名前だけでもよい）。
//   違えば終了コード 1
// - --repeat N: AIの照合を N 回くり返し、1枚あたりの時間の中央値を出す
// - --ocr-bench: 比較用に、旧経路が1枚ごとに使っていた文字の読み取り（Tesseract.js）を Node で1回ずつ動かして、
//   1回あたりの時間を出す（番号の帯・名前の帯・コストの数字）。ブラウザの時間ではない
//
// アプリとの違い（Node では canvas がないため）:
// - 四隅は、写真を縮小して見つけた「かたまり」の四隅をそのまま使う。アプリは更に輪郭検出（src/cardDetect.ts の detectCard）で
//   四隅を合わせ直すので、切り出しは少しずれる（アプリのほうが良くなる向き）
// - AIへの縮小は sharp（アプリは canvas の drawImage）なので、似ている度合いは小数第3位くらいずれることがある
import sharp from 'sharp';
import * as ort from 'onnxruntime-node';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dedupeQuads, findCardRegionsCore } from '../shared/cardRegions.mjs';
import { EMBED_SIZE, MODEL_FILE, pickVector, toInput } from '../shared/embed.mjs';
import { illustVerdict, summarizeTop } from '../shared/illustJudge.mjs';
import { costCivScore, readCiv } from '../src/costciv.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const ri = args.indexOf('--repeat');
const repeat = ri >= 0 ? Math.max(1, Number(args[ri + 1]) || 1) : 1;
const ocrBench = args.includes('--ocr-bench');
const rest = args.filter((a, i) => !a.startsWith('--') && (ri < 0 || i !== ri + 1));
const [file, ...truths] = rest;
if (!file) {
  console.log('使い方: node scripts/check-illust-identify.mjs 写真 [正解の名前...] [--repeat N] [--ocr-bench]');
  process.exit(2);
}
const AI_INSET = 0.03; // src/components/MultiPanel.tsx と同じ
const WARP_W = 1300; // MultiPanel の warpCard と同じ

// ---- カードリストと全カードの特徴 ----
const cards = JSON.parse(readFileSync(join(root, 'public/data/cards.json'), 'utf8')).cards;
const byId = new Map(cards.map((c) => [c.id, c]));
const meta = JSON.parse(readFileSync(join(root, 'public/data/embed.json'), 'utf8'));
if (meta.model !== MODEL_FILE) throw new Error(`embed.json のモデルが違います: ${meta.model}`);
const vecs = new Int8Array(readFileSync(join(root, 'public/data/embed.bin')).buffer.slice(0));
const { dim, ids } = meta;
const session = await ort.InferenceSession.create(join(root, 'public/models', MODEL_FILE));

async function embed(rgba, w, h) {
  const { data } = await sharp(rgba, { raw: { width: w, height: h, channels: 4 } })
    .resize(EMBED_SIZE, EMBED_SIZE, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  const input = new ort.Tensor('float32', toInput(data), [1, 3, EMBED_SIZE, EMBED_SIZE]);
  return pickVector(await session.run({ [session.inputNames[0]]: input }));
}

/** src/embed.ts の matchEmbed と同じ（入力ごとの似ている度合いの大きいほうを取り、上位 24 件） */
function search(qs, limit = 24) {
  const best = new Float32Array(ids.length).fill(-1);
  for (const q of qs) for (let i = 0; i < ids.length; i++) {
    let s = 0;
    const o = i * dim;
    for (let k = 0; k < dim; k++) s += q[k] * vecs[o + k];
    s /= 127;
    if (s > best[i]) best[i] = s;
  }
  const order = [];
  for (let i = 0; i < best.length; i++) {
    const v = best[i];
    if (order.length >= limit && !(v > best[order[order.length - 1]])) continue;
    let j = order.length;
    while (j > 0 && best[order[j - 1]] < v) j--;
    order.splice(j, 0, i);
    if (order.length > limit) order.pop();
  }
  return order.map((i) => ({ id: ids[i], sim: best[i] }));
}

// ---- 射影変換でまっすぐに切り出す（src/cardDetect.ts の warpCard と同じ計算） ----
function homography(from, to) {
  const A = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = from[i], { x: X, y: Y } = to[i];
    A.push([x, y, 1, 0, 0, 0, -x * X, -y * X, X]);
    A.push([0, 0, 0, x, y, 1, -x * Y, -y * Y, Y]);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k];
    }
  }
  return A.map((row, i) => row[8] / row[i]);
}
/** src/multiDetect.ts の portraitOrders と同じ（四隅の形が横長なら、並びを 90 度ずらした2通りを返す） */
function portraitOrders(c) {
  const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  if (d(c[0], c[1]) + d(c[3], c[2]) <= d(c[0], c[3]) + d(c[1], c[2])) return [c];
  return [[c[3], c[0], c[1], c[2]], [c[1], c[2], c[3], c[0]]];
}

function warp(src, sw, sh, corners, width) {
  const height = Math.round(width * 88 / 63);
  const Hm = homography([{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }], corners);
  const o = new Uint8ClampedArray(width * height * 4);
  for (let v = 0; v < height; v++) for (let u = 0; u < width; u++) {
    const d = Hm[6] * u + Hm[7] * v + 1;
    const x = (Hm[0] * u + Hm[1] * v + Hm[2]) / d, y = (Hm[3] * u + Hm[4] * v + Hm[5]) / d;
    const x0 = Math.max(0, Math.min(sw - 2, Math.floor(x))), y0 = Math.max(0, Math.min(sh - 2, Math.floor(y)));
    const fx = Math.max(0, Math.min(1, x - x0)), fy = Math.max(0, Math.min(1, y - y0));
    const i00 = (y0 * sw + x0) * 4, i10 = i00 + 4, i01 = i00 + sw * 4, i11 = i01 + 4, j = (v * width + u) * 4;
    for (let c = 0; c < 3; c++) o[j + c] = (src[i00 + c] * (1 - fx) + src[i10 + c] * fx) * (1 - fy) + (src[i01 + c] * (1 - fx) + src[i11 + c] * fx) * fy;
    o[j + 3] = 255;
  }
  return { data: o, width, height };
}

/** readCiv に渡す、canvas の代わり（width・height と getImageData だけ） */
function fakeCanvas({ data, width, height }) {
  return {
    width, height,
    getContext: () => ({
      getImageData(sx, sy, w, h) {
        const out = new Uint8ClampedArray(w * h * 4);
        for (let y = 0; y < h; y++) out.set(data.subarray(((sy + y) * width + sx) * 4, ((sy + y) * width + sx + w) * 4), y * w * 4);
        return { data: out, width: w, height: h };
      },
    }),
  };
}

/** 四辺を ins だけ内側に切る（src/namerec.ts の cropCard と同じく幅 448px にする） */
async function inset({ data, width, height }, ins) {
  const l = Math.round(width * ins), t = Math.round(height * ins);
  const w = Math.round(width * (1 - 2 * ins)), h = Math.round(height * (1 - 2 * ins));
  const H448 = Math.round(448 * h / w);
  const buf = await sharp(Buffer.from(data.buffer), { raw: { width, height, channels: 4 } })
    .extract({ left: l, top: t, width: w, height: h }).resize(448, H448, { fit: 'fill' }).raw().toBuffer();
  return { data: buf, width: 448, height: H448 };
}

const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];

// ---- 写真 → カードの位置 ----
const { data: full, info } = await sharp(file).rotate().raw().ensureAlpha().toBuffer({ resolveWithObject: true });
const s = Math.min(1, 640 / Math.max(info.width, info.height));
const W = Math.round(info.width * s), H = Math.round(info.height * s);
const small = await sharp(full, { raw: { width: info.width, height: info.height, channels: 4 } }).resize(W, H, { fit: 'fill' }).raw().toBuffer();
const regions = dedupeQuads(findCardRegionsCore(small, W, H, s).map((r) => ({ r, quad: r.quad, score: 0.3 }))).map((d) => d.r)
  // 左から順に（正解の名前と並びを合わせる）
  .sort((a, b) => a.box.x - b.box.x);
console.log(`${file}: ${regions.length}枚見つかりました`);

let failed = false;
const tAll = { warp: [], civ: [], ai: [], search: [], total: [] };
let aiRuns = 0;
const warped = [];
for (const [i, r] of regions.entries()) {
  const t0 = performance.now();
  // 写真の中で横向きのカードは、正立の向きが2通りあるので両方切り出す（src/multiDetect.ts の portraitOrders と同じ）
  const views = portraitOrders(r.quad).map((q) => warp(full, info.width, info.height, q, WARP_W));
  const t1 = performance.now();
  // ---- ここから identifyByIllust と同じ処理（枠の色は参考の表示用で、アプリでは読まない） ----
  const aiTimes = [];
  let qss;
  for (let k = 0; k < repeat; k++) {
    const ta = performance.now();
    qss = [];
    for (const v of views) {
      const qs = [];
      for (const x of [v, await inset(v, AI_INSET)]) { qs.push(await embed(x.data, x.width, x.height)); aiRuns++; }
      qss.push(qs);
    }
    aiTimes.push(performance.now() - ta);
  }
  const t3 = performance.now();
  // 向きが2通りあるときは、1位の似ている度合いが高いほうを正立とみなす（MultiPanel と同じ）
  const tops = qss.map((qs) => search(qs));
  const vi = tops.reduce((b, t, j) => (t[0].sim > tops[b][0].sim ? j : b), 0);
  const top = tops[vi], card = views[vi];
  const t4 = performance.now();
  warped.push(card);
  const t2 = performance.now();
  const civ = readCiv(fakeCanvas(card));
  tAll.civ.push(performance.now() - t2);
  const sm = summarizeTop(top, (id) => byId.get(id)?.name);
  const civOnly = { cost: null, ...civ };
  const aiTop = byId.get(sm.aiId);
  const civOk = !aiTop || costCivScore(civOnly, aiTop) >= 0;
  const verdict = illustVerdict({ aiName: sm.aiName, topSim: sm.topSim, margin: sm.margin });
  tAll.warp.push(t1 - t0); tAll.ai.push(median(aiTimes)); tAll.search.push(t4 - t3);
  tAll.total.push((t1 - t0) + median(aiTimes) + (t4 - t3));
  const truth = truths[i];
  const ok = truth == null ? null : sm.aiName === truth || sm.aiName?.split(' / ')[0] === truth;
  if (ok === false) failed = true;
  const prints = cards.filter((c) => c.name === sm.aiName).length;
  console.log(`${ok == null ? '    ' : ok ? 'OK  ' : 'FAIL'} ${i + 1}: ${sm.aiName}（${aiTop?.set} ${aiTop?.no}・同名${prints}刷）`
    + ` sim=${sm.topSim.toFixed(3)} 差=${sm.margin.toFixed(3)}（次点 ${sm.otherName}）`
    + (views.length > 1 ? ` 横向き→${vi ? 'カードの上が写真の右' : 'カードの上が写真の左'}（1位 ${tops.map((t) => t[0].sim.toFixed(3)).join('/')}）` : '')
    + ` （参考: 枠の色の読み取り=${civOk ? '合う' : '食い違い'}） → ${verdict}`
    + (truth != null && !ok ? `  正解: ${truth}` : ''));
}
console.log(`\nAIの計算: ${aiRuns / repeat}回（1枚2回、横向きのカードは4回）・文字の読み取り: 0回`);
const fmt = (xs) => `中央値 ${median(xs).toFixed(0)}ms`;
console.log(`1枚あたり（Node）: 切り出し ${fmt(tAll.warp)}・AI（2回、横向きは4回） ${fmt(tAll.ai)}・全カードとの照合 ${fmt(tAll.search)}・計 ${fmt(tAll.total)}（参考: 枠の色の読み取り ${fmt(tAll.civ)}。アプリでは読まない）`);

// ---- 旧経路の文字の読み取り 1回あたりの時間（Node の Tesseract.js） ----
if (ocrBench && warped.length) {
  const { createWorker, PSM } = await import('tesseract.js');
  const nm = join(root, 'node_modules/@tesseract.js-data');
  const png = async (c, x, y, w, h, outH) => {
    const l = Math.round(c.width * x), t = Math.round(c.height * y), ww = Math.round(c.width * w), hh = Math.round(c.height * h);
    return sharp(Buffer.from(c.data.buffer), { raw: { width: c.width, height: c.height, channels: 4 } })
      .extract({ left: l, top: t, width: ww, height: hh }).resize({ height: outH }).greyscale().png().toBuffer();
  };
  const eng = await createWorker('eng', 1, { langPath: join(nm, 'eng/4.0.0_best_int'), gzip: true, cacheMethod: 'none' });
  const jpn = await createWorker('jpn', 1, { langPath: join(nm, 'jpn/4.0.0_best_int'), gzip: true, cacheMethod: 'none' });
  const dig = await createWorker('eng', 1, { langPath: join(nm, 'eng/4.0.0_best_int'), gzip: true, cacheMethod: 'none' });
  await dig.setParameters({ tessedit_char_whitelist: '0123456789', tessedit_pageseg_mode: PSM.SINGLE_WORD });
  for (const w of [eng, jpn, dig]) await w.setParameters({ user_defined_dpi: '300' });
  const times = { code: [], name: [], cost: [] };
  for (const c of warped) {
    // 番号の帯（下 16%、高さ 300px）・名前の帯（上 3〜11%）・コストの数字（左上）。旧経路の切り出し位置に合わせた
    for (const [k, w, img] of [
      ['code', eng, await png(c, 0, 0.84, 1, 0.16, 300)],
      ['name', jpn, await png(c, 0.17, 0.03, 0.78, 0.08, 120)],
      ['cost', dig, await png(c, 0.02, 0.012, 0.16, 0.105, 120)],
    ]) {
      const t = performance.now();
      await w.recognize(img);
      times[k].push(performance.now() - t);
    }
  }
  await Promise.all([eng.terminate(), jpn.terminate(), dig.terminate()]);
  console.log(`文字の読み取り1回（Node の Tesseract.js、初回を含む）: 番号の帯 ${fmt(times.code)}・名前の帯 ${fmt(times.name)}・コストの数字 ${fmt(times.cost)}`);
}

if (failed) {
  console.log('\n正解と違うカードがありました');
  process.exit(1);
}
