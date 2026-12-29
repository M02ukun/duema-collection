import { useState } from 'react';
import { nameKey, normSet, type CardDb, type MasterCard } from '../carddb';
import { warpCard } from '../cardDetect';
import { detectCards, portraitOrders } from '../multiDetect';
import { identifyByIllustViews, judge, type IdentifyResult, type Verdict } from '../identify';
import type { NameIndex } from '../namerec';
import { CardThumb } from './AddPanel';
import { CostBadge } from './CostBadge';
import type { Civilization } from '../types';

interface Item {
  photo: string;
  res: IdentifyResult | null;
  /** 候補のカード名（上から順。同名グループの代表の表記で、表記ゆれの刷は1つにまとめる） */
  names: string[];
  pick: MasterCard | null;
  on: boolean;
  /** 判別の確かさ（judge の結果）。判別前は null */
  verdict: Verdict | null;
  /**
   * どの刷りか決まっている（同じ名前のカードが1種類しかない、または下のイラスト一覧から選んだ）。
   * イラストだけの判別では番号を読まないので、同じ名前が複数あると決まらない
   */
  printFixed: boolean;
}

/**
 * まとめ撮りでは、四隅がスリーブの外側に合うことが多い。灰色のスリーブのふちが入るとAIの照合が大きく乱れる
 * （テスト写真の5枚で、そのままだと1位が正しいのは3枚、四辺を 3% 内側に切ると5枚とも正しかった）。
 * ただしスリーブなしのカードでは、内側に切ると外枠が欠けてかえって悪くなる（合成テスト100枚で正解 49 → 38）。
 * そこで両方をAIに渡し、カードごとに似ているほうを使う（スリーブあり 40 → 46、なし 49 → 46、テスト写真 5枚とも正解）。
 * イラストだけの判別に変えたあとも残す。AIの計算は1枚2回になる（Node で1回およそ 0.8〜0.9 秒）が、
 * 1回にするとスリーブありかなしのどちらかで正解が大きく減り（上の数字）、「要確認」が増えて手で直す時間のほうが長くなるため
 */
const AI_INSET = 0.03;

/**
 * 名前に対応する刷りを1枚選ぶ（所持カードは刷り＝収録番号ごとのレコードで持つので、名前だけでは登録できない）。
 * 1. パックを固定しているなら、そのパックの刷り
 * 2. AIの候補に入っている刷りのうち、いちばん上（イラストがいちばん近い刷り）
 * 3. どちらもなければ、その名前の最初の刷り（cardDb.sameName の先頭＝新しい刷り）
 * 名前は表記ゆれ（半角/全角など）を区別しない（nameKey で比べる）
 */
function representative(cardDb: CardDb, name: string, res: IdentifyResult | null, lockedSet: string): MasterCard | null {
  const same = cardDb.sameName(name);
  if (lockedSet) {
    const inSet = same.find((c) => normSet(c.set) === normSet(lockedSet));
    if (inSet) return inSet;
  }
  const k = nameKey(name);
  return res?.ranked.find((x) => nameKey(x.card.name) === k)?.card ?? same[0] ?? null;
}

/** 机に並べた複数のカードを1枚の写真から判別して、まとめて登録する */
export function MultiPanel({ cardDb, nameIndex, lockedSet, onRegister, notify }: {
  cardDb: CardDb;
  nameIndex?: NameIndex | null;
  lockedSet: string;
  onRegister: (cards: { card: MasterCard; n: number }[]) => Promise<void>;
  notify: (m: string) => void;
}) {
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  async function onPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setError('');
    setItems([]);
    setBusy('カードを探しています…');
    try {
      const img = new Image();
      img.src = URL.createObjectURL(f);
      await img.decode();
      const found = detectCards(img);
      if (!found.length) { setError('カードが見つかりませんでした。無地の机に、少し間をあけて並べて撮ってください'); return; }
      // 写真の中で横向きのカードは、正立の向きが2通り考えられるので両方切り出す（portraitOrders）
      const views = found.map((d) => portraitOrders(d.corners).map((c) => warpCard(img, c, 1300)));
      const list: Item[] = views.map((v) => ({ photo: v[0].toDataURL('image/jpeg', 0.6), res: null, names: [], pick: null, on: false, verdict: null, printFixed: false }));
      setItems(list);
      for (let i = 0; i < views.length; i++) {
        setBusy(`判別しています… ${i + 1}/${views.length}`);
        // AIの照合と色の配置の照合で判別する。番号・コストの文字は読まず、名前も迷ったときだけ読む。
        // 向きが2通りあるときは、色の配置の似ている度合い（orientScore）が高いほうを正立とみなして使う
        // （AIの似ている度合いは逆向きでも高く出ることがあり、向きの判定には向かない）
        const { res: r, viewIndex } = await identifyByIllustViews(views[i], { cardDb, aiInset: AI_INSET, nameIndex });
        list[i] = { ...list[i], photo: views[i][viewIndex].toDataURL('image/jpeg', 0.6) };
        if (!r) continue;
        const names = [...new Set(r.ranked.map((x) => cardDb.displayName(x.card.name)))].slice(0, 6);
        const pick = names.length ? representative(cardDb, names[0], r, lockedSet) : null;
        const verdict = judge(r);
        list[i] = { ...list[i], res: r, names, pick, on: !!pick && verdict === 'sure', verdict, printFixed: !!pick && cardDb.sameName(pick.name).length <= 1 };
        setItems([...list]);
      }
      URL.revokeObjectURL(img.src);
    } catch (err) {
      console.error(err);
      setError('読み取りに失敗しました');
    } finally {
      setBusy('');
    }
  }

  function update(i: number, p: Partial<Item>) {
    setItems((xs) => xs.map((x, k) => (k === i ? { ...x, ...p } : x)));
  }

  const chosen = items.filter((x) => x.on && x.pick);
  async function register() {
    // 同じカードが複数写っていれば枚数にまとめる
    const m = new Map<string, { card: MasterCard; n: number }>();
    for (const x of chosen) {
      const e = m.get(x.pick!.id) ?? { card: x.pick!, n: 0 };
      e.n++;
      m.set(x.pick!.id, e);
    }
    await onRegister([...m.values()]);
    notify(`${chosen.length}枚を登録しました`);
    setItems([]);
  }

  // 同じカードが何枚写っているか
  const dup = new Map<string, number>();
  for (const x of chosen) dup.set(x.pick!.id, (dup.get(x.pick!.id) ?? 0) + 1);

  const notCards = items.filter((x) => x.verdict === 'notCard');

  function row(x: Item, i: number) {
    const same = x.pick ? cardDb.sameName(x.pick.name) : [];
    return (
      <li key={i} className={x.on ? 'on' : ''}>
        <img className="multi-photo" src={x.photo} alt="" />
        <div className="multi-body">
          {!x.res ? <span className="hint">待機中</span> : !x.pick ? <span className="hint">判別できませんでした</span> : (
            <>
              <select value={cardDb.displayName(x.pick.name)} onChange={(e) => {
                const pick = representative(cardDb, e.target.value, x.res, lockedSet);
                update(i, { pick, on: !!pick, printFixed: !!pick && cardDb.sameName(pick.name).length <= 1 });
              }}>
                {x.names.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
              {x.verdict === 'check' && <span className="multi-warn">要確認（候補が合っているか確かめてください）</span>}
              {x.verdict === 'notCard' && <span className="multi-warn">デュエマのカードではないかも</span>}
              {same.length > 1 && !x.printFixed && (
                <span className="hint">収録は未確定（イラストがいちばん近い収録で登録します。違えば下から選んでください）</span>
              )}
              {same.length > 1 && (
                <div className="multi-ills">
                  {same.map((c) => (
                    <button key={c.id} className={c.id === x.pick!.id ? 'on' : ''} onClick={() => update(i, { pick: c, on: true, printFixed: true })} title={`${c.set} ${c.no}`}>
                      <CardThumb card={c} fallback={<CostBadge cost={c.cost} civs={c.civ as Civilization[]} />} />
                      <span>{c.set}</span>
                    </button>
                  ))}
                </div>
              )}
              <label className="check">
                <input type="checkbox" checked={x.on} onChange={(e) => update(i, { on: e.target.checked })} /> 登録する
                {x.on && (dup.get(x.pick.id) ?? 0) > 1 && <span className="hint"> · 同じカード{dup.get(x.pick.id)}枚</span>}
              </label>
            </>
          )}
        </div>
      </li>
    );
  }

  return (
    <div className="stack">
      <div className="row">
        <label className={`btn primary file-btn grow ${busy ? 'disabled' : ''}`}>
          📷 まとめて撮る
          <input type="file" accept="image/*" capture="environment" onChange={onPhoto} hidden disabled={!!busy} />
        </label>
        <label className={`btn file-btn ${busy ? 'disabled' : ''}`}>
          写真を選ぶ
          <input type="file" accept="image/*" onChange={onPhoto} hidden disabled={!!busy} />
        </label>
      </div>
      <p className="hint">イラストと色の配置で高速に判別します（番号は読まないので、収録は未確定になります）</p>
      {busy && <p className="progress-line"><span className="spinner" />{busy}</p>}
      {error && <p className="error">{error}</p>}
      {items.length > 0 && (
        <ul className="multi-list">
          {items.map((x, i) => (x.verdict === 'notCard' ? null : row(x, i)))}
        </ul>
      )}
      {notCards.length > 0 && (
        // AIの似ている度合いが低いもの（机の上の小物・別のゲームのカード等）は、
        // 消さずに折りたたんで下に分ける。本物のカードが紛れていても、開けば登録できる
        <details className="multi-notcard">
          <summary>カードじゃないかも（{notCards.length}件）</summary>
          <ul className="multi-list">
            {items.map((x, i) => (x.verdict === 'notCard' ? row(x, i) : null))}
          </ul>
        </details>
      )}
      {items.length > 0 && !busy && (
        <button className="btn primary" disabled={!chosen.length} onClick={register}>{chosen.length}枚を登録</button>
      )}
    </div>
  );
}
