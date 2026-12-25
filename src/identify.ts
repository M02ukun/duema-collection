/**
 * まっすぐに直したカード画像1枚から、どのカードかを判別する（1枚撮り・まとめ撮りで共通）。
 * 右下の番号が読めればそれで確定。読めなければ、まず画像認識AIで照合し、
 * 別の名前のカードとはっきり差がついていればそこで決める（文字の読み取りを省いて速くする）。
 * 決め手がないときだけ、名前の文字・イラストの色の配置・AIの特徴・コストと文明を合わせて順位をつける。
 */
import type { CardDb, MasterCard } from './carddb';
import { cropCard, recognizeCardByName, type NameIndex, type NameRecResult } from './namerec';
import { recognizeCode } from './ocr';
import { loadFeatures, matchImage } from './imagerec';
import { matchEmbed } from './embed';
import { costCivScore, readCiv, readCost, type CostCiv } from './costciv';

export interface IdentifyResult extends NameRecResult {
  exact: MasterCard[];
  ranked: { card: MasterCard; score: number }[];
  costCiv: CostCiv | null;
  /** AIでいちばん似ていたカードとの似ている度合い（0〜1）。低ければデュエマのカードではないかもしれない */
  topSim: number;
}

/**
 * AIだけで決めてよい（名前とコストの読み取りを省く）条件。
 * まだ実機の写真で調整していないので、迷ったら従来どおり全部読む側に倒している。
 * - 似ている度合いの下限 0.85: まとめ撮りの「判別できた」は 0.8 以上なので、それより一段厳しくする
 * - 別の名前のカードとの差 0.10: AIの点数は「いちばん似ているカードとの差が 0.12 で 0 点」なので、
 *   差が 0.10 あれば別の名前のカードのAIの点数は 0.17 以下になる。従来の計算（名前 0.35・AI 0.55・色 0.1、
 *   名前とAIの両方が 0.6 超えで +0.2）で別の名前のカードが逆転するには、名前の読み取りもコストと文明も
 *   そろってそちらを推す必要があり、AIの1位がそのまま1位になる場合だけを拾える。
 *   同じ名前の再録（同じイラストが多い）が上位に並ぶのは正常なので、差は「別の名前のカード」とだけ比べる
 */
const FAST_MIN_SIM = 0.85;
const FAST_MIN_MARGIN = 0.1;

/** 名前を読まずに返すときの preview（名前の読み取りと同じ大きさの画像） */
const previewOf = (card: HTMLCanvasElement) => cropCard(card, { x: 0, y: 0, w: 1, h: 1 }).toDataURL('image/jpeg', 0.7);

export async function identifyCard(card: HTMLCanvasElement, o: {
  cardDb: CardDb;
  nameIndex: NameIndex;
  knownSets: string[];
  lockedSet?: string;
  /** 輪郭が取れなかった写真のときに試す切り出し */
  crops?: HTMLCanvasElement[];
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
    return { candidates: [], lines: [], preview: previewOf(card), exact, ranked: [], costCiv: civOnly, topSim: 0 };
  }

  // 画像認識AI（Googleレンズのような方式）で照合する
  stage('イラストを照合しています…');
  const crops = o.crops ?? [card];
  const em = await matchEmbed(crops).catch((e) => { console.warn(e); return null; });
  const topSim = em?.top[0]?.sim ?? 0;
  // AIの似ている度合いは、どのカードでもそれなりに高く出るので、いちばん似ているカードとの差で見る
  const aiOf = (id: string) => (em ? Math.max(0, Math.min(1, 1 - (topSim - em.simOf(id)) / 0.12)) : 0);

  if (em && em.top.length && !o.crops) {
    const top = cardDb.byId.get(em.top[0].id);
    // 別の名前でいちばん似ているカード。上位がすべて同じ名前なら、上位の最下位より似ていることはないのでそれで見積もる
    const other = em.top.find((t) => cardDb.byId.get(t.id)?.name !== top?.name) ?? em.top[em.top.length - 1];
    const margin = topSim - other.sim;
    // 枠の色がはっきり別の文明を示していたら、AIだけでは決めない
    const civOk = !top || !civOnly || costCivScore(civOnly, top) >= 0;
    const fast = !!top && topSim >= FAST_MIN_SIM && margin >= FAST_MIN_MARGIN && civOk;
    console.debug('identify: fast', fast, { name: top?.name, topSim: +topSim.toFixed(3), margin: +margin.toFixed(3), civOk });
    if (fast) {
      // 従来の計算で名前の読み取りが担っていた分（0.35 と +0.2）を、上の「差」の確認で置き換えたので、AIの点数を主にする。
      // 1位は 0.9 以上（まとめ撮りの「判別できた」の 0.75 を満たす）、別の名前のカードは 0.15 前後以下になり、
      // 同じ名前の再録はAIの点数どおりに1位の近くに並ぶ
      const ranked = em.top
        .map((t) => ({ card: cardDb.byId.get(t.id), score: 0.9 * aiOf(t.id) }))
        .filter((x): x is { card: MasterCard; score: number } => !!x.card)
        .map((x) => (civOnly ? { ...x, score: x.score + 0.25 * costCivScore(civOnly, x.card) } : x))
        .sort((a, b) => b.score - a.score)
        .slice(0, 12);
      return { candidates: [], lines: [], preview: previewOf(card), exact, ranked, costCiv: civOnly, topSim };
    }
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
  return { ...r, exact, ranked, costCiv: cc, topSim };
}
