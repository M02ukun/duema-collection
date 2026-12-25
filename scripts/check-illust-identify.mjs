// 「まとめて撮る」のイラストだけの判別（src/identify.ts の identifyByIllust）を Node で確かめる。
//
//   node scripts/check-illust-identify.mjs 写真 [正解の名前...] [--repeat N] [--ocr-bench]
//
// - 写真からカードを見つけ（shared/cardRegions.mjs。アプリと同じく長辺 640px に縮小）、まっすぐに切り出して
//   （幅 1300px。アプリと同じ）、画像認識AI（DINOv2-small、onnxruntime-node）と色の配置の両方で全カードと照合し、
//   shared/illustJudge.mjs の combineIllustScores で点数を付ける（アプリの identifyByIllust と同じ）。
//   AIの入力は「そのまま＋四辺 3% 内側」の2つ。色の配置で決まらずAIとも一致しないときだけ、
//   グレースケール化したAIの照合とカード名の帯の読み取り（最大2回）を足す。
//   写真の中で横向きのカードは 90 度ずらした2通りで照合し、色の配置の似ている度合いが高い向きを正立とする
// - 確かさ（sure / check / notCard）はアプリの identifyByIllust / judge と同じ条件で決める。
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
import { combineIllustScores, illustVerdict, summarizeTop } from '../shared/illustJudge.mjs';
import { fingerprint, FP_DIM } from '../shared/fingerprint.mjs';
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
const fmeta = JSON.parse(readFileSync(join(root, 'public/data/features.json'), 'utf8'));
const fvecs = new Int8Array(readFileSync(join(root, 'public/data/features.bin')).buffer.slice(0));
const fnorms = fmeta.ids.map((_, i) => { let s = 0; for (let k = 0; k < FP_DIM; k++) s += fvecs[i * FP_DIM + k] ** 2; return Math.sqrt(s) || 1; });
const fpos = new Map(fmeta.ids.map((id, i) => [id, i]));

async function embed(rgba, w, h) {
  const { data } = await sharp(rgba, { raw: { width: w, height: h, channels: 4 } })
    .resize(EMBED_SIZE, EMBED_SIZE, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  const input = new ort.Tensor('float32', toInput(data), [1, 3, EMBED_SIZE, EMBED_SIZE]);
  return pickVector(await session.run({ [session.inputNames[0]]: input }));
}

/** src/embed.ts の matchEmbed と同じ（入力ごとの似ている度合いの大きいほうを取り、上位 24 件と全件の似ている度合い） */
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
  return { top: order.map((i) => ({ id: ids[i], sim: best[i] })), best };
}

const epos = new Map(ids.map((id, i) => [id, i]));
const simOfBest = (best, id) => { const i = epos.get(id); return i == null ? 0 : best[i]; };

/** src/imagerec.ts の matchImage(fast) と同じ（6通りのずらしで色の配置を照合し、上位24件と全件の似ている度合い） */
function fingerSearch(card) {
  const specs = [[1, 0, 0], [0.93, 0, 0], [1, -0.03, 0], [1, 0.03, 0], [1, 0, -0.03], [1, 0, 0.03]];
  const best = new Float32Array(fmeta.ids.length).fill(-1);
  for (const [sc, dx, dy] of specs) {
    const w = Math.round(card.width * sc), h = Math.round(card.height * sc);
    const x0 = Math.max(0, Math.min(card.width - w, Math.round((card.width - w) / 2 + dx * card.width)));
    const y0 = Math.max(0, Math.min(card.height - h, Math.round((card.height - h) / 2 + dy * card.height)));
    const sub = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) sub.set(card.data.subarray(((y0 + y) * card.width + x0) * 4, ((y0 + y) * card.width + x0 + w) * 4), y * w * 4);
    const q = fingerprint(sub, w, h);
    let qn = 0; for (const v of q) qn += v * v; qn = Math.sqrt(qn) || 1;
    for (let i = 0; i < fmeta.ids.length; i++) {
      let dot = 0;
      for (let k = 0; k < FP_DIM; k++) dot += q[k] * fvecs[i * FP_DIM + k];
      const sim = dot / (qn * fnorms[i]);
      if (sim > best[i]) best[i] = sim;
    }
  }
  const order = [...best.keys()].sort((a, b) => best[b] - best[a]).slice(0, 24);
  return { top: order.map((i) => ({ id: fmeta.ids[i], sim: best[i] })), best };
}
const fpSimOf = (best, id) => { const i = fpos.get(id); return i == null ? 0 : best[i]; };

// ---- 名前の帯の読み取り（src/namerec.ts の recognizeNameBand と同じ計算。
// Node では src/namerec.ts を直接読めないため、名前の照合だけここに写す） ----
const normName = (s) => s.normalize('NFKC').replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
  .replace(/[\s・=＝\-ー〜~「」『』“”"'!！?？.,、。/]/g, '').toLowerCase();
const bigrams = (s) => { const o = new Set(); for (let i = 0; i < s.length - 1; i++) o.add(s.slice(i, i + 2)); if (s.length === 1) o.add(s); return o; };
const nameEntries = (() => {
  const byNorm = new Map();
  for (const c of cards) for (const part of new Set([c.name, ...c.name.split(/\s+\/\s+/)])) {
    const n = normName(part);
    if (n.length < 2) continue;
    if (!byNorm.has(n)) byNorm.set(n, { name: n, grams: bigrams(n), cards: [] });
    const e = byNorm.get(n);
    if (!e.cards.includes(c)) e.cards.push(c);
  }
  return [...byNorm.values()];
})();
function matchName(text) {
  const q = normName(text);
  if (q.length < 2) return [];
  const qg = bigrams(q), qc = new Set(q);
  const out = [];
  for (const e of nameEntries) {
    let common = 0;
    for (const b of e.grams) if (qg.has(b)) common++;
    if (!common) continue;
    const chars = new Set(e.name);
    let hit = 0;
    for (const ch of chars) if (qc.has(ch)) hit++;
    const score = 0.45 * (common / e.grams.size) + 0.35 * (hit / chars.size) * Math.min(1, chars.size / 5) + 0.2 * (common / qg.size);
    if (score >= 0.3) out.push({ score, name: e.name, cards: e.cards });
  }
  return out.sort((a, b) => b.score - a.score || a.name.length - b.name.length).slice(0, 10);
}
let jpnWorker = null, ocrCalls = 0;
async function whiteBandPng(card, thr) {
  const sx = Math.round(card.width * 0.17), sw = Math.round(card.width * 0.78);
  const sy = Math.round(card.height * (thr === 150 ? 0.03 : 0.035)), sh = Math.round(card.height * (thr === 150 ? 0.08 : 0.07));
  const scale = 90 / sh, pad = 20;
  const w = Math.round(sw * scale) + pad * 2, h = Math.round(sh * scale) + pad * 2;
  const { data } = await sharp(Buffer.from(card.data.buffer), { raw: { width: card.width, height: card.height, channels: 4 } })
    .extract({ left: sx, top: sy, width: sw, height: sh }).resize(w - pad * 2, h - pad * 2, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  const out = Buffer.alloc(w * h * 4, 255);
  for (let y = 0; y < h - pad * 2; y++) for (let x = 0; x < w - pad * 2; x++) {
    const i = (y * (w - pad * 2) + x) * 4;
    const mn = Math.min(data[i], data[i + 1], data[i + 2]), mx = Math.max(data[i], data[i + 1], data[i + 2]);
    const j = ((y + pad) * w + x + pad) * 4;
    out[j] = out[j + 1] = out[j + 2] = (mn > thr && mx - mn < 0.25 * mx) ? 0 : 255;
    out[j + 3] = 255;
  }
  return sharp(out, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();
}
async function ocrNameBand(card) {
  if (!jpnWorker) {
    const { createWorker, PSM } = await import('tesseract.js');
    jpnWorker = await createWorker('jpn', 1, { langPath: join(root, 'node_modules/@tesseract.js-data/jpn/4.0.0_best_int'), gzip: true, cacheMethod: 'none' });
    await jpnWorker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, preserve_interword_spaces: '1' });
  }
  const best = new Map();
  const read = async (thr) => {
    ocrCalls++;
    const { data } = await jpnWorker.recognize(await whiteBandPng(card, thr));
    for (const raw of data.text.split('\n')) {
      const line = raw.replace(/\s+/g, ' ').trim();
      if (normName(line).length < 2) continue;
      for (const m of matchName(line)) {
        const prev = best.get(m.name);
        if (!prev || prev.score < m.score) best.set(m.name, m);
      }
    }
  };
  await read(185);
  const top = () => [...best.values()].sort((a, b) => b.score - a.score);
  if ((top()[0]?.score ?? 0) < 0.8) await read(150);
  return top().slice(0, 8).map(({ score, cards: cs }) => ({ score, cards: cs }));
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

/** src/identify.ts の identifyByIllust と同じ処理（1つの向きについて） */
async function identifyView(v, finish = true, pre = null) {
  const t0 = performance.now();
  if (pre) { var { em, sm, fm, f, fingerTop, confident } = pre; }
  const qs = [];
  if (!pre) {
    for (const x of [v, await inset(v, AI_INSET)]) { qs.push(await embed(x.data, x.width, x.height)); aiRuns++; }
    em = search(qs);
    sm = summarizeTop(em.top, (id) => byId.get(id)?.name);
    fm = fingerSearch(v);
    f = summarizeTop(fm.top, (id) => byId.get(id)?.name);
    fingerTop = fm.top[0]?.sim ?? 0;
    confident = fingerTop >= 0.72 && f.margin >= 0.12 && f.aiName != null && f.aiName === sm.aiName;
  }
  let gray = null, nameCands = [];
  if (!confident && finish && !pre?.preGray) {
    const { data, info: gi } = await sharp(Buffer.from(v.data.buffer), { raw: { width: v.width, height: v.height, channels: 4 } })
      .resize(448, Math.round(448 * v.height / v.width), { fit: 'fill' }).greyscale().raw().toBuffer({ resolveWithObject: true });
    const rgba = new Uint8ClampedArray(gi.width * gi.height * 4);
    for (let i = 0; i < gi.width * gi.height; i++) { rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = data[i * gi.channels]; rgba[i * 4 + 3] = 255; }
    gray = search([await embed(rgba, gi.width, gi.height)]); aiRuns++;
    nameCands = await ocrNameBand(v);
  }
  if (pre?.preGray) gray = pre.preGray;
  if (!confident && finish && pre?.preGray) nameCands = await ocrNameBand(v);
  const aiSimOf = (id) => Math.max(simOfBest(em.best, id), gray ? simOfBest(gray.best, id) : 0);
  const nameScoreOf = (name) => Math.max(0, ...nameCands
    .filter((c) => c.cards.some((x) => x.name === name || x.name.split(' / ')[0] === name.split(' / ')[0]))
    .map((c) => c.score));
  const idSet = new Set([...em.top, ...fm.top, ...(gray?.top ?? [])].map((t) => t.id));
  for (const c of nameCands.slice(0, 3)) {
    for (const x of [...c.cards].sort((a, b) => fpSimOf(fm.best, b.id) - fpSimOf(fm.best, a.id)).slice(0, 4)) idSet.add(x.id);
  }
  const combined = combineIllustScores([...idSet]
    .map((id) => byId.get(id)).filter(Boolean)
    .map((c) => ({ id: c.id, name: c.name, aiSim: aiSimOf(c.id), fpSim: fpSimOf(fm.best, c.id), nameScore: nameScoreOf(c.name) })), fingerTop);
  const pick = byId.get(combined[0]?.id);
  const pickName = pick?.name ?? null;
  const nameScore = pickName ? nameScoreOf(pickName) : null;
  const sure = !!pickName && (
    (illustVerdict({ aiName: sm.aiName, topSim: sm.topSim, margin: sm.margin }) === 'sure' && pickName === sm.aiName)
    || (fingerTop >= 0.75 && f.margin >= 0.15 && pickName === f.aiName)
    || ((nameScore ?? 0) >= 0.85 && pickName === nameCands[0]?.cards[0]?.name));
  const verdict = sure ? 'sure'
    : (sm.aiName != null && sm.topSim < 0.5 && fingerTop < 0.6 && (nameScore ?? 0) < 0.6) ? 'notCard' : 'check';
  return {
    pick, pickName, sm, f, fingerTop, confident, nameScore, verdict, em, fm,
    orientScore: fingerTop > 0 ? fingerTop : sm.topSim, ms: performance.now() - t0,
  };
}

for (const [i, r] of regions.entries()) {
  const t0 = performance.now();
  const views = portraitOrders(r.quad).map((q) => warp(full, info.width, info.height, q, WARP_W));
  const t1 = performance.now();
  let results = [], res = null, vi = 0;
  for (let k = 0; k < repeat; k++) {
    // 向きは色の配置の似ている度合いで決め、追加の計算は決まった向きにだけ行う（identifyByIllustViews と同じ）
    results = [];
    for (const v of views) results.push(await identifyView(v, false));
    vi = results.reduce((b, x, j) => (x.orientScore > results[b].orientScore ? j : b), 0);
    if (views.length > 1 && Math.max(...results.map((x) => x.orientScore)) < 0.68) {
      // どちらの向きも色の配置が弱いときはグレースケールAIで向きを決める（identifyByIllustViews と同じ）
      const gTops = [];
      for (const v of views) {
        const { data, info: gi } = await sharp(Buffer.from(v.data.buffer), { raw: { width: v.width, height: v.height, channels: 4 } })
          .resize(448, Math.round(448 * v.height / v.width), { fit: 'fill' }).greyscale().raw().toBuffer({ resolveWithObject: true });
        const rgba = new Uint8ClampedArray(gi.width * gi.height * 4);
        for (let i = 0; i < gi.width * gi.height; i++) { rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = data[i * gi.channels]; rgba[i * 4 + 3] = 255; }
        const g = search([await embed(rgba, gi.width, gi.height)]); aiRuns++;
        gTops.push(g.top[0]?.sim ?? 0);
        results[gTops.length - 1].preGray = g;
      }
      if (Math.max(...gTops) > 0) vi = gTops.reduce((b, x, j) => (x > gTops[b] ? j : b), 0);
    }
    res = await identifyView(views[vi], true, results[vi]);
    res.ms += results.reduce((a, x) => a + x.ms, 0);
  }
  const card = views[vi];
  warped.push(card);
  const t2 = performance.now();
  const civ = readCiv(fakeCanvas(card));
  tAll.civ.push(performance.now() - t2);
  const civOk = !res.pick || costCivScore({ cost: null, ...civ }, res.pick) >= 0;
  tAll.warp.push(t1 - t0); tAll.ai.push(res.ms); tAll.search.push(0);
  tAll.total.push((t1 - t0) + res.ms);
  const truth = truths[i];
  const ok = truth == null ? null : res.pickName === truth || res.pickName?.split(' / ')[0] === truth;
  if (ok === false) failed = true;
  const prints = cards.filter((c) => c.name === res.pickName).length;
  console.log(`${ok == null ? '    ' : ok ? 'OK  ' : 'FAIL'} ${i + 1}: ${res.pickName}（${res.pick?.set} ${res.pick?.no}・同名${prints}刷）`
    + ` AI=${res.sm.aiName}:${res.sm.topSim.toFixed(3)}/差${res.sm.margin.toFixed(3)} 色配置=${res.f.aiName}:${res.fingerTop.toFixed(3)}/差${res.f.margin.toFixed(3)}`
    + (res.confident ? ' 追加計算なし' : ` 名前読み=${(res.nameScore ?? 0).toFixed(2)}`)
    + (views.length > 1 ? ` 横向き→${vi ? 'カードの上が写真の右' : 'カードの上が写真の左'}（色配置 ${results.map((x) => x.fingerTop.toFixed(3)).join('/')}）` : '')
    + ` （参考: 枠の色=${civOk ? '合う' : '食い違い'}） → ${res.verdict}`
    + (truth != null && !ok ? `  正解: ${truth}` : ''));
}
if (jpnWorker) await jpnWorker.terminate();
console.log(`\nAIの計算: ${aiRuns / repeat}回・名前の読み取り: ${ocrCalls / repeat}回（迷ったカードだけ最大2回）`);
const fmt = (xs) => `中央値 ${median(xs).toFixed(0)}ms`;
console.log(`1枚あたり（Node）: 切り出し ${fmt(tAll.warp)}・判別（AI＋色配置＋迷ったときの追加） ${fmt(tAll.ai)}・計 ${fmt(tAll.total)}（参考: 枠の色の読み取り ${fmt(tAll.civ)}。アプリでは読まない）`);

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
