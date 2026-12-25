// 1枚の写真に並べた複数のカードの「だいたいの場所」を見つける（検出のコア部分）。
// ブラウザ（src/multiDetect.ts が canvas で縮小して呼ぶ）と Node（scripts/check-multi-detect.mjs での検証）の
// 両方で同じ計算を使うため、画素配列だけを受け取る純粋な関数にしてある。
//
// 1. 明るさと彩度の勾配（Sobel）からエッジを求め、少し太らせる
// 2. 画像のふちからエッジをまたがずに行ける所を「背景」とする（机など）
// 3. 背景でもエッジでもないかたまりのうち、カードの形（63:88 の長方形）に近いものを選ぶ
//
// 机に模様があったり、カード同士の間が狭かったりすると、1組の設定ではうまく分かれないことがある。
// そこで、エッジの取り方（ぼかし・閾値・太らせる量）と、くっついたかたまりの切り方を変えた数組の設定で
// 候補を集め、重なった候補は「1枚のカードらしい」ものを残す（findCardRegionsCore の後半）。
// 接して並べたカードはどの設定でも分かれないので、ほかのカードの大きさから枚数を割り出して等分する（split）。

/**
 * エッジの取り方と、前景のかたまりの切り方の組。
 * - blur: 勾配を求める前の 3x3 ぼかしの回数。机の細かいムラや JPEG のノイズを消す
 * - pct: エッジとみなす勾配の強さを、画像全体の勾配の分布の何%点にするか（null なら使わない）
 * - R: エッジを太らせる半径（画素）。大きいほど縁の切れ目はふさがるが、隣のカードとくっつきやすい
 * - cut: くっついたかたまりの切り方
 *   - 'open': 前景を半径 E だけ削ってから戻す（オープニング）。幅 2E 以下の細い橋が切れる
 *   - 'edge': 前景からエッジそのものを除いて分け、半径 E だけ戻す。カード同士の間が狭く、
 *     間がエッジで埋まって太くつながった場合でも、カードの内側どうしは縁のエッジで隔てられているので分かれる
 */
const PARAMS = [
  // 元の設定。無地の机に間をあけて並べた写真はこれで十分に分かれる
  { blur: 0, pct: null, R: 2, cut: 'open', E: 0 },
  // 机に反射や模様があると中央値基準ではエッジが画像の半分近くを占めてしまうので、
  // 上位 8% だけをエッジにして、エッジに沿って切る。カード同士がほぼ接していても分かれる。
  // 戻す量 5 は、640px 縮小でのスリーブのふち〜カードの枠までの幅（太らせたエッジ込みで 4〜6px）
  // （以前は同じエッジでオープニング（E: 2）する組もあったが、テスト写真・それを明るさ/ぼけ/JPEG/回転/切り取り/
  //  ノイズ等で変えた12通り・合成シーンのどれでも、その組を抜いて結果が変わらなかったので、速さのために外した。
  //  下の pct 0.95・E: 3 の組が同じ役目を果たしている）
  { blur: 1, pct: 0.92, R: 1, cut: 'edge', E: 5 },
  // さらに強いところだけ。カード同士の間が狭く、間の机のエッジでくっつく場合向け
  { blur: 1, pct: 0.95, R: 1, cut: 'open', E: 3 },
  // エッジを太らせない組。カードを画面いっぱいに大きく撮ると、カード同士の間（縮小後 3〜5px）が
  // R=1〜2 で太らせたエッジでふさがり、何枚もが1つのかたまりになる（光り物はカードの中も全面がエッジなので、
  // 「エッジに沿って切る」組ではカードの中が細切れになって代わりにならない）。太らせなければ間の机まで背景が届く。
  // 縁の切れ目から背景が入り込んでも、穴埋めと四隅の取り方で形はほぼ保たれる
  { blur: 0, pct: null, R: 0, cut: 'open', E: 2 },
];

/** 3x3 の平均でぼかす（はみ出す所は除いて平均）。横・縦の順に分けて計算する */
function blur3(a, W, H) {
  const t = new Float32Array(a.length), o = new Float32Array(a.length);
  for (let y = 0; y < H; y++) {
    const r = y * W;
    for (let x = 0; x < W; x++) {
      let s = a[r + x], n = 1;
      if (x > 0) { s += a[r + x - 1]; n++; }
      if (x < W - 1) { s += a[r + x + 1]; n++; }
      t[r + x] = s / n;
    }
  }
  for (let y = 0; y < H; y++) {
    const r = y * W, up = y > 0 ? r - W : -1, dn = y < H - 1 ? r + W : -1;
    const n = 1 + (up >= 0 ? 1 : 0) + (dn >= 0 ? 1 : 0);
    for (let x = 0; x < W; x++) o[r + x] = (t[r + x] + (up >= 0 ? t[up + x] : 0) + (dn >= 0 ? t[dn + x] : 0)) / n;
  }
  return o;
}

/** 明るさと彩度それぞれの Sobel 勾配の大きいほう */
function gradient(lum, chr, W, H) {
  const mag = new Float32Array(W * H);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    // スマホでも速いよう、2つの配列を展開して書き、平方根は大きいほうだけで取る
    let sx = lum[i - W + 1] + 2 * lum[i + 1] + lum[i + W + 1] - lum[i - W - 1] - 2 * lum[i - 1] - lum[i + W - 1];
    let sy = lum[i + W - 1] + 2 * lum[i + W] + lum[i + W + 1] - lum[i - W - 1] - 2 * lum[i - W] - lum[i - W + 1];
    const ml = sx * sx + sy * sy;
    sx = chr[i - W + 1] + 2 * chr[i + 1] + chr[i + W + 1] - chr[i - W - 1] - 2 * chr[i - 1] - chr[i + W - 1];
    sy = chr[i + W - 1] + 2 * chr[i + W] + chr[i + W + 1] - chr[i - W - 1] - 2 * chr[i - W] - chr[i - W + 1];
    mag[i] = Math.sqrt(Math.max(ml, sx * sx + sy * sy));
  }
  return mag;
}

/**
 * 勾配の分布の q 分位点（0〜1）を、並べ替えの代わりにヒストグラムで求める（1 刻み。閾値にはこれで十分）。
 * Sobel の勾配は 0〜約 1450（=4·255·√2）に収まる
 */
function quantiles(mag) {
  const hist = new Uint32Array(2048);
  for (let i = 0; i < mag.length; i++) hist[Math.min(2047, mag[i] | 0)]++;
  return (q) => {
    const target = Math.floor(mag.length * q);
    let acc = 0;
    for (let v = 0; v < 2048; v++) { acc += hist[v]; if (acc > target) return v; }
    return 2047;
  };
}

/**
 * 縦横それぞれ半径 R でエッジを太らせる（(2R+1) 四方の正方形で太らせるのと同じ）。
 * 各画素について「いちばん近い 1 までの距離」を前後から数えるので、R によらず画素数に比例した時間で済む
 */
function dilate(e, W, H, R) {
  const t = new Uint8Array(W * H), o = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const r = y * W;
    let last = -Infinity;
    for (let x = 0; x < W; x++) { if (e[r + x]) last = x; if (x - last <= R) t[r + x] = 1; }
    last = Infinity;
    for (let x = W - 1; x >= 0; x--) { if (e[r + x]) last = x; if (last - x <= R) t[r + x] = 1; }
  }
  const last = new Float64Array(W);
  last.fill(-Infinity);
  for (let y = 0; y < H; y++) {
    const r = y * W;
    for (let x = 0; x < W; x++) { if (t[r + x]) last[x] = y; if (y - last[x] <= R) o[r + x] = 1; }
  }
  last.fill(Infinity);
  for (let y = H - 1; y >= 0; y--) {
    const r = y * W;
    for (let x = 0; x < W; x++) { if (t[r + x]) last[x] = y; if (last[x] - y <= R) o[r + x] = 1; }
  }
  return o;
}

/** 縦横それぞれ半径 R で削る（範囲外は前景でないとみなす） */
function erode(a, W, H, R) {
  const inv = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) inv[i] = a[i] ? 0 : 1;
  // 削る = 「前景でない所」を太らせる。画像のふちの外も前景でないとして扱う
  const d = dilate(inv, W, H, R);
  const o = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    o[i] = d[i] || x < R || y < R || x >= W - R || y >= H - R ? 0 : 1;
  }
  return o;
}

/**
 * 1組の設定で、エッジ・背景を求めてカードの候補を集める。各候補は自分だけのマスク（mask, 1 がかたまり）を持つ。
 * @param {{ mag: Float32Array, q: (q: number) => number }} grad そのぼかし回数での勾配と、その分位点（設定間で使い回す）
 * @param {Int32Array} work 長さ W*H の作業用の配列（塗りつぶしの待ち行列。呼ぶたびに使い回す）
 */
function candidates(grad, W, H, p, minArea, work, debug) {
  const N = W * H;
  const { mag, q } = grad;
  // 背景の明るさのばらつき（机の木目やムラ）より強いところをエッジにする
  let thr = Math.max(40, q(0.5) * 3);
  if (p.pct != null) thr = Math.max(thr, q(p.pct));
  const raw = new Uint8Array(N);
  for (let i = 0; i < N; i++) raw[i] = mag[i] > thr ? 1 : 0;
  // 縁の切れ目をふさぐため、エッジを太らせる
  const edge = dilate(raw, W, H, p.R);
  // ふちから塗りつぶして背景を決める
  const bg = new Uint8Array(N);
  const stack = work;
  let sp = 0;
  const push = (i) => { if (!bg[i] && !edge[i]) { bg[i] = 1; stack[sp++] = i; } };
  for (let x = 0; x < W; x++) { push(x); push((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
  while (sp) {
    const i = stack[--sp];
    const x = i % W, y = (i / W) | 0;
    if (x > 0) push(i - 1);
    if (x < W - 1) push(i + 1);
    if (y > 0) push(i - W);
    if (y < H - 1) push(i + W);
  }
  // 画面に出して確かめられるよう、最初の組（元の設定）の背景を渡す
  if (debug && !debug.mask) debug.mask = bg;
  // 背景以外（＝前景）を、くっついた所を切ってからかたまりに分ける
  const fg = new Uint8Array(N);
  for (let i = 0; i < N; i++) fg[i] = bg[i] ? 0 : 1;
  let core = fg;
  if (p.cut === 'edge') {
    // エッジを除いた前景 = カードの内側。隣のカードの内側とは、間に必ず縁のエッジがある
    core = new Uint8Array(N);
    for (let i = 0; i < N; i++) core[i] = fg[i] && !edge[i] ? 1 : 0;
  } else if (p.E) {
    // 隣のカードとは、間の机に出たエッジが細い橋になってつながりやすい。前景を半径 E だけ削ると
    // 幅 2E 以下の橋は消え、カード本体（幅は 640px 縮小で数十 px 以上）は残る（いわゆるオープニング）
    core = erode(fg, W, H, p.E);
  }
  const E = p.E;
  const lab = new Int32Array(N);
  const out = [];
  let id = 0;
  for (let i0 = 0; i0 < N; i0++) {
    if (!core[i0] || lab[i0]) continue;
    id++;
    const pts = work;
    let np = 1;
    pts[0] = i0;
    lab[i0] = id;
    let x0 = W, y0 = H, x1 = 0, y1 = 0;
    for (let k = 0; k < np; k++) {
      const i = pts[k];
      const x = i % W, y = (i / W) | 0;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && core[i - 1] && !lab[i - 1]) { lab[i - 1] = id; pts[np++] = i - 1; }
      if (x < W - 1 && core[i + 1] && !lab[i + 1]) { lab[i + 1] = id; pts[np++] = i + 1; }
      if (y > 0 && core[i - W] && !lab[i - W]) { lab[i - W] = id; pts[np++] = i - W; }
      if (y < H - 1 && core[i + W] && !lab[i + W]) { lab[i + W] = id; pts[np++] = i + W; }
    }
    // 外枠が小さすぎるものは調べない（削ったぶんを戻しても全体の 1% に届かない）
    if ((x1 - x0 + 1 + 2 * E) * (y1 - y0 + 1 + 2 * E) < minArea) continue;
    const c = restore(lab, id, fg, W, H, x0, y0, x1, y1, E);
    if (c) { c.param = p; out.push(c); }
  }
  return out;
}

/**
 * 「エッジに沿って切る」設定では、1枚のカードの内側が絵柄の強い線（イラスト欄の枠など）で
 * いくつかのかけらに分かれ、カード全体の候補が1つも出ないことがある。
 * ほかのカードがそろった大きさで見つかっているときに限り、まだカードになっていない隣り合うかけらをつなげ、
 * ほかのカードと大きさ・縦横比が近いカードらしい形になれば1枚として加える。
 * @param {ReturnType<typeof shape>[]} kept 選び終えたカード
 * @param {ReturnType<typeof shape>[]} pieces 「エッジに沿って切る」設定のかたまり全部（形を問わない）
 */
function rescue(kept, pieces, W, H) {
  // 大きさの基準は、選んだカードの面積の中央値。それに近い（±30%）カードが2枚以上あるときだけ使う
  const ns = kept.map((k) => k.n).sort((a, b) => a - b);
  const A = ns[ns.length >> 1];
  const refs = kept.filter((k) => k.n > A * 0.7 && k.n < A * 1.3);
  if (refs.length < 2) return kept;
  const aspects = refs.map((k) => k.aspect).sort((a, b) => a - b);
  const refAspect = aspects[aspects.length >> 1];
  // まだカードになっていないかけら。基準の大きさのカードと重なるもの、小さすぎるもの（基準の 1 割未満）は除く
  const free = pieces.filter((pc) => pc.n > A * 0.1 && pc.n < A * 1.3 && refs.every((k) => overlap(k, pc) < 0.3));
  if (free.length < 2) return kept;
  // 接している・重なっているかけらどうしを1つのまとまりにする（restore で戻した分、隣のかけらとは接する）
  const N = W * H;
  const owner = new Int32Array(N).fill(-1);
  const parent = free.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  free.forEach((pc, k) => {
    for (let y = pc.y0; y <= pc.y1; y++) for (let x = pc.x0; x <= pc.x1; x++) {
      const i = y * W + x;
      if (!pc.mask[i]) continue;
      for (const j of [i, x > 0 ? i - 1 : i, y > 0 ? i - W : i]) {
        if (owner[j] >= 0 && owner[j] !== k) parent[find(owner[j])] = find(k);
      }
      owner[i] = k;
    }
  });
  const groups = new Map();
  free.forEach((pc, k) => { const r = find(k); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(pc); });
  const out = [...kept];
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const X0 = Math.min(...g.map((pc) => pc.x0)), Y0 = Math.min(...g.map((pc) => pc.y0));
    const X1 = Math.max(...g.map((pc) => pc.x1)), Y1 = Math.max(...g.map((pc) => pc.y1));
    const bw = X1 - X0 + 1;
    const m = new Uint8Array(bw * (Y1 - Y0 + 1));
    for (const pc of g) for (let y = pc.y0; y <= pc.y1; y++) for (let x = pc.x0; x <= pc.x1; x++) if (pc.mask[y * W + x]) m[(y - Y0) * bw + x - X0] = 1;
    const c = fillHoles(m, W, H, X0, Y0, X1, Y1);
    // 基準のカードと大きさ（±30%）・縦横比（±0.12）が近く、しっかり四角形に収まる（fill 0.85 以上）こと。
    // ふつうの候補（0.8）より厳しくするのは、カードでないものの切れ端を寄せ集めた形を拾わないため
    if (!c || c.n < A * 0.7 || c.n > A * 1.3 || c.fill < 0.85 || Math.abs(c.aspect - refAspect) > 0.12) continue;
    // このカードの一部（イラスト欄だけ等）として選ばれていたものは置き換える
    for (let i = out.length - 1; i >= 0; i--) if (overlap(out[i], c) >= 0.5) out.splice(i, 1);
    out.push(c);
  }
  return out;
}

/**
 * 接して（または少し重ねて）置いた数枚のカードは、間に机が見えないのでどの設定でも1つのかたまりになる。
 * ほかのカードがそろった大きさで見つかっているときに限り、そのカード k 枚ぶんの大きさ・形をした
 * しっかり四角いかたまりを、長い辺の向きに k 等分してそれぞれを1枚として加える。
 * - 横並び: 短辺 ≈ 基準の長辺、長辺 ≈ k × 基準の短辺（縦長のカードを横に k 枚）
 * - 縦並び: 短辺 ≈ 基準の短辺、長辺 ≈ k × 基準の長辺（縦長のカードを縦に k 枚）
 * 2枚が横に接すると縦横比は 2×63:88 ≈ 0.70 で、1枚のカード（0.72）と見分けがつかない。
 * 縦横比ではなく、基準のカードとの大きさの比で「2枚ぶん」と分かる（面積も k 枚ぶんであることを確かめる）。
 * 等分の切れ目は実際の境目から数 px ずれうるが、アプリでは更に1枚用の輪郭検出（detectCard）で四隅を合わせ直す。
 * @param {ReturnType<typeof shape>[]} kept 選び終えたカード
 * @param {ReturnType<typeof shape>[]} blobs 形はしっかり四角い（fill 0.85 以上）が、縦横比を問わないかたまり
 */
function split(kept, blobs, W) {
  // 基準の1枚: カードの縦横比（0.6〜0.85）のものを、大きさの近い（±30%）ものどうしでまとめ、
  // 面積の合計がいちばん大きいまとまり（2枚以上）。光り物はカードの中の模様のかけらが小さな候補として
  // いくつも残ることがあり、全体の中央値ではそちらに引っぱられるため、面積の合計で本物のカードの大きさを選ぶ
  const like = kept.filter((k) => k.aspect > 0.6 && k.aspect < 0.85);
  let refs = [], best = 0;
  for (const c of like) {
    const g = like.filter((k) => k.n > c.n * 0.7 && k.n < c.n * 1.3);
    const sum = g.reduce((s, k) => s + k.n, 0);
    if (g.length >= 2 && sum > best) { best = sum; refs = g; }
  }
  if (refs.length < 2) return kept;
  const med = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
  const A = med(refs.map((k) => k.n));
  const sRef = med(refs.map((k) => k.short)), lRef = med(refs.map((k) => k.long));
  const near = (v, ref, tol) => Math.abs(v / ref - 1) < tol;
  const out = [...kept];
  // 大きいかたまりから（同じ並びを別の設定で取ったものは、先に分けた切れ端と重なるので加えない）
  for (const b of [...blobs].sort((p, q) => q.n - p.n)) {
    if (b.n < A * 1.6) continue;
    let k = 0;
    // 間のすき間・重なりのぶん、1枚あたりの長さは ±15% まで許す
    if (near(b.short, lRef, 0.15)) { const t = Math.round(b.long / sRef); if (t >= 2 && near(b.long / t, sRef, 0.15)) k = t; }
    if (!k && near(b.short, sRef, 0.15)) { const t = Math.round(b.long / lRef); if (t >= 2 && near(b.long / t, lRef, 0.15)) k = t; }
    if (!k || k > 8 || !near(b.n / (k * A), 1, 0.25)) continue;
    // 長い辺の向きに k 等分する
    const [ux, uy] = b.axisU;
    let u0 = Infinity, u1 = -Infinity;
    for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) {
      if (!b.mask[y * W + x]) continue;
      const u = x * ux + y * uy;
      if (u < u0) u0 = u; if (u > u1) u1 = u;
    }
    const step = (u1 - u0 + 1) / k;
    const parts = Array.from({ length: k }, () => ({ X0: W, Y0: Infinity, X1: -1, Y1: -1 }));
    const seg = new Int8Array(b.mask.length).fill(-1);
    for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) {
      const i = y * W + x;
      if (!b.mask[i]) continue;
      const j = Math.min(k - 1, Math.floor((x * ux + y * uy - u0) / step));
      seg[i] = j;
      const p = parts[j];
      if (x < p.X0) p.X0 = x; if (x > p.X1) p.X1 = x; if (y < p.Y0) p.Y0 = y; if (y > p.Y1) p.Y1 = y;
    }
    const H = b.mask.length / W;
    parts.forEach((p, j) => {
      if (p.X1 < 0) return;
      const m = new Uint8Array(W * H);
      for (let y = p.Y0; y <= p.Y1; y++) for (let x = p.X0; x <= p.X1; x++) if (seg[y * W + x] === j) m[y * W + x] = 1;
      const c = shape(m, W, p.X0, p.Y0, p.X1, p.Y1);
      // 切れ端が1枚のカードらしい形であること
      if (!c || c.fill < 0.8 || c.aspect < 0.55 || !near(c.n, A, 0.35)) return;
      // すでに選ばれたものと重なるとき、それがこの切れ端より十分小さい（カードの一部（光り物の中の模様のかけら等）
      // として選ばれていた）なら置き換える。同じくらいの大きさなら、そのカードはもう見つかっているので加えない
      const hit = out.filter((o) => overlap(o, c) >= 0.5);
      if (hit.some((o) => o.n >= c.n * 0.6)) return;
      for (const o of hit) out.splice(out.indexOf(o), 1);
      out.push(c);
    });
  }
  return out;
}

/**
 * 削った（または切った）かたまり id を半径 E だけ戻し（元の前景の中だけ）、中の穴を埋めたマスクを作る。
 * 戻すのは前景の中だけなので、隣のカードに入り込むのは橋の付け根の数画素までにとどまる
 */
function restore(lab, id, fg, W, H, x0, y0, x1, y1, E) {
  const X0 = Math.max(0, x0 - E - 1), Y0 = Math.max(0, y0 - E - 1);
  const X1 = Math.min(W - 1, x1 + E + 1), Y1 = Math.min(H - 1, y1 + E + 1);
  const bw = X1 - X0 + 1, bh = Y1 - Y0 + 1;
  let m = new Uint8Array(bw * bh);
  for (let y = Y0; y <= Y1; y++) for (let x = X0; x <= X1; x++) m[(y - Y0) * bw + (x - X0)] = lab[y * W + x] === id ? 1 : 0;
  if (E) {
    m = dilate(m, bw, bh, E);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (!fg[(y + Y0) * W + x + X0]) m[y * bw + x] = 0;
  }
  return fillHoles(m, W, H, X0, Y0, X1, Y1);
}

/** 作業範囲（X0..X1, Y0..Y1）のマスク m の穴を埋め、画像全体の大きさのマスクにして形を測る */
function fillHoles(m, W, H, X0, Y0, X1, Y1) {
  const bw = X1 - X0 + 1, bh = Y1 - Y0 + 1;
  // 作業範囲のふちから、かたまり以外を塗る。届かなかった所は穴なので埋める
  const outside = new Uint8Array(bw * bh);
  const st = [];
  const push = (j) => { if (!outside[j] && !m[j]) { outside[j] = 1; st.push(j); } };
  for (let x = 0; x < bw; x++) { push(x); push((bh - 1) * bw + x); }
  for (let y = 0; y < bh; y++) { push(y * bw); push(y * bw + bw - 1); }
  while (st.length) {
    const j = st.pop();
    const x = j % bw, y = (j / bw) | 0;
    if (x > 0) push(j - 1);
    if (x < bw - 1) push(j + 1);
    if (y > 0) push(j - bw);
    if (y < bh - 1) push(j + bw);
  }
  const mask = new Uint8Array(W * H);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (!outside[y * bw + x]) mask[(y + Y0) * W + x + X0] = 1;
  return shape(mask, W, X0, Y0, X1, Y1);
}

const quadArea = (q) => Math.abs(q.reduce((s, p, j) => { const n = q[(j + 1) % 4]; return s + p[0] * n[1] - n[0] * p[1]; }, 0)) / 2;

/**
 * マスクの大きさ・外枠・四隅・カードらしさ（形への詰まり具合 fill と縦横比 aspect）を測る。
 * マスクは X0..X1, Y0..Y1 の範囲の中にだけある
 */
function shape(mask, W, X0, Y0, X1, Y1) {
  let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, x0 = W, y0 = Infinity, x1 = 0, y1 = 0;
  // かたまりの四隅（左上・右上・右下・左下）。x+y と x−y がいちばん小さい・大きい点
  let tl = 0, tr = 0, br = 0, bl = 0;
  let vtl = Infinity, vtr = -Infinity, vbr = -Infinity, vbl = Infinity;
  for (let y = Y0; y <= Y1; y++) for (let x = X0; x <= X1; x++) {
    const i = y * W + x;
    if (!mask[i]) continue;
    n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    if (x + y < vtl) { vtl = x + y; tl = i; }
    if (x + y > vbr) { vbr = x + y; br = i; }
    if (x - y > vtr) { vtr = x - y; tr = i; }
    if (x - y < vbl) { vbl = x - y; bl = i; }
  }
  if (!n) return null;
  // 傾いていても測れるよう、かたまりの向きを求めてその向きでの縦横を測る
  const mx = sx / n, my = sy / n;
  const cxx = sxx / n - mx * mx, cyy = syy / n - my * my, cxy = sxy / n - mx * my;
  const th = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  const c = Math.cos(th), sn = Math.sin(th);
  let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if (!mask[y * W + x]) continue;
    const u = (x - mx) * c + (y - my) * sn, v = -(x - mx) * sn + (y - my) * c;
    if (u < a0) a0 = u; if (u > a1) a1 = u; if (v < b0) b0 = v; if (v > b1) b1 = v;
  }
  const lu = a1 - a0 + 1, lv = b1 - b0 + 1;
  // 長い辺の向き（単位ベクトル）と、その向きでの長辺・短辺の長さ（split で使う）
  const axisU = lu >= lv ? [c, sn] : [-sn, c];
  const long = Math.max(lu, lv), short = Math.min(lu, lv);
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  const pca = { fill: n / (lu * lv), aspect: Math.min(lu, lv) / Math.max(lu, lv) };
  // 正方形に近いかたまりは向きが定まらないので、画像の縦横に沿った外枠でも測る
  const axis = { fill: n / (bw * bh), aspect: Math.min(bw, bh) / Math.max(bw, bh) };
  // 斜め上から撮ると、カードは長方形ではなく台形・平行四辺形に写る（奥ほど狭く、横にずれる）。
  // 外接長方形ではすき間が多くなるので、四隅を結んだ四角形への詰まり具合でも測る。
  // 四隅が角でない所に取られると四角形が小さくなり 1 を超えるので、1 からのずれで見る（円や楕円は 0.64 程度になる）
  const P = [tl, tr, br, bl].map((i) => [i % W + 0.5, ((i / W) | 0) + 0.5]);
  const qa = quadArea(P) + 2 * (bw + bh) * 0.5; // 画素の中心どうしを結ぶので、外周の半画素ぶんを足す
  const qr = n / Math.max(1, qa);
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const qw = (dist(P[0], P[1]) + dist(P[3], P[2])) / 2 + 1, qh = (dist(P[0], P[3]) + dist(P[1], P[2])) / 2 + 1;
  const quad = { fill: Math.min(qr, 1 / qr), aspect: Math.min(qw, qh) / Math.max(qw, qh) };
  // いちばんよく収まる測り方を使う
  const best = [axis, pca, quad].reduce((a, b) => (b.fill > a.fill ? b : a));
  return { mask, n, x0, y0, x1, y1, mx, my, corners: [tl, tr, br, bl], fill: best.fill, aspect: best.aspect, W, long, short, axisU };
}

/** 2つの候補の重なり具合（共通部分 ÷ 小さいほうの面積） */
function overlap(a, b) {
  const ix0 = Math.max(a.x0, b.x0), iy0 = Math.max(a.y0, b.y0), ix1 = Math.min(a.x1, b.x1), iy1 = Math.min(a.y1, b.y1);
  if (ix0 > ix1 || iy0 > iy1) return 0;
  let inter = 0;
  for (let y = iy0; y <= iy1; y++) for (let x = ix0; x <= ix1; x++) if (a.mask[y * a.W + x] && b.mask[y * a.W + x]) inter++;
  return inter / Math.min(a.n, b.n);
}

/**
 * 候補 a と b（どちらも c の一部）の間に、c に含まれない所（＝机などの背景）が入り込んでいるか。
 * a・b の重心を結ぶ線と、それに平行にずらした線を何本か引き、a にも b にも c にも入らない画素を通るものを数える。
 * 別々のカードがくっついた c なら、間の机がすき間として入り込む。1枚のカードの中のイラスト欄とテキスト欄なら、
 * 間はカードの枠で c に含まれる（c は穴を埋めてある）ので、背景は通らない
 */
function bgBetween(a, b, c) {
  const W = c.W;
  const dx = b.mx - a.mx, dy = b.my - a.my, len = Math.hypot(dx, dy);
  if (len < 1) return false;
  const ux = dx / len, uy = dy / len;
  // 横にずらす幅は、小さいほうのかたまりの半径（√面積の半分）の 6 割まで。端の角の丸みやはみ出しは避ける
  const r = Math.sqrt(Math.min(a.n, b.n)) * 0.5 * 0.6;
  let hits = 0;
  for (const f of [-1, -0.5, 0, 0.5, 1]) {
    const ox = -uy * r * f, oy = ux * r * f;
    for (let t = 0; t <= len; t += 0.5) {
      const x = Math.round(a.mx + ox + ux * t), y = Math.round(a.my + oy + uy * t);
      if (x < 0 || y < 0 || x >= W || y >= c.mask.length / W) continue;
      const i = y * W + x;
      if (!a.mask[i] && !b.mask[i] && !c.mask[i]) { hits++; break; }
    }
  }
  // 5 本のうち 2 本以上（すき間の一部が太ったエッジでふさがっていても見つかるように）
  return hits >= 2;
}

/**
 * 候補 c が「隣り合う2枚以上のカードがくっついたもの」かどうか。
 * c の中に、互いに重ならず、大きさのそろった1枚らしい候補が2つあり、それらで c の大半が埋まり、
 * 2つの間に背景が入り込んでいるならそうみなす
 */
function isMerged(c, cands) {
  const parts = cands.filter((p) => p !== c && p.n < c.n * 0.75 && p.n > c.n * 0.25 && overlap(p, c) > 0.8);
  for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) {
    const a = parts[i], b = parts[j];
    // 大きさがそろう（同じ机に並べたカードはほぼ同じ大きさに写る）。斜めから撮った遠近の差は 2 割程度まで
    if (Math.min(a.n, b.n) / Math.max(a.n, b.n) < 0.65) continue;
    // 2つで c の 7 割以上を占める（間のすき間・はみ出した橋のぶんを残して）
    if (a.n + b.n < c.n * 0.7) continue;
    if (overlap(a, b) < 0.1 && bgBetween(a, b, c)) return true;
  }
  return false;
}

/** 凸多角形の面積（点の順はどちら回りでもよい） */
function polyArea(P) {
  let s = 0;
  for (let j = 0; j < P.length; j++) { const p = P[j], n = P[(j + 1) % P.length]; s += p.x * n.y - n.x * p.y; }
  return Math.abs(s) / 2;
}

/** 点の集まりの凸包（左回り）。検出した四隅がわずかにへこんだ四角形になっても重なりを測れるようにする */
function hull(pts) {
  const P = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lo = [], up = [];
  for (const p of P) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (const p of P.reverse()) { while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

/** 凸多角形 a と b の共通部分（Sutherland–Hodgman。どちらも左回り） */
function clip(a, b) {
  let out = a;
  for (let j = 0; j < b.length && out.length; j++) {
    const p = b[j], q = b[(j + 1) % b.length];
    const side = (r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
    const inp = out;
    out = [];
    for (let k = 0; k < inp.length; k++) {
      const c = inp[k], d = inp[(k + 1) % inp.length];
      const sc = side(c), sd = side(d);
      if (sc >= 0) out.push(c);
      if ((sc >= 0) !== (sd >= 0)) {
        const t = sc / (sc - sd);
        out.push({ x: c.x + (d.x - c.x) * t, y: c.y + (d.y - c.y) * t });
      }
    }
  }
  return out;
}

/**
 * 2つの四角形（四隅）の重なり。iou は共通部分 ÷ 合わせた面積、inner は共通部分 ÷ 小さいほうの面積
 * @param {{x:number,y:number}[]} a
 * @param {{x:number,y:number}[]} b
 */
export function quadOverlap(a, b) {
  const ha = hull(a), hb = hull(b);
  const A = polyArea(ha), B = polyArea(hb);
  if (!A || !B) return { iou: 0, inner: 0 };
  const I = polyArea(clip(ha, hb));
  return { iou: I / (A + B - I), inner: I / Math.min(A, B) };
}

/**
 * 最後に、同じ物理カードを指す検出が2つ以上残らないようにする。
 * 検出の途中（かたまりの段階）でも重なりは除いているが、かたまりどうしは重ならなくても、
 * 四隅を合わせ直した結果が同じカードに寄ることがある（2枚がくっついたかたまりの四隅を
 * 1枚用の輪郭検出が片方のカードに合わせ直した場合など）。実機で同じカードの切り抜きが2回出たのはこれ。
 *
 * 同じカードとみなす条件:
 * - iou 0.5 以上（ほぼ同じ四角形）、または
 * - 小さいほうの 7 割以上がもう一方に含まれる（カードの一部・スリーブの内側だけを別に拾った等）
 * 本当に同じカードを2枚並べた場合は、四角形どうしはほとんど重ならない（並べた間隔ぶん離れる）ので消えない。
 * 少し重ねて置いた2枚でも、ふつうは片方の 7 割以上を覆うほどは重ねない。
 *
 * どれを残すか:
 * 1. 互いに重ならない小さい検出を2つ以上すっぽり含む大きい四角形は、2枚以上がくっついたものなので捨てる
 * 2. 残りは score の高い順（呼び出し側で「四隅の確かさ・カードらしさ」を入れる）に、重なるものを除きながら残す。
 *    score には面積の割合（最大 1）の 0.05 倍を足して比べ、score がほぼ同じなら面積の大きいほうを先にする
 *    （小さいほうはカードの一部であることが多い）
 * @template {{ quad: {x:number,y:number}[], score: number }} T
 * @param {T[]} items
 * @returns {T[]} 残したもの（元の順）
 */
export function dedupeQuads(items) {
  const area = items.map((it) => polyArea(hull(it.quad)));
  const ov = items.map((a, i) => items.map((b, j) => (i === j ? null : quadOverlap(a.quad, b.quad))));
  // i の中に入っている（i より 25% 以上小さく、7 割以上が i に含まれる）検出
  const inside = (i) => items.map((_, j) => j).filter((j) => j !== i && area[j] < area[i] * 0.75 && ov[i][j].inner >= 0.7);
  const merged = items.map((_, i) => {
    const parts = inside(i);
    return parts.some((a, x) => parts.slice(x + 1).some((b) => ov[a][b].iou < 0.2));
  });
  // score に、面積（いちばん大きいものを 1 とした割合）の 0.05 倍を足した順。score がほぼ同じなら大きいほうが先になる
  const maxA = Math.max(1e-9, ...area);
  const key = items.map((it, i) => it.score + 0.05 * (area[i] / maxA));
  const order = items.map((_, i) => i).filter((i) => !merged[i]).sort((i, j) => key[j] - key[i] || i - j);
  const kept = [];
  for (const i of order) {
    if (!kept.some((k) => ov[i][k].iou >= 0.5 || ov[i][k].inner >= 0.7)) kept.push(i);
  }
  return kept.sort((a, b) => a - b).map((i) => items[i]);
}

/**
 * @param {Uint8Array | Uint8ClampedArray} rgba 幅 W・高さ H の RGBA 画素（縮小済みの写真）
 * @param {number} W
 * @param {number} H
 * @param {number} [scale] 元画像 → rgba への縮小率。box・quad は元画像の座標（÷scale）で返す
 * @param {{ mask?: Uint8Array, W?: number, H?: number, comps?: unknown[] }} [debug]
 */
export function findCardRegionsCore(rgba, W, H, scale = 1, debug) {
  const N = W * H;
  const lum = new Float32Array(N), chr = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
    lum[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    chr[i] = Math.max(r, g, b) - Math.min(r, g, b);
  }
  if (debug) { debug.mask = undefined; debug.W = W; debug.H = H; }
  // ぼかし回数ごとの勾配と、その分布（閾値の%点を取るため）は、設定の組の間で使い回す
  const grads = new Map();
  const gradFor = (blur) => {
    if (!grads.has(blur)) {
      let L = lum, C = chr;
      for (let k = 0; k < blur; k++) { L = blur3(L, W, H); C = blur3(C, W, H); }
      const mag = gradient(L, C, W, H);
      grads.set(blur, { mag, q: quantiles(mag) });
    }
    return grads.get(blur);
  };
  // 全体の 1% 未満の小さなかたまりはカードとして小さすぎる（1枚撮りでなく数枚並べる前提）
  const minArea = N * 0.01;
  const cands = [], pieces = [], blobs = [];
  const work = new Int32Array(N);
  for (const p of PARAMS) {
    for (const c of candidates(gradFor(p.blur), W, H, p, minArea, work, debug)) {
      debug?.comps?.push({ param: p, n: c.n, fill: c.fill, aspect: c.aspect, box: [c.x0, c.y0, c.x1, c.y1] });
      if (p.cut === 'edge') pieces.push(c);
      if (c.n < minArea) continue;
      // 接して並んだ数枚がくっついたかたまりの候補（split で分ける）。縦横比は問わない
      if (c.fill >= 0.85) blobs.push(c);
      // 形の 8 割以上が埋まっていること。斜めから撮ると奥のカードは縦が縮んで正方形に近づくので、縦横比はゆるめに見る
      if (c.fill < 0.8 || c.aspect < 0.5) continue;
      cands.push(c);
    }
  }
  // 2枚がくっついた候補は、1枚ずつの候補がそろっていれば捨てる
  const singles = cands.filter((c) => !isMerged(c, cands));
  // 重なった候補（「小さいほうの面積」に対して半分以上重なる）は同じカードとみなし、1つだけ残す。
  // 基本は fill の大きいほう。ただし小さいほうが大きいほうの内側にすっぽり入り、大きいほうも十分カードらしい
  // （fill の差が 0.1 未満）なら大きいほうを残す。小さいほうはカードの一部（イラスト欄だけ・スリーブの内側だけ）であることが多い
  singles.sort((a, b) => b.fill - a.fill);
  let kept = [];
  for (const c of singles) {
    const hit = kept.filter((k) => overlap(k, c) >= 0.5);
    if (!hit.length) { kept.push(c); continue; }
    // 2つ以上の既存の候補にまたがるなら、くっついた候補なので捨てる
    if (hit.length > 1) continue;
    const k = hit[0];
    if (c.n > k.n * 1.15 && k.fill - c.fill < 0.1 && overlap(k, c) > 0.85) kept[kept.indexOf(k)] = c;
  }
  kept = rescue(kept, pieces, W, H);
  kept = split(kept, blobs, W);
  const maxA = Math.max(0, ...kept.map((o) => o.n));
  const k = 1 / scale;
  const pt = (i) => ({ x: ((i % W) + 0.5) * k, y: (((i / W) | 0) + 0.5) * k });
  // 極端に小さいもの（いちばん大きいかたまりの3割以下）は除く
  kept = kept.filter((o) => o.n > maxA * 0.3);
  // マスクの重なりでは別物でも、四隅の四角形どうしが大きく重なるもの（同じカードの別の取り方）は1つにする
  kept = dedupeQuads(kept.map((o) => ({ o, quad: o.corners.map(pt), score: o.fill }))).map((d) => d.o);
  return kept
    .map((o) => ({
      box: { x: o.x0 * k, y: o.y0 * k, w: (o.x1 - o.x0 + 1) * k, h: (o.y1 - o.y0 + 1) * k },
      fill: o.fill, aspect: o.aspect, area: o.n / N,
      // マスクは候補ごとに別の配列。lab[i] === id がそのかたまり
      lab: o.mask, id: 1,
      quad: o.corners.map(pt),
      W, H, scale,
    }))
    // 上の段から、左から右の順に並べる
    .sort((a, b) => (Math.abs(a.box.y - b.box.y) < Math.min(a.box.h, b.box.h) * 0.5 ? a.box.x - b.box.x : a.box.y - b.box.y));
}
