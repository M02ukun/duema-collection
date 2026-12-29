import { useEffect, useMemo, useState } from 'react';
import { useBackLayer } from '../history';
import { useLiveQuery } from 'dexie-react-hooks';
import { changeOwnedCount, db, deleteOwnedCard } from '../db';
import { CARD_TYPES, CIVILIZATIONS, CIV_COLORS, type Card, type Civilization } from '../types';
import { CardForm } from './CardForm';
import { civBg } from './CostBadge';
import { cardImageUrl, normName, type CardDb } from '../carddb';
import { placeLabel, type Storage } from '../storage';
import { Places } from './Places';
import { useSetRelease } from '../setRelease';
import { usePrices } from '../prices';
import { keepButtonPosition } from '../scrollAnchor';
import {
  NO_RARITY, YEAR_ONLY_MONTH, entryPrice, groupEntries, matchesFilters, priceSummary, rarityOptions, releaseOf, releaseYears,
  sortEntries, summarize, toPrintEntries, typeOptions, type Entry, type ReleaseIndex,
} from '../../shared/collectionView.mjs';

type SortKey = 'release' | 'cost' | 'name' | 'createdAt' | 'count' | 'number' | 'power' | 'price';
const SORT_LABELS: Record<SortKey, string> = {
  cost: 'コスト', name: '名前', createdAt: '登録日', count: '枚数', release: '収録順（発売順）', number: 'パック・番号', power: 'パワー',
  price: '価格（1枚あたり）',
};
const SORT_ORDER: SortKey[] = ['cost', 'name', 'power', 'count', 'createdAt', 'release', 'number', 'price'];
const GRID_COLS = ['auto', '2', '3', '4', '5', '6'] as const;
type GridCols = typeof GRID_COLS[number];
type CivMode = 'any' | 'all' | 'mono' | 'multi';

/** 端末に保存する一覧の設定（キーワードは保存しない） */
interface ListPrefs {
  sortKey: SortKey;
  desc: boolean;
  /** 同名カードをまとめて表示 */
  grouped: boolean;
  civs: Civilization[];
  civMode: CivMode;
  costMin: string;
  costMax: string;
  types: string[];
  rarities: string[];
  setCode: string;
  place: string;
  yearFrom: string;
  yearTo: string;
}
const PREFS_KEY = 'listPrefs';
const FILTER_DEFAULTS = {
  civs: [] as Civilization[], civMode: 'any' as CivMode, costMin: '', costMax: '',
  types: [] as string[], rarities: [] as string[], setCode: '', place: '', yearFrom: '', yearTo: '',
};
const DEFAULT_PREFS: ListPrefs = { sortKey: 'cost', desc: false, grouped: false, ...FILTER_DEFAULTS };

function loadPrefs(): ListPrefs {
  let raw: Record<string, unknown> = {};
  try { raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') ?? {}; } catch { /* 壊れていたら初期値 */ }
  const str = (v: unknown, d: string) => (typeof v === 'string' ? v : d);
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const digits = (v: unknown) => str(v, '').replace(/\D/g, '');
  return {
    sortKey: (Object.keys(SORT_LABELS) as SortKey[]).includes(raw.sortKey as SortKey) ? (raw.sortKey as SortKey) : DEFAULT_PREFS.sortKey,
    desc: raw.desc === true,
    grouped: raw.grouped === true,
    civs: strs(raw.civs).filter((c): c is Civilization => (CIVILIZATIONS as readonly string[]).includes(c)),
    civMode: (['any', 'all', 'mono', 'multi'] as const).includes(raw.civMode as CivMode) ? (raw.civMode as CivMode) : 'any',
    costMin: digits(raw.costMin),
    costMax: digits(raw.costMax),
    types: strs(raw.types),
    rarities: strs(raw.rarities),
    setCode: str(raw.setCode, ''),
    place: str(raw.place, ''),
    yearFrom: digits(raw.yearFrom),
    yearTo: digits(raw.yearTo),
  };
}

/** 発売時期の表示（年だけ分かるものは「年」まで） */
function releaseLabel(setCode: string, idx: ReleaseIndex | null | undefined): string {
  const r = releaseOf(setCode, idx);
  if (!r) return '発売時期不明';
  const m = r.rank % 100;
  return m === YEAR_ONLY_MONTH ? `${r.year}年` : `${r.year}年${m}月`;
}

/** 円表示（例: 1806 → ¥1,806） */
const yen = (n: number) => `¥${n.toLocaleString('ja-JP')}`;

const toggle = <T,>(arr: T[], v: T) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);

export function CollectionList({ notify, st, cardDb, onOpenPlace }: {
  notify: (m: string) => void;
  st?: Storage;
  cardDb?: CardDb | null;
  onOpenPlace?: (kind: 'box' | 'deck', id: string) => void;
}) {
  const cards = useLiveQuery(() => db.cards.toArray(), []);
  const release = useSetRelease();
  const releaseReady = !!release;
  const prices = usePrices();
  const [q, setQ] = useState('');
  const [prefs, setPrefs] = useState<ListPrefs>(loadPrefs);
  useEffect(() => {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* 保存できなくても問題ない */ }
  }, [prefs]);
  const set = <K extends keyof ListPrefs>(k: K, v: ListPrefs[K] | ((p: ListPrefs[K]) => ListPrefs[K])) =>
    setPrefs((p) => ({ ...p, [k]: typeof v === 'function' ? (v as (x: ListPrefs[K]) => ListPrefs[K])(p[k]) : v }));
  const { sortKey, desc, grouped, civs, civMode, costMin, costMax, setCode, yearFrom, yearTo } = prefs;

  const [editing, setEditing] = useState<Card | null>(null);
  useBackLayer(!!editing, () => setEditing(null));
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const [view, setViewState] = useState<'grid' | 'list'>(() => {
    try { return localStorage.getItem('view') === 'list' ? 'list' : 'grid'; } catch { return 'grid'; }
  });
  const setView = (v: 'grid' | 'list') => {
    setViewState(v);
    try { localStorage.setItem('view', v); } catch { /* 保存できなくても問題ない */ }
  };
  // イラスト表示の列数。'auto' は従来どおり画面幅に合わせる（スマホ≒3列、PC幅≒6列）
  const [gridCols, setGridColsState] = useState<GridCols>(() => {
    try {
      const v = localStorage.getItem('gridCols');
      return (GRID_COLS as readonly string[]).includes(v ?? '') ? (v as GridCols) : 'auto';
    } catch { return 'auto'; }
  });
  const setGridCols = (v: GridCols) => {
    setGridColsState(v);
    try { localStorage.setItem('gridCols', v); } catch { /* 保存できなくても問題ない */ }
  };

  const owned = useMemo(() => (cards ?? []).filter((c) => c.count > 0), [cards]);
  const types = useMemo(() => typeOptions(owned, CARD_TYPES), [owned]);
  const rarities = useMemo(() => rarityOptions(owned), [owned]);
  const sets = useMemo(() => [...new Set(owned.map((c) => c.setCode).filter(Boolean))].sort(), [owned]);
  const years = useMemo(() => releaseYears(release), [release]);
  const placeOk = (p: string) => !p || !st || p === 'loose'
    || st.boxes.some((b) => `box:${b.id}` === p) || st.decks.some((d) => d.built && `deck:${d.id}` === p);

  // 保存してあった条件のうち、いまの所持カードに無い選択肢は効かせない（選び直せなくなって0件になるのを防ぐ）
  const loaded = !!cards;
  const effTypes = useMemo(() => (loaded ? prefs.types.filter((t) => types.includes(t)) : prefs.types), [loaded, prefs.types, types]);
  const effRarities = useMemo(
    () => (loaded ? prefs.rarities.filter((r) => rarities.includes(r)) : prefs.rarities), [loaded, prefs.rarities, rarities]);
  const effSet = !loaded || sets.includes(setCode) ? setCode : '';
  const effPlace = placeOk(prefs.place) ? prefs.place : '';
  // 「から」「まで」が逆に選ばれていても、その範囲として扱う
  const [y1, y2] = [yearFrom ? Number(yearFrom) : null, yearTo ? Number(yearTo) : null];
  const swapYears = y1 != null && y2 != null && y1 > y2;
  const effYearFrom = releaseReady ? (swapYears ? y2 : y1) : null;
  const effYearTo = releaseReady ? (swapYears ? y1 : y2) : null;
  // 発売時期データが読み込めなければ、収録順はパック・番号順で代わりに並べる
  const effSort: SortKey = sortKey === 'release' && release === null ? 'number'
    // 価格データが読み込めなければ、価格順はコスト順で代わりに並べる
    : sortKey === 'price' && prices === null ? 'cost' : sortKey;

  const entries = useMemo(() => {
    if (!cards) return [];
    const hits = cards.filter((c) => c.count > 0 && matchesFilters(c, {
      kw: q, civs, civMode, types: effTypes, rarities: effRarities, setCode: effSet,
      costMin: costMin === '' ? null : Number(costMin),
      costMax: costMax === '' ? null : Number(costMax),
      yearFrom: effYearFrom, yearTo: effYearTo,
    }, {
      index: release,
      inPlace: effPlace && st
        ? (c) => (effPlace === 'loose' ? st.looseOf(c.id) > 0 : st.placesOf(c.id).some((p) => `${p.kind}:${p.id}` === effPlace))
        : undefined,
    }));
    const es = grouped ? groupEntries(hits, normName, release) : toPrintEntries(hits);
    return sortEntries(es, effSort, desc, release, prices);
  }, [cards, q, civs, civMode, costMin, costMax, effTypes, effRarities, effSet, effPlace,
    effYearFrom, effYearTo, grouped, effSort, desc, release, prices, st]);

  const { kinds: totalKinds, count: totalCount } = summarize(entries);
  const totalPrints = grouped ? entries.reduce((s, e) => s + e.prints.length, 0) : totalKinds;
  const activeFilters = [q, costMin, costMax, effSet, effPlace, effYearFrom != null ? 'y' : '', effYearTo != null ? 'y' : ''].filter(Boolean).length
    + civs.length + effTypes.length + effRarities.length + (civMode !== 'any' ? 1 : 0);
  // 資産総額は所持カード全体、絞り込み中はそれとは別に絞り込み結果の小計も出す
  const assetAll = useMemo(() => (prices ? priceSummary(owned, prices) : null), [owned, prices]);
  const assetHits = prices && activeFilters ? priceSummary(entries, prices) : null;

  async function bump(c: Card, d: number) {
    // 0枚になったら所持記録ごと消える（箱からも外れる。デッキのリストには残る）
    const next = await changeOwnedCount(c.id, d);
    if (next === 0) notify(`「${c.name}」を0枚にしたので、所持から外しました`);
  }

  /** 絞り込みだけ初期化する（並び替え・まとめ表示・表示形式・列数はそのまま） */
  function reset() {
    setQ('');
    setPrefs((p) => ({ ...p, ...FILTER_DEFAULTS }));
  }

  if (editing) {
    return (
      <>
        <CardForm key={editing.id} initial={{}} editing={editing} cardDb={cardDb} onCancel={() => setEditing(null)}
          onSaved={(m) => { notify(m); setEditing(null); }} />
        {st && <div className="panel"><Places st={st} cardId={editing.id} onOpen={onOpenPlace} /></div>}
        <div className="panel">
          <button className="btn danger" onClick={async () => {
            if (!confirm(`「${editing.name}」を削除しますか？`)) return;
            await deleteOwnedCard(editing.id);
            notify(`「${editing.name}」を削除しました`);
            setEditing(null);
          }}>このカードを削除</button>
        </div>
      </>
    );
  }

  /** まとめ表示で1件をタップしたとき: 刷が1つなら編集へ、複数なら内訳を開閉 */
  const tapEntry = (e: Entry<Card>) => {
    if (e.prints.length === 1) setEditing(e.prints[0]);
    else setOpenGroup((g) => (g === e.key ? null : e.key));
  };

  /** 価格の表示（1枚あたり × 枚数 = 小計）。未調査は「価格未調査」で 0円と区別する */
  const priceText = (e: Entry<Card>) => {
    const { unit, subtotal } = entryPrice(e, prices);
    if (unit == null || subtotal == null) return '価格 -（未調査）';
    return e.total > 1 ? `${yen(unit)} × ${e.total}枚 = ${yen(subtotal)}` : yen(unit);
  };

  /** まとめた刷の内訳（刷ごとの画像・パック・発売時期・枚数。タップで編集） */
  const printsPanel = (e: Entry<Card>) => (
    <div className="prints-panel">
      <div className="prints-head">
        <b>{e.rep.name}</b>
        <span>収録違い{e.prints.length}種 / 計{e.total}枚</span>
        {prices && <span className="price-line">{priceText(e)}</span>}
        <button className="btn small" onClick={() => setOpenGroup(null)}>閉じる</button>
      </div>
      <div className="cand-row">
        {e.prints.map((c) => {
          const url = cardImageUrl(c);
          return (
            <div key={c.id} className="group-card">
              <button className="cand-card" onClick={() => setEditing(c)} aria-label={`${c.name}（${c.setCode} ${c.number}）を編集`}>
                {url ? <img className="thumb big" src={url} alt="" loading="lazy" referrerPolicy="no-referrer" />
                  : <span className="cost" style={{ background: civBg(c.civilizations) }}>{c.cost ?? '-'}</span>}
              </button>
              <span className="group-code">
                {[c.setCode, c.number].filter(Boolean).join(' ') || '番号なし'}{c.rarity ? `・${c.rarity}` : ''}<br />
                {releaseLabel(c.setCode, release)}
              </span>
              <span className="counter">
                <button onClick={(e) => keepButtonPosition(e.currentTarget, () => void bump(c, -1))} aria-label="1枚減らす">−</button>
                <b>{c.count}</b>
                <button className="plus" onClick={(e) => keepButtonPosition(e.currentTarget, () => void bump(c, 1))} aria-label="1枚増やす">＋</button>
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );

  const yearSelect = (label: string, v: string, k: 'yearFrom' | 'yearTo') => (
    <label>{label}
      <select value={v} disabled={!releaseReady} onChange={(e) => set(k, e.target.value)}>
        <option value="">指定なし</option>
        {years.map((y) => <option key={y} value={y}>{y}年</option>)}
      </select>
    </label>
  );

  return (
    <>
      <section className="panel filters">
        <div className="row">
          <input className="grow" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="名前・種族・メモで検索" />
          <button className={`btn ${showFilters ? 'primary' : ''}`} onClick={() => setShowFilters((s) => !s)}>
            絞り込み{activeFilters ? `(${activeFilters})` : ''}
          </button>
        </div>
        <div className="civ-toggle">
          {CIVILIZATIONS.map((c) => (
            <button key={c} className={civs.includes(c) ? 'on' : ''} style={{ '--civ': CIV_COLORS[c] } as React.CSSProperties}
              onClick={() => set('civs', (p) => toggle(p, c))}>{c}</button>
          ))}
        </div>
        {showFilters && (
          <div className="filter-more">
            <label>文明の条件
              <select value={civMode} onChange={(e) => set('civMode', e.target.value as CivMode)}>
                <option value="any">選んだ文明のどれかを含む</option>
                <option value="all">選んだ文明をすべて含む</option>
                <option value="mono">単色のみ</option>
                <option value="multi">多色のみ</option>
              </select>
            </label>
            <div className="grid2">
              <label>コスト（下限）<input inputMode="numeric" value={costMin} onChange={(e) => set('costMin', e.target.value.replace(/\D/g, ''))} /></label>
              <label>コスト（上限）<input inputMode="numeric" value={costMax} onChange={(e) => set('costMax', e.target.value.replace(/\D/g, ''))} /></label>
            </div>
            <div className="chip-field">
              <span>種類（複数選べます・どれかに当てはまる）</span>
              <div className="chips">
                {types.map((t) => (
                  <button key={t} className={effTypes.includes(t) ? 'on' : ''} onClick={() => set('types', (p) => toggle(p, t))}>{t}</button>
                ))}
                {!types.length && <span className="hint">所持カードがありません</span>}
              </div>
            </div>
            <div className="chip-field">
              <span>レアリティ（複数選べます）</span>
              <div className="chips">
                {rarities.map((r) => (
                  <button key={r} className={effRarities.includes(r) ? 'on' : ''} onClick={() => set('rarities', (p) => toggle(p, r))}>
                    {r === NO_RARITY ? 'なし' : r}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid2">
              {yearSelect('発売年（から）', yearFrom, 'yearFrom')}
              {yearSelect('発売年（まで）', yearTo, 'yearTo')}
            </div>
            <p className="hint">
              {release === null
                ? '発売時期のデータを読み込めなかったため、発売年の絞り込みと収録順は使えません。'
                : '発売年で絞ると、発売時期が分からないカード（手入力・特別商品限定など）は表示されません。'}
            </p>
            <label>パック
              <select value={effSet} onChange={(e) => set('setCode', e.target.value)}>
                <option value="">すべて</option>
                {sets.map((s) => <option key={s}>{s}</option>)}
              </select>
            </label>
            {st && (st.boxes.length > 0 || st.decks.some((d) => d.built)) && (
              <label>置き場所
                <select value={effPlace} onChange={(e) => set('place', e.target.value)}>
                  <option value="">すべて</option>
                  <option value="loose">未整理</option>
                  {st.boxes.map((b) => <option key={b.id} value={`box:${b.id}`}>ストレージ: {b.name}</option>)}
                  {st.decks.filter((d) => d.built).map((d) => <option key={d.id} value={`deck:${d.id}`}>デッキ: {d.name}</option>)}
                </select>
              </label>
            )}
            <button className="btn" onClick={reset}>条件をリセット</button>
          </div>
        )}
        <div className="row sort-row">
          <span>並び替え</span>
          <select value={sortKey} onChange={(e) => set('sortKey', e.target.value as SortKey)}>
            {SORT_ORDER.map((k) => (
              <option key={k} value={k} disabled={(k === 'release' && release === null) || (k === 'price' && prices === null)}>
                {SORT_LABELS[k]}{(k === 'release' && release === null) || (k === 'price' && prices === null) ? '（データなし）' : ''}
              </option>
            ))}
          </select>
          <button className="btn small" onClick={() => set('desc', (d) => !d)}>
            {effSort === 'release' ? (desc ? '↓ 新しい順' : '↑ 古い順')
              : effSort === 'price' ? (desc ? '↓ 高い順' : '↑ 安い順') : desc ? '↓ 降順' : '↑ 昇順'}
          </button>
          <span className="view-toggle">
            <button className={view === 'grid' ? 'on' : ''} onClick={() => setView('grid')} aria-label="イラストで表示">▦</button>
            <button className={view === 'list' ? 'on' : ''} onClick={() => setView('list')} aria-label="リストで表示">☰</button>
          </span>
          {view === 'grid' && (
            <select className="cols-select" value={gridCols} onChange={(e) => setGridCols(e.target.value as GridCols)} aria-label="1行に並べる枚数">
              {GRID_COLS.map((c) => <option key={c} value={c}>{c === 'auto' ? '列:自動' : `${c}列`}</option>)}
            </select>
          )}
          <span className="view-toggle" role="group" aria-label="同じカードの表示">
            <button className={!grouped ? 'on' : ''} onClick={() => { set('grouped', false); setOpenGroup(null); }}>収録違いごと</button>
            <button className={grouped ? 'on' : ''} onClick={() => set('grouped', true)}>同名まとめ</button>
          </span>
          <span className="summary">
            {totalKinds}種{grouped && totalPrints !== totalKinds ? `（収録違い${totalPrints}種）` : ''} / {totalCount}枚
          </span>
        </div>
        {prices && assetAll && (
          <details className="asset">
            <summary>
              <span className="asset-main">
                資産総額 <b>{yen(assetAll.value)}</b>
                <small>（価格調査済み {assetAll.pricedCount}枚 / 所持 {assetAll.count}枚・{prices.date || '日付不明'} 調査）</small>
              </span>
              {assetHits && (
                <span className="asset-sub">
                  絞り込み結果の小計 <b>{yen(assetHits.value)}</b>
                  <small>（調査済み {assetHits.pricedCount}枚 / {assetHits.count}枚）</small>
                </span>
              )}
              <span className="asset-more">{prices.source || '出品価格'}ベースの目安・実際の売却額とは異なります（詳しく）</span>
            </summary>
            <p className="hint">
              {prices.source || '出典不明'}（{prices.date || '日付不明'} 調査）をもとにした目安です。
              {prices.note && <><br />{prices.note}</>}
              <br />価格はカード名ごとで、収録違い・別イラストも同じ価格として計算しています。価格が「-」のカードは未調査で、総額には入っていません。
            </p>
          </details>
        )}
        {prices === null && <p className="hint">価格データを読み込めなかったため、価格の表示と価格順は使えません。</p>}
      </section>

      {cards && cards.length === 0 && (
        <p className="empty">カードがありません</p>
      )}
      {cards && cards.length > 0 && entries.length === 0 && (
        <p className="empty">条件に合うカードがありません</p>
      )}
      {view === 'grid' ? (
        <ul className={gridCols === 'auto' ? 'card-grid' : `card-grid cols-${gridCols}`}>
          {entries.flatMap((e) => {
            const c = e.rep;
            const url = cardImageUrl(c);
            const multi = e.prints.length > 1;
            const open = multi && openGroup === e.key;
            const { unit, subtotal } = entryPrice(e, prices);
            const items = [
              <li key={e.key} className={open ? 'open' : ''}>
                <button className="grid-card" onClick={() => (grouped ? tapEntry(e) : setEditing(c))}
                  aria-expanded={multi ? open : undefined}
                  title={prices ? `${c.name}　${unit == null ? '価格未調査' : `1枚 ${yen(unit)}${e.total > 1 ? ` / 小計 ${yen(subtotal ?? 0)}` : ''}`}` : undefined}>
                  {url ? (
                    <img src={url} alt={c.name} loading="lazy" referrerPolicy="no-referrer"
                      onError={(ev) => { (ev.currentTarget as HTMLImageElement).style.display = 'none'; }} />
                  ) : null}
                  <span className="grid-fallback" style={{ background: civBg(c.civilizations) }}>
                    <b>{c.cost ?? '-'}</b><span>{c.name}</span>
                  </span>
                  {multi && <span className="grid-prints">収録{e.prints.length}種</span>}
                  {prices && (
                    <span className={unit == null ? 'grid-price none' : 'grid-price'}
                      aria-label={unit == null ? '価格未調査' : `1枚あたり${unit}円`}>{unit == null ? '¥ -' : yen(unit)}</span>
                  )}
                  <span className="grid-count">×{e.total}</span>
                </button>
              </li>,
            ];
            if (open) items.push(<li key={`${e.key}#open`} className="grid-expand">{printsPanel(e)}</li>);
            return items;
          })}
        </ul>
      ) : (
      <ul className="card-list">
        {entries.flatMap((e) => {
          const c = e.rep;
          const multi = e.prints.length > 1;
          const open = multi && openGroup === e.key;
          const places = !multi && st ? st.placesOf(c.id) : [];
          const items = [
            <li key={e.key}>
              <button className="card-main" onClick={() => (grouped ? tapEntry(e) : setEditing(c))} aria-expanded={multi ? open : undefined}>
                <span className="cost" style={{ background: civBg(c.civilizations) }}>{c.cost ?? '-'}</span>
                <span className="info">
                  <span className="name">{c.name}</span>
                  <span className="meta">
                    {[c.civilizations.join('/') || '文明未設定', c.type, c.race, c.power != null ? `${c.power}` : '', multi ? '' : c.rarity].filter(Boolean).join('・')}
                  </span>
                  {multi ? (
                    <span className="code">収録違い{e.prints.length}種: {e.prints.map((p) => [p.setCode, p.rarity].filter(Boolean).join(' ') || '番号なし').join('、')}</span>
                  ) : (c.setCode || c.number) && <span className="code">{c.setCode} {c.number}</span>}
                  {places.length > 0 && <span className="code">{places.map(placeLabel).join('　')}</span>}
                  {prices && <span className={entryPrice(e, prices).unit == null ? 'price-line none' : 'price-line'}>{priceText(e)}</span>}
                </span>
              </button>
              {multi ? (
                <button className="group-total" onClick={() => tapEntry(e)} aria-label={open ? '収録違いの内訳を閉じる' : '収録違いの内訳を開く'}>
                  <b>{e.total}</b><span>{open ? '▲' : '▼'}</span>
                </button>
              ) : (
                <span className="counter">
                  <button onClick={(e) => keepButtonPosition(e.currentTarget, () => void bump(c, -1))} aria-label="1枚減らす">−</button>
                  <b>{c.count}</b>
                  <button onClick={(e) => keepButtonPosition(e.currentTarget, () => void bump(c, 1))} aria-label="1枚増やす">＋</button>
                </span>
              )}
            </li>,
          ];
          if (open) items.push(<li key={`${e.key}#open`} className="list-expand">{printsPanel(e)}</li>);
          return items;
        })}
      </ul>
      )}
    </>
  );
}
