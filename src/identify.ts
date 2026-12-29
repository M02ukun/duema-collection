/**
 * まっすぐに直したカード画像1枚から、どのカードかを判別する（1枚撮り・まとめ撮りで共通）。
 * 右下の番号が読めればそれで確定。読めなければ、まず画像認識AIで照合し、
 * 別の名前のカードとはっきり差がついていればそこで決める（文字の読み取りを省いて速くする）。
 * 決め手がないときだけ、名前の文字・イラストの色の配置・AIの特徴・コストと文明を合わせて順位をつける。
 */
import { nameKey, type CardDb, type MasterCard } from './carddb';
import { cropCard, recognizeCardByName, recognizeNameBand, type NameIndex, type NameRecResult } from './namerec';
import { recognizeCode } from './ocr';
import { loadFeatures, matchImage } from './imagerec';
import { matchEmbed } from './embed';
import { costCivScore, readCiv, readCost, type CostCiv } from './costciv';
import { combineIllustScores, illustVerdict, NOT_CARD_SIM, summarizeTop } from '../shared/illustJudge.mjs';

export interface IdentifyResult extends NameRecResult {
  exact: MasterCard[];
  ranked: { card: MasterCard; score: number }[];
  costCiv: CostCiv | null;
  /** AIでいちばん似ていたカードとの似ている度合い（0〜1）。低ければデュエマのカードではないかもしれない */
  topSim: number;
  /** AIの1位と、別の名前でいちばん似ていたカードとの似ている度合いの差（AIを使わなかったときは 0） */
  margin: number;
  /** AIの1位のカード名（AIを使わなかったときは null） */
  aiName: string | null;
  /** 名前・コストの読み取りを省き、AIだけで決めた */
  fast: boolean;
  /** 候補1位のカード名に対する、名前の読み取りの一致度（0〜1。名前を読んでいなければ null） */
  nameScore: number | null;
  /**
   * イラストだけで判別した（identifyByIllust。番号を読んでいないので、どの刷りかは決まっていない）。
   * このとき fast は「自動でチェックを入れてよい」（illustVerdict が sure）の意味になる
   */
  illustOnly?: boolean;
  /** 色の配置でいちばん似ていたカードとの似ている度合い（まとめ撮りのみ。使わなかったときは 0） */
  fingerTop?: number;
  /**
   * 横向きカードの正立判定に使う値（まとめ撮りのみ）。色の配置の似ている度合いは
   * 向きが逆だと 0.45〜0.65 まで落ちるので、AIの似ている度合いより向きの判定に向く
   */
  orientScore?: number;
}

/**
 * AIだけで決めてよい（名前とコストの読み取りを省く）条件。
 *
 * 以前は「似ている度合い 0.85 以上・別の名前のカードとの差 0.10 以上」だったが、まとめ撮りの実写真
 * （黒い机・スリーブ入り5枚）では正しいカードでも似ている度合いは 0.71〜0.79 にしかならず、高速パスに一度も入らなかった。
 * 調べると、正しいか間違いかを分けるのは似ている度合いの高さではなく「別の名前のカードとの差」だった:
 * - 公式画像200枚（スリーブあり・なし各100）を反射・縮小・ぼけ・JPEG・色かぶり・切り出しのずれで劣化させた合成テスト
 *   （AIの入力はまとめ撮りと同じく「そのまま＋四辺 3% 内側」の2つ）で、1位が間違っていた108件の差は最大 0.045。
 *   差 0.05 以上は37件すべて正解。似ている度合いは正解 0.67〜0.89・間違い 0.60〜0.85 と重なっていて、高さでは見分けられない
 * - 実機のスクリーンショットから切り出した粗い画像では、間違い（魔弾ルナンド・ストライク → エリアス）で差 0.055 が出た
 * そこで差の下限を、実機で見た間違いの最大 0.055 より一段上の 0.08 にし、似ている度合いの下限は
 * 本物のカードがふつうに出す値の 0.72 まで下げる（合成テストで正解だったものの5%点が 0.70、実写真の5枚は 0.71〜0.79）。
 * 似ている度合いの下限は、カードでない物（0.47 以下）が偶然ここに来ないための保険の意味が大きい。
 * 合成テストでこの条件に入ったのは200件中16件（すべて正解。以前の条件では5件）、実写真では5枚中1枚。
 * OCR を省ける割合はまだ小さいが、差をこれ以上ゆるめると実機で見た間違いの値に近づくので、誤って決めないことを優先した。
 *
 * 別の名前のカードとの差は、同じ名前の再録（同じイラストが多い）が上位に並ぶのは正常なので、「別の名前のカード」とだけ比べる
 */
const FAST_MIN_SIM = 0.72;
const FAST_MIN_MARGIN = 0.08;

/** 判別の確かさ。sure: 自動で登録にチェック／check: 候補はあるが要確認／notCard: デュエマのカードではなさそう */
export type Verdict = 'sure' | 'check' | 'notCard';

/*
 * カードでない物とみなす、AIの似ている度合いの上限 NOT_CARD_SIM（0.5）は shared/illustJudge.mjs にある（イラストだけの判別と共通）。
 * 写真の中のカードでない所（机・床・袋・ポケモンのスリーブ束・ティッシュ・プレイマット・無地やノイズ画像）は 0.16〜0.47、
 * 本物のカードは合成テストの最低でも 0.56（5%点 0.67）、実写真・実機のスクリーンショットの切り出しは 0.64 以上だった。
 * 本物のカードを外さないことを優先し、カードでない物の最大 0.47 の少し上の 0.5 にする
 */

/**
 * AIの1位と、名前の読み取りやコスト・文明が同じカードを推しているときに「判別できた」とする、別の名前のカードとの差の下限。
 * 合成テストでは差 0.05 以上は全問正解（37件）、実機の粗い切り出しでは 0.055 の間違いがあったので、それより少し上の 0.06。
 * AIだけで決める高速パス（0.08）より低いのは、読み取ったコストが合うことも条件にするため（別のカードのコストが偶然合うのは1〜2割）
 */
const AGREE_MIN_MARGIN = 0.06;

/**
 * 判別結果がどれくらい確かか。似ている度合いの高さだけでは決めず、番号・名前の読み取り・AIの差・コストと文明が
 * 互いに同じカードを推しているかで見る（まとめ撮りでは、正しく読めていても似ている度合いは 0.7 台にとどまるため）
 */
export function judge(r: IdentifyResult): Verdict {
  if (r.exact.length) return 'sure';
  const pick = r.ranked[0]?.card;
  const name = r.nameScore ?? 0;
  // 似ている度合いがカードでない物の範囲で、名前もほとんど読めていない。
  // AIが使えなかった（読み込み失敗等で aiName が null）ときは似ている度合いが 0 になるので、カードでないとは言わない
  if (r.aiName != null && r.topSim < NOT_CARD_SIM && (r.fingerTop ?? 0) < 0.6 && name < 0.6) return 'notCard';
  if (!pick) return 'check';
  if (r.fast) return 'sure';
  // イラストだけの判別では、名前・コストの裏づけがないので、AIの差だけで決めた sure（fast）以外は要確認
  if (r.illustOnly) return 'check';
  const aiAgrees = r.aiName != null && nameKey(r.aiName) === nameKey(pick.name);
  // 読み取ったコストが合う（+0.5）。文明が少しずれていても 0.4 は残る。コストが読めない・合わないと届かない
  const costCivOk = !!r.costCiv && costCivScore(r.costCiv, pick) >= 0.4;
  // 名前がはっきり読めて（一致度 0.8 以上）、AIの1位かコストのどちらかが同じカードを推す
  if (name >= 0.8 && (aiAgrees || costCivOk)) return 'sure';
  // AIの1位が別の名前のカードとはっきり差があり、コストも合う
  if (aiAgrees && r.margin >= AGREE_MIN_MARGIN && costCivOk) return 'sure';
  return 'check';
}

/** 名前を読まずに返すときの preview（名前の読み取りと同じ大きさの画像） */
const previewOf = (card: HTMLCanvasElement) => cropCard(card, { x: 0, y: 0, w: 1, h: 1 }).toDataURL('image/jpeg', 0.7);

export async function identifyCard(card: HTMLCanvasElement, o: {
  cardDb: CardDb;
  nameIndex: NameIndex;
  knownSets: string[];
  lockedSet?: string;
  /** 輪郭が取れなかった写真のときに試す切り出し */
  crops?: HTMLCanvasElement[];
  /**
   * AIには、そのままの画像に加えて四辺をこの割合（0〜0.1）だけ内側に切った画像も渡し、カードごとに似ているほうを使う。
   * まとめ撮りでは四隅がスリーブの外側に合うことが多く、灰色のスリーブのふちがAIの照合を大きく乱すため
   * （MultiPanel の AI_INSET の説明）。0 か省略なら、そのままの画像だけ
   */
  aiInset?: number;
  /**
   * AIの似ている度合いがこれ未満なら、カードでない物とみなして名前・コストの読み取りを省く（まとめ撮り用。省略なら省かない）
   */
  skipOcrBelowSim?: number;
  onStage?: (s: string) => void;
}): Promise<IdentifyResult> {
  const { cardDb, nameIndex, lockedSet = '' } = o;
  const stage = o.onStage ?? (() => {});
  // 枠の色（文明）は文字を読まずに画素から求めるのですぐ終わる。コストの数字は必要になってから読む
  const civ = (() => { try { return readCiv(card); } catch { return null; } })();
  const civOnly: CostCiv | null = civ && { cost: null, ...civ };

  // 番号が読めれば、どの刷りかまで確定する（AIでは同じイラストの再録を見分けられない）ので最初に読む。
  // 番号の読み取り（Web Worker）とAI（メインスレッドのWASM）は別のスレッドだが、Tesseract.js は1回ごとに
  // メインスレッドとのやりとりが要り、AIの計算中はそれが止まるので、並べても実際にはほとんど重ならない。
  // 番号は小さな帯を最大2回読むだけで、読めればAI以降を丸ごと省けるので、先に順番に読む
  stage('番号を読み取っています…');
  const code = await recognizeCode(card, { x: 0, y: 0.84, w: 1, h: 0.16 }, {
    knownSets: o.knownSets, quick: true, targetHeight: 300,
    isValid: (p) => !!p.number && cardDb.findByCode(lockedSet || p.setCode, p.number).length > 0,
  }).catch(() => null);
  const exact = code?.valid ? cardDb.findByCode(lockedSet || code.setCode, code.number) : [];
  if (exact.length) {
    return { candidates: [], lines: [], preview: previewOf(card), exact, ranked: [], costCiv: civOnly, topSim: 0, margin: 0, aiName: null, fast: false, nameScore: null };
  }

  // 画像認識AI（Googleレンズのような方式）で照合する
  stage('イラストを照合しています…');
  const ins = Math.max(0, Math.min(0.1, o.aiInset ?? 0));
  const crops = o.crops ?? (ins ? [card, cropCard(card, { x: ins, y: ins, w: 1 - 2 * ins, h: 1 - 2 * ins }, 448)] : [card]);
  const em = await matchEmbed(crops).catch((e) => { console.warn(e); return null; });
  const topSim = em?.top[0]?.sim ?? 0;
  const aiTop = em?.top.length ? cardDb.byId.get(em.top[0].id) : undefined;
  // 別の名前でいちばん似ているカード。上位がすべて同じ名前なら、上位の最下位より似ていることはないのでそれで見積もる
  // （表記ゆれの刷（大邪眼B / Ｂ・ロマノフ など）は同じ名前として扱う）
  const aiTopKey = aiTop ? nameKey(aiTop.name) : null;
  const aiOther = em?.top.find((t) => { const c = cardDb.byId.get(t.id); return !c || nameKey(c.name) !== aiTopKey; }) ?? em?.top[em.top.length - 1];
  const margin = aiOther ? topSim - aiOther.sim : 0;
  const aiName = aiTop ? cardDb.displayName(aiTop.name) : null;
  // AIの似ている度合いは、どのカードでもそれなりに高く出るので、いちばん似ているカードとの差で見る
  const aiOf = (id: string) => (em ? Math.max(0, Math.min(1, 1 - (topSim - em.simOf(id)) / 0.12)) : 0);

  if (em && em.top.length && !o.crops) {
    const top = aiTop;
    // 枠の色がはっきり別の文明を示していたら、AIだけでは決めない
    const civOk = !top || !civOnly || costCivScore(civOnly, top) >= 0;
    const fast = !!top && topSim >= FAST_MIN_SIM && margin >= FAST_MIN_MARGIN && civOk;
    console.debug('identify: fast', fast, { name: top?.name, topSim: +topSim.toFixed(3), margin: +margin.toFixed(3), civOk });
    if (fast) {
      // 従来の計算で名前の読み取りが担っていた分（0.35 と +0.2）を、上の「差」の確認で置き換えたので、AIの点数を主にする。
      // 1位は 0.9 以上、別の名前のカードは差 0.08 以上なので AIの点数 0.33 以下（0.9 倍で 0.3 以下）になり、
      // 文明の加点（最大 +0.125）があっても1位を越えない。同じ名前の再録はAIの点数どおりに1位の近くに並ぶ
      const ranked = em.top
        .map((t) => ({ card: cardDb.byId.get(t.id), score: 0.9 * aiOf(t.id) }))
        .filter((x): x is { card: MasterCard; score: number } => !!x.card)
        .map((x) => (civOnly ? { ...x, score: x.score + 0.25 * costCivScore(civOnly, x.card) } : x))
        .sort((a, b) => b.score - a.score)
        .slice(0, 12);
      return { candidates: [], lines: [], preview: previewOf(card), exact, ranked, costCiv: civOnly, topSim, margin, aiName, fast: true, nameScore: null };
    }
  }

  // 似ている度合いがカードでない物の範囲なら、OCR（1枚あたり数秒）を省いてAIの結果だけ返す（judge で notCard になる）
  if (em && em.top.length && o.skipOcrBelowSim != null && topSim < o.skipOcrBelowSim) {
    const ranked = em.top
      .map((t) => ({ card: cardDb.byId.get(t.id), score: 0.5 * aiOf(t.id) }))
      .filter((x): x is { card: MasterCard; score: number } => !!x.card)
      .slice(0, 12);
    return { candidates: [], lines: [], preview: previewOf(card), exact, ranked, costCiv: civOnly, topSim, margin, aiName, fast: false, nameScore: null };
  }

  // 決め手がないときは、名前とコストも読んで総合で順位をつける（AIの結果は上で計算したものを使う）
  const r = await recognizeCardByName(card, { x: 0, y: 0, w: 1, h: 1 }, nameIndex, stage);
  stage('コストを読み取っています…');
  const cost = await readCost(card).catch(() => null);
  const cc: CostCiv | null = civ && { cost, ...civ };

  stage('色の配置を照合しています…');
  const fs = await loadFeatures();
  const score = new Map<string, { card: MasterCard; name: number; img: number; ai: number }>();
  for (const cand of r.candidates) for (const c of cand.cards) {
    const prev = score.get(c.id);
    if (!prev || prev.name < cand.score) score.set(c.id, { card: c, name: cand.score, img: 0, ai: 0 });
  }
  const addTop = (ids: string[]) => {
    for (const id of ids) {
      const c = cardDb.byId.get(id);
      if (c && !score.has(c.id)) score.set(c.id, { card: c, name: 0, img: 0, ai: 0 });
    }
  };
  let simImg: ((id: string) => number) | null = null;
  if (fs) {
    const m = matchImage(crops, fs);
    addTop(m.top.map((t) => t.id));
    simImg = m.simOf;
  }
  if (em) addTop(em.top.map((t) => t.id));
  for (const v of score.values()) {
    if (simImg) v.img = Math.max(0, Math.min(1, (simImg(v.card.id) - 0.3) / 0.6));
    if (em) v.ai = aiOf(v.card.id);
  }
  const ranked = [...score.values()]
    .map((v) => ({
      card: v.card,
      score: em
        ? 0.35 * v.name + 0.1 * v.img + 0.55 * v.ai + (v.name > 0.6 && v.ai > 0.6 ? 0.2 : 0)
        : fs ? 0.5 * v.name + 0.5 * v.img + (v.name > 0.6 && v.img > 0.6 ? 0.2 : 0) : v.name,
    }))
    // 左上のコストと枠の色が合うカードを上げ、合わないカードを下げる
    .map((x) => (cc ? { ...x, score: x.score + 0.25 * costCivScore(cc, x.card) } : x))
    .sort((a, b) => b.score - a.score)
    .slice(0, 12);
  // 候補1位の名前を、名前の読み取りがどれくらい推していたか
  const pickKey = ranked[0] ? nameKey(ranked[0].card.name) : null;
  const nameScore = Math.max(0, ...r.candidates.filter((c) => c.cards.some((x) => nameKey(x.name) === pickKey)).map((c) => c.score));
  return { ...r, exact, ranked, costCiv: cc, topSim, margin, aiName, fast: false, nameScore };
}

/**
 * まとめ撮り用の判別。AI（DINO）の照合と色の配置の照合を合わせ、迷ったときだけ
 * グレースケール化したAIの照合とカード名の帯の読み取り（最大2回）を足す。
 * 番号・コストの文字は読まないので、どの刷りかは決まらない（呼び出し側で「収録は未確定」と表示する）。
 * 点数付けの根拠は shared/illustJudge.mjs の combineIllustScores。
 * 色の配置は刷りごとの公式画像と比べるため、同じ名前の中ではイラスト・枠が近い刷りが上に来やすい
 * （刷りの選択UIの初期選択が当たりやすくなる）
 */
interface IllustBase {
  card: HTMLCanvasElement;
  em: Awaited<ReturnType<typeof matchEmbed>>;
  fm: ReturnType<typeof matchImage> | null;
  s: ReturnType<typeof summarizeTop>;
  f: ReturnType<typeof summarizeTop>;
  fingerTop: number;
  orientScore: number;
}

async function illustBase(card: HTMLCanvasElement, cardDb: CardDb, aiInset: number): Promise<IllustBase> {
  const ins = Math.max(0, Math.min(0.1, aiInset));
  const crops = ins ? [card, cropCard(card, { x: ins, y: ins, w: 1 - 2 * ins, h: 1 - 2 * ins }, 448)] : [card];
  const [em, fs] = await Promise.all([
    matchEmbed(crops).catch((e) => { console.warn(e); return null; }),
    loadFeatures().catch(() => null),
  ]);
  // 名前は同名グループの代表の表記で比べる（表記ゆれの刷を「別の名前」と数えて差を小さく見積もらないように）
  const nameOf = (id: string) => { const c = cardDb.byId.get(id); return c && cardDb.displayName(c.name); };
  const s = summarizeTop(em?.top ?? [], nameOf);
  // 色の配置は6通りのずらしで照合する（18通りでも実写真20枚では1位は同じだった）
  const fm = fs ? matchImage(card, fs, 24, true) : null;
  const f = summarizeTop(fm?.top ?? [], nameOf);
  const fingerTop = fm?.top[0]?.sim ?? 0;
  return { card, em, fm, s, f, fingerTop, orientScore: fingerTop > 0 ? fingerTop : s.topSim };
}

async function grayMatch(card: HTMLCanvasElement) {
  const g = cropCard(card, { x: 0, y: 0, w: 1, h: 1 }, 448);
  const ctx = g.getContext('2d', { willReadFrequently: true })!;
  const img = ctx.getImageData(0, 0, g.width, g.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const v = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  ctx.putImageData(img, 0, 0);
  return matchEmbed([g]).catch((e) => { console.warn(e); return null; });
}

async function illustFinish(base: IllustBase, cardDb: CardDb, nameIndex?: NameIndex | null,
  preGray?: Awaited<ReturnType<typeof matchEmbed>>): Promise<IdentifyResult> {
  const { card, em, fm, s, f, fingerTop } = base;
  const fingerMargin = f.margin;
  // 色の配置でほぼ決まっていてAIとも一致していれば、追加の計算はしない。
  // そうでないとき（光り物でAIが外れている・切り出しがずれている等）だけ、
  // グレースケール化したAI（箔の色の暴れを消す）と名前の帯の読み取りを足す
  const confident = fingerTop >= 0.72 && fingerMargin >= 0.12 && f.aiName != null && f.aiName === s.aiName;
  let gray: Awaited<ReturnType<typeof matchEmbed>> = preGray ?? null;
  let nameCands: { score: number; cards: MasterCard[] }[] = [];
  if (!confident) {
    [gray, nameCands] = await Promise.all([
      gray ? Promise.resolve(gray) : grayMatch(card),
      nameIndex ? recognizeNameBand(card, nameIndex).catch(() => []) : Promise.resolve([]),
    ]);
  }
  const aiSimOf = (id: string) => Math.max(em?.simOf(id) ?? 0, gray?.simOf(id) ?? 0);
  const fpSimOf = (id: string) => fm?.simOf(id) ?? 0;
  const nameScoreOf = (name: string) => {
    const k = nameKey(name);
    const k0 = nameKey(name.split(' / ')[0]);
    return Math.max(0, ...nameCands
      .filter((c) => c.cards.some((x) => nameKey(x.name) === k || nameKey(x.name.split(' / ')[0]) === k0))
      .map((c) => c.score));
  };

  // 候補はAI・色の配置・グレースケールAIの上位と、名前の読み取りの上位3件（刷りは色の配置が近い順に4つまで）
  const ids = new Set<string>();
  for (const t of [...(em?.top ?? []), ...(fm?.top ?? []), ...(gray?.top ?? [])]) ids.add(t.id);
  for (const c of nameCands.slice(0, 3)) {
    for (const x of [...c.cards].sort((a, b) => fpSimOf(b.id) - fpSimOf(a.id)).slice(0, 4)) ids.add(x.id);
  }
  const combined = combineIllustScores([...ids]
    .map((id) => cardDb.byId.get(id))
    .filter((c): c is MasterCard => !!c)
    .map((c) => ({ id: c.id, name: c.name, aiSim: aiSimOf(c.id), fpSim: fpSimOf(c.id), nameScore: nameScoreOf(c.name) })), fingerTop);
  const ranked = combined.slice(0, 12)
    .map((x) => ({ card: cardDb.byId.get(x.id)!, score: x.score }))
    .filter((x) => !!x.card);
  // s.aiName・f.aiName と比べるので、同名グループの代表の表記にそろえる
  const pickName = ranked[0] ? cardDb.displayName(ranked[0].card.name) : null;
  const nameScore = pickName ? nameScoreOf(pickName) : null;
  // 自動チェックは、従来のAIの条件を満たして1位が変わっていないときか、
  // 色の配置がはっきり決まっていて1位がそれと一致するときか、名前がはっきり読めて1位と一致するとき
  const sure = !!pickName && (
    (illustVerdict({ aiName: s.aiName, topSim: s.topSim, margin: s.margin }) === 'sure' && pickName === s.aiName)
    || (fingerTop >= 0.75 && fingerMargin >= 0.15 && pickName === f.aiName)
    || ((nameScore ?? 0) >= 0.85 && !!nameCands[0]?.cards[0] && nameKey(pickName) === nameKey(nameCands[0].cards[0].name))
  );
  console.debug('identifyByIllust', {
    name: pickName, aiName: s.aiName, topSim: +s.topSim.toFixed(3), margin: +s.margin.toFixed(3),
    fingerName: f.aiName, fingerTop: +fingerTop.toFixed(3), fingerMargin: +fingerMargin.toFixed(3),
    confident, nameScore: nameScore == null ? null : +nameScore.toFixed(2), sure,
  });
  return {
    candidates: [], lines: [], preview: '', exact: [], ranked, costCiv: null,
    topSim: s.topSim, margin: s.margin, aiName: s.aiName, fast: sure, nameScore, illustOnly: true,
    fingerTop, orientScore: base.orientScore,
  };
}

export interface IllustOptions {
  cardDb: CardDb;
  /** identifyCard の aiInset と同じ（そのままの画像と、四辺をこの割合だけ内側に切った画像の、似ているほうを使う） */
  aiInset?: number;
  /** 迷ったときにカード名の帯を読むための索引（無ければ名前は読まない） */
  nameIndex?: NameIndex | null;
}

export async function identifyByIllust(card: HTMLCanvasElement, o: IllustOptions): Promise<IdentifyResult> {
  return illustFinish(await illustBase(card, o.cardDb, o.aiInset ?? 0), o.cardDb, o.nameIndex);
}

/**
 * 横向きカードの2通りの向きをまとめて判別する。向きは色の配置の似ている度合いで決め、
 * 追加の計算（グレースケールAI・名前の読み取り）は決まった向きにだけ行う。
 * 戻り値の viewIndex が正立と判定した向き
 */
export async function identifyByIllustViews(cards: HTMLCanvasElement[], o: IllustOptions): Promise<{ res: IdentifyResult; viewIndex: number }> {
  const bases: IllustBase[] = [];
  for (const c of cards) bases.push(await illustBase(c, o.cardDb, o.aiInset ?? 0));
  let viewIndex = bases.reduce((b, x, j) => (x.orientScore > bases[b].orientScore ? j : b), 0);
  // どちらの向きも色の配置が弱いとき（全面箔など）は、グレースケール化したAIの
  // 似ている度合いが高い向きを正立とする。色の配置だけでは逆向きを選ぶ例があった
  // （スローリー・チェーン: 逆向き 0.645 > 正立 0.463、グレースケールAIは正立 0.738 > 逆向き約0.63）
  let preGray: Awaited<ReturnType<typeof matchEmbed>> | undefined;
  if (bases.length > 1 && Math.max(...bases.map((b) => b.orientScore)) < 0.68) {
    const grays = [];
    for (const b of bases) grays.push(await grayMatch(b.card));
    const gTop = grays.map((g) => g?.top[0]?.sim ?? 0);
    if (Math.max(...gTop) > 0) {
      viewIndex = gTop.reduce((b, x, j) => (x > gTop[b] ? j : b), 0);
      preGray = grays[viewIndex];
    }
  }
  return { res: await illustFinish(bases[viewIndex], o.cardDb, o.nameIndex, preGray), viewIndex };
}
