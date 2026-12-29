import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { keepButtonPosition } from '../scrollAnchor';
import { addCard, db, putOwnedCard } from '../db';
import { cardImageUrl, normName, normNo, normSet, type CardDb } from '../carddb';
import { CARD_TYPES, CIVILIZATIONS, CIV_COLORS, makeCardId, type Card, type Civilization } from '../types';

export interface FormValues {
  setCode: string;
  number: string;
  name: string;
  cost: string;
  civilizations: Civilization[];
  type: string;
  race: string;
  power: string;
  rarity: string;
  memo: string;
}

export const EMPTY_FORM: FormValues = {
  setCode: '', number: '', name: '', cost: '', civilizations: [], type: 'クリーチャー',
  race: '', power: '', rarity: '', memo: '',
};

export function cardToForm(c: Card): FormValues {
  return {
    setCode: c.setCode, number: c.number, name: c.name,
    cost: c.cost == null ? '' : String(c.cost), civilizations: c.civilizations,
    type: c.type, race: c.race, power: c.power == null ? '' : String(c.power),
    rarity: c.rarity, memo: c.memo,
  };
}

function toNum(s: string): number | null {
  const t = s.replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0)).replace(/[^\d]/g, '');
  return t === '' ? null : Number(t);
}

interface Props {
  /** 外から（OCR など）値を流し込むとき用。key を変えると反映される */
  initial: Partial<FormValues>;
  /** 編集モードのときの元カード */
  editing?: Card;
  onSaved: (msg: string) => void;
  onCancel?: () => void;
  /** 公式カードリスト。パック記号＋番号が公式リストにあれば、所持記録は公式カードIDで作る */
  cardDb?: CardDb | null;
  /** 固定しているパック記号（同じパックを続けて登録するとき用） */
  lockedSet?: string;
  onLockChange?: (setCode: string) => void;
}

export function CardForm({ initial, editing, onSaved, onCancel, cardDb, lockedSet = '', onLockChange }: Props) {
  const [v, setV] = useState<FormValues>({
    ...EMPTY_FORM,
    ...(editing ? cardToForm(editing) : { setCode: lockedSet }),
    ...Object.fromEntries(Object.entries(initial).filter(([, x]) => x !== '' && x != null)),
  });
  const [addCount, setAddCount] = useState(1);
  const [ownedCount, setOwnedCount] = useState(editing?.count ?? 0);
  const autofilledId = useRef<string | null>(editing?.id ?? null);
  const names = useLiveQuery(() => db.cards.orderBy('name').uniqueKeys(), []) as string[] | undefined;

  const set = <K extends keyof FormValues>(k: K, val: FormValues[K]) => setV((p) => ({ ...p, [k]: val }));

  // パック記号＋番号が公式リストにあれば、その公式カード（公式IDで記録する）。
  // 以前はここで「セット#番号」形式のIDを作ってしまい、デッキ項目の公式IDと
  // 一致せず絵柄単位の不足計算で未所持扱いになっていた
  const official = v.setCode.trim() && v.number.trim()
    ? cardDb?.findByCode(v.setCode, v.number)[0]
    : undefined;

  // パック記号＋番号が登録済みのカードと一致したら、残りの項目を自動で埋める
  useEffect(() => {
    if (editing) return;
    const ids = [official?.id, makeCardId(v.setCode, v.number, '')].filter((x): x is string => !!x && !x.startsWith('manual:'));
    if (!ids.length || ids.includes(autofilledId.current ?? '')) return;
    let cancelled = false;
    (async () => {
      for (const id of ids) {
        const c = await db.cards.get(id);
        if (cancelled) return;
        if (!c) continue;
        autofilledId.current = id;
        setV((p) => ({ ...cardToForm(c), setCode: p.setCode, number: p.number, rarity: c.rarity || p.rarity }));
        setOwnedCount(c.count);
        return;
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v.setCode, v.number, editing, official?.id]);

  // 番号なしの手入力で、登録済みのカード名を選んだときも自動で埋める。
  // 名前は表記ゆれ（半角/全角・記号）を区別しない（B と Ｂ で別の所持記録ができないように）。
  // 完全一致の記録があればそれを優先する
  async function onNameBlur() {
    if (editing || v.setCode || v.number || !v.name) return;
    const n = normName(v.name);
    const c = (await db.cards.where('name').equals(v.name).first())
      ?? (n ? await db.cards.filter((x) => normName(x.name) === n).first() : undefined);
    if (c) {
      setV(cardToForm(c));
      setOwnedCount(c.count);
    }
  }

  function toggleCiv(c: Civilization) {
    set('civilizations', v.civilizations.includes(c) ? v.civilizations.filter((x) => x !== c) : [...v.civilizations, c]);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!v.name.trim()) return alertMsg('カード名を入力してください');
    // 所持記録のIDは、公式リストにあれば必ず公式カードIDを使う。
    // 編集でパック記号・番号を変えていないときは元のIDを保つ
    // （公式IDの記録を編集しただけで「セット#番号」形式に化けないように）
    const sameCode = editing
      && normSet(v.setCode) === normSet(editing.setCode)
      && normNo(v.number) === normNo(editing.number);
    const id = official?.id ?? (sameCode ? editing.id : makeCardId(v.setCode, v.number, v.name));
    const base = {
      id,
      setCode: official?.set ?? v.setCode.trim().toUpperCase(),
      number: official?.no ?? v.number.trim().toUpperCase(),
      name: v.name.trim(),
      cost: toNum(v.cost),
      civilizations: CIVILIZATIONS.filter((c) => v.civilizations.includes(c)),
      type: v.type,
      race: v.race.trim(),
      power: toNum(v.power),
      rarity: v.rarity.trim().toUpperCase(),
      memo: v.memo,
      img: official?.img ?? editing?.img,
    };
    if (editing) {
      // 公式IDへ寄せた先に既に記録があれば、枚数を合算して統合する
      const existing = id !== editing.id ? await db.cards.get(id) : undefined;
      // 所持枚数を0にして保存したら、所持記録ごと消す（箱からも外す）
      await putOwnedCard(
        { ...editing, ...base, count: ownedCount + (existing?.count ?? 0) },
        editing.id,
      );
      onSaved(ownedCount > 0 ? `「${base.name}」を更新しました` : `「${base.name}」を0枚にしたので、所持から外しました`);
    } else {
      await addCard(base, addCount);
      onSaved(`「${base.name}」を ${addCount} 枚登録しました`);
      setV({ ...EMPTY_FORM, setCode: lockedSet });
      setAddCount(1);
      setOwnedCount(0);
      autofilledId.current = null;
    }
  }

  const [msg, setMsg] = useState('');
  function alertMsg(m: string) {
    setMsg(m);
    setTimeout(() => setMsg(''), 3000);
  }

  const searchQ = encodeURIComponent(['デュエマ', v.setCode, v.number, v.name].filter(Boolean).join(' '));

  return (
    <form className="panel card-form" onSubmit={submit}>
      <h2>{editing ? 'カードを編集' : 'カード情報'}</h2>
      {editing && cardImageUrl(editing) && (
        <img className="detail-img" src={cardImageUrl(editing)!} alt={editing.name} referrerPolicy="no-referrer"
          onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }} />
      )}
      {!editing && ownedCount > 0 && <p className="ok">登録済み（{ownedCount}枚）</p>}
      <div className="grid2">
        <label>パック記号<input value={v.setCode} onChange={(e) => set('setCode', e.target.value)} placeholder="24RP3" autoCapitalize="characters" /></label>
        <label>番号<input value={v.number} onChange={(e) => set('number', e.target.value)} placeholder="19/76" /></label>
      </div>
      {!editing && onLockChange && (
        <label className="check">
          <input type="checkbox" checked={!!lockedSet && lockedSet === v.setCode}
            disabled={!v.setCode} onChange={(e) => onLockChange(e.target.checked ? v.setCode : '')} />
          このパック記号を固定する（同じパックを続けて登録するとき。番号だけ読めればOKになります）
        </label>
      )}
      {(v.setCode || v.number || v.name) && (
        <p className="links">
          調べる: <a href="https://dm.takaratomy.co.jp/card/" target="_blank" rel="noreferrer">公式カード検索</a>
          {' / '}<a href={`https://www.google.com/search?q=${searchQ}`} target="_blank" rel="noreferrer">Google</a>
        </p>
      )}
      <label>カード名 *
        <input value={v.name} onChange={(e) => set('name', e.target.value)} onBlur={onNameBlur} list="card-names" required />
        <datalist id="card-names">{names?.map((n) => <option key={n} value={n} />)}</datalist>
      </label>
      <div className="field">
        <span>文明</span>
        <div className="civ-toggle">
          {CIVILIZATIONS.map((c) => (
            <button type="button" key={c} className={v.civilizations.includes(c) ? 'on' : ''}
              style={{ '--civ': CIV_COLORS[c] } as React.CSSProperties} onClick={() => toggleCiv(c)}>{c}</button>
          ))}
        </div>
      </div>
      <div className="grid3">
        <label>コスト<input value={v.cost} onChange={(e) => set('cost', e.target.value)} inputMode="numeric" /></label>
        <label>パワー<input value={v.power} onChange={(e) => set('power', e.target.value)} inputMode="numeric" /></label>
        <label>レアリティ<input value={v.rarity} onChange={(e) => set('rarity', e.target.value)} placeholder="SR" list="rarities" />
          <datalist id="rarities">{['C', 'U', 'R', 'VR', 'SR', 'MR', 'OR', 'DM', 'KGM', 'SP'].map((r) => <option key={r} value={r} />)}</datalist>
        </label>
      </div>
      <div className="grid2">
        <label>種類
          <input value={v.type} onChange={(e) => set('type', e.target.value)} list="card-types" />
          <datalist id="card-types">{CARD_TYPES.map((t) => <option key={t} value={t} />)}</datalist>
        </label>
        <label>種族<input value={v.race} onChange={(e) => set('race', e.target.value)} /></label>
      </div>
      <label>メモ<input value={v.memo} onChange={(e) => set('memo', e.target.value)} placeholder="デッキ用、トレード候補 など" /></label>
      {editing ? (
        <label>所持枚数<Counter value={ownedCount} onChange={setOwnedCount} min={0} /></label>
      ) : (
        <label>登録する枚数<Counter value={addCount} onChange={setAddCount} min={1} /></label>
      )}
      {msg && <p className="error">{msg}</p>}
      <div className="row">
        <button className="btn primary" type="submit">{editing ? '保存' : '登録する'}</button>
        {onCancel && <button className="btn" type="button" onClick={onCancel}>キャンセル</button>}
      </div>
    </form>
  );
}

export function Counter({ value, onChange, min = 0 }: { value: number; onChange: (n: number) => void; min?: number }) {
  return (
    <span className="counter">
      <button type="button" onClick={(e) => keepButtonPosition(e.currentTarget, () => onChange(Math.max(min, value - 1)))}>−</button>
      <b>{value}</b>
      <button type="button" onClick={(e) => keepButtonPosition(e.currentTarget, () => onChange(value + 1))}>＋</button>
    </span>
  );
}
