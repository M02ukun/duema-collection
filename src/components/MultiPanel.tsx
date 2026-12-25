import { useState } from 'react';
import type { CardDb, MasterCard } from '../carddb';
import type { NameIndex } from '../namerec';
import { warpCard } from '../cardDetect';
import { detectCards } from '../multiDetect';
import { identifyCard, judge, type IdentifyResult, type Verdict } from '../identify';
import { CardThumb } from './AddPanel';
import { CostBadge } from './CostBadge';
import type { Civilization } from '../types';

interface Item {
  photo: string;
  res: IdentifyResult | null;
  /** 候補のカード名（上から順） */
  names: string[];
  pick: MasterCard | null;
  on: boolean;
  /** 判別の確かさ（judge の結果）。判別前は null */
  verdict: Verdict | null;
}

/**
 * まとめ撮りでは、四隅がスリーブの外側に合うことが多い。灰色のスリーブのふちが入るとAIの照合が大きく乱れる
 * （テスト写真の5枚で、そのままだと1位が正しいのは3枚、四辺を 3% 内側に切ると5枚とも正しかった）。
 * ただしスリーブなしのカードでは、内側に切ると外枠が欠けてかえって悪くなる（合成テスト100枚で正解 49 → 38）。
 * そこで両方をAIに渡し、カードごとに似ているほうを使う（スリーブあり 40 → 46、なし 49 → 46、テスト写真 5枚とも正解）。
 * AIの計算が1回増える（1枚あたり数百ms）が、OCR を省ける高速パスに入る数が増えるぶんで取り返せる見込み
 */
const AI_INSET = 0.03;

/**
 * AIの似ている度合いがこれ未満なら、カードでない物とみなして名前・コストの読み取り（1枚あたり数秒）を省く。
 * 写真の中のカードでない所（机・床・袋・ティッシュ・ポケモンのスリーブ束等）は 0.16〜0.47、本物のカードは
 * 劣化させた合成テストの最低でも 0.56 だった。本物のカードを取りこぼさないよう、0.56 から十分離した 0.45 にする
 * （0.45〜0.5 のカードでない物は、従来どおり全部読んでから「カードじゃないかも」に分ける）
 */
const SKIP_OCR_BELOW_SIM = 0.45;

/** 机に並べた複数のカードを1枚の写真から判別して、まとめて登録する */
export function MultiPanel({ cardDb, nameIndex, knownSets, lockedSet, onRegister, notify }: {
  cardDb: CardDb;
  nameIndex: NameIndex;
  knownSets: string[];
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
      const cards = found.map((d) => warpCard(img, d.corners, 1300));
      const list: Item[] = cards.map((c) => ({ photo: c.toDataURL('image/jpeg', 0.6), res: null, names: [], pick: null, on: false, verdict: null }));
      setItems(list);
      for (let i = 0; i < cards.length; i++) {
        setBusy(`判別しています… ${i + 1}/${cards.length}`);
        const r = await identifyCard(cards[i], { cardDb, nameIndex, knownSets, lockedSet, aiInset: AI_INSET, skipOcrBelowSim: SKIP_OCR_BELOW_SIM });
        const order = [...r.exact, ...r.ranked.map((x) => x.card)];
        const names = [...new Set(order.map((c) => c.name))].slice(0, 6);
        const verdict = judge(r);
        list[i] = { ...list[i], res: r, names, pick: order[0] ?? null, on: !!order[0] && verdict === 'sure', verdict };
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
              <select value={x.pick.name} onChange={(e) => update(i, { pick: cardDb.sameName(e.target.value)[0] ?? null, on: true })}>
                {x.names.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
              {x.verdict === 'check' && <span className="multi-warn">要確認（候補が合っているか確かめてください）</span>}
              {x.verdict === 'notCard' && <span className="multi-warn">デュエマのカードではないかも</span>}
              {same.length > 1 && (
                <div className="multi-ills">
                  {same.map((c) => (
                    <button key={c.id} className={c.id === x.pick!.id ? 'on' : ''} onClick={() => update(i, { pick: c, on: true })} title={`${c.set} ${c.no}`}>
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
      {busy && <p className="progress-line"><span className="spinner" />{busy}</p>}
      {error && <p className="error">{error}</p>}
      {items.length > 0 && (
        <ul className="multi-list">
          {items.map((x, i) => (x.verdict === 'notCard' ? null : row(x, i)))}
        </ul>
      )}
      {notCards.length > 0 && (
        // AIの似ている度合いも名前の読み取りも低いもの（机の上の小物・別のゲームのカード等）は、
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
