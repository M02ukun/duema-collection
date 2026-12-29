import { Fragment, useMemo, useState } from 'react';
import { normName, type CardDb, type MasterCard } from '../carddb';
import { resolveCard, type DeckLine, type Storage } from '../storage';
import { CIVILIZATIONS, CIV_COLORS, DECK_ZONES, zoneForType, zoneLabel, zoneOf, type Civilization, type Deck, type DeckZone } from '../types';
import { CardThumb } from './AddPanel';
import { CardGroups } from './CardGroups';
import { CostBadge } from './CostBadge';
import { keepButtonPosition } from '../scrollAnchor';

/**
 * デッキを作る画面。上にいまのデッキ（常に見える）、下でカードを探してタップで追加する。
 */
export function DeckEditor({ deck, lines, cardDb, st, onChange, pending = 0 }: {
  deck: Deck;
  lines: DeckLine[];
  cardDb: CardDb;
  st: Storage;
  onChange: (m: MasterCard, d: number, zone: DeckZone) => void;
  /** 「デッキ登録」を押すと所持へ追加される枚数（収録違い単位の不足） */
  pending?: number;
}) {
  const [q, setQ] = useState('');
  const [civs, setCivs] = useState<Civilization[]>([]);
  const [cost, setCost] = useState('');
  const [onlyOwned, setOnlyOwned] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  /** いま登録している枠（メイン／超次元／GR／特殊）。検索結果の追加先になる */
  const [zone, setZone] = useState<DeckZone>('main');
  /** 枠に合うタイプだけに絞る（超次元・GR・特殊では既定オン） */
  const [zoneOnly, setZoneOnly] = useState(true);

  const deckCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of st.deckItems) if (i.deckId === deck.id && zoneOf(i) === zone) m.set(i.cardId, i.count);
    return m;
  }, [st, deck.id, zone]);
  const zoneTotals = useMemo(() => {
    const m = new Map<DeckZone, number>();
    for (const i of st.deckItems) if (i.deckId === deck.id) m.set(zoneOf(i), (m.get(zoneOf(i)) ?? 0) + i.count);
    return m;
  }, [st, deck.id]);
  const countByName = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of st.deckItems) if (i.deckId === deck.id && zoneOf(i) === zone) m.set(normName(i.name), (m.get(normName(i.name)) ?? 0) + i.count);
    return m;
  }, [st, deck.id, zone]);
  const total = zoneTotals.get(zone) ?? 0;
  const limit = DECK_ZONES.find((z) => z.id === zone)?.limit ?? 40;
  const short = lines.reduce((s, l) => s + l.short, 0);

  // デッキの中身（コスト順）。イラストごとに1枚ずつ並べる
  const deckCards = useMemo(() => lines.flatMap((l) => l.items.filter((it) => zoneOf(it) === zone).map((it) => ({ line: l, item: it, card: resolveCard(it.cardId, cardDb, st, it.name) })))
    .sort((a, b) => (a.card.cost ?? 99) - (b.card.cost ?? 99) || a.card.name.localeCompare(b.card.name, 'ja')), [lines, cardDb, st, zone]);

  // 探す。名前が空でも、文明やコストを選べば一覧が出る。同じ名前は1枚にまとめる
  const results = useMemo(() => {
    const kw = q.trim();
    if (!kw && !civs.length && cost === '') return [];
    const base = kw ? cardDb.search(kw, 600) : cardDb.list.cards;
    const seen = new Set<string>();
    const out: MasterCard[] = [];
    for (const c of base) {
      // 同じ名前は表記ゆれ（半角/全角など）も含めて1枚にまとめる
      const k = normName(c.name);
      if (seen.has(k)) continue;
      if (civs.length && !civs.every((x) => c.civ.includes(x))) continue;
      if (cost !== '' && (cost === '10' ? (c.cost ?? -1) < 10 : c.cost !== Number(cost))) continue;
      if (onlyOwned && !(st.ownedByName.get(k) ?? 0)) continue;
      if (zoneOnly && zoneForType(c.type) !== zone) continue;
      seen.add(k);
      // 持っているイラストがあればそれを代表にする
      const own = cardDb.sameName(c.name).filter((x) => (st.owned.get(x.id) ?? 0) > 0).sort((a, b) => (st.owned.get(b.id) ?? 0) - (st.owned.get(a.id) ?? 0))[0];
      out.push(own ?? c);
      if (out.length >= 90) break;
    }
    return out;
  }, [q, civs, cost, onlyOwned, cardDb, st, zone, zoneOnly]);

  return (
    <>
      <section className="panel deck-pane">
        <div className="seg wide" role="tablist" aria-label="登録する枠">
          {DECK_ZONES.map((z) => (
            <button key={z.id} role="tab" aria-selected={zone === z.id} className={zone === z.id ? 'on' : ''}
              onClick={() => setZone(z.id)}>
              {z.label} {zoneTotals.get(z.id) ?? 0}/{z.limit}
            </button>
          ))}
        </div>
        <div className="deck-pane-head">
          <b className={total > limit ? 'short' : ''}>{zoneLabel(zone)} {total} / {limit}枚{total > limit ? '（上限超過）' : ''}</b>
          {short > 0 ? <span className="short">不足{short}</span> : pending > 0 ? <span className="short" title="内訳は上の「所持に追加される枚数の内訳」に出ています">所持未登録{pending}（内訳は上）</span> : total > 0 ? <span className="ok">OK</span> : null}
          <span className="hint">タップで減らす</span>
        </div>
        {deckCards.length ? (
          <div className="deck-grid">
            {deckCards.map(({ line, item, card }) => {
              const lacking = line.short > 0;
              return (
                <button key={item.id} className={`deck-cell ${lacking ? 'lacking' : ''}`} onClick={(e) => keepButtonPosition(e.currentTarget, () => onChange(card, -1, zone))}
                  title={`${card.name}（${card.set} ${card.no}）を1枚減らす`}>
                  <CardThumb card={card} fallback={<CostBadge cost={card.cost} civs={card.civ as Civilization[]} />} />
                  <span className="grid-count">×{item.count}</span>
                </button>
              );
            })}
          </div>
        ) : <p className="hint">空です</p>}
      </section>

      <section className="panel">
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="カード名" />
        <div className="civ-toggle">
          {CIVILIZATIONS.map((c) => (
            <button key={c} className={civs.includes(c) ? 'on' : ''} style={{ '--civ': CIV_COLORS[c] } as React.CSSProperties}
              onClick={() => setCivs((p) => (p.includes(c) ? p.filter((x) => x !== c) : [...p, c]))}>{c}</button>
          ))}
        </div>
        <div className="cost-pick">
          {['', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10'].map((c) => (
            <button key={c} className={cost === c ? 'on' : ''} onClick={() => setCost(c)}>{c === '' ? '全' : c === '10' ? '10+' : c}</button>
          ))}
        </div>
        <label className="check"><input type="checkbox" checked={onlyOwned} onChange={(e) => setOnlyOwned(e.target.checked)} /> 持っているカードだけ</label>
        <label className="check"><input type="checkbox" checked={zoneOnly} onChange={(e) => setZoneOnly(e.target.checked)} /> {zoneLabel(zone)}に入るタイプだけ</label>
        <p className="hint">タップしたカードは「{zoneLabel(zone)}」枠に入ります。超次元・GR・特殊（零龍・ドルマゲドン等）は上の枠を切り替えて登録してください。</p>
                <div className="pick-grid">
          {results.map((m) => {
            const inDeck = countByName.get(normName(m.name)) ?? 0;
            const own = st.ownedByName.get(normName(m.name)) ?? 0;
            const variants = cardDb.sameName(m.name).length;
            return (
              <Fragment key={m.id}>
              <div className={`pick-cell ${inDeck ? 'in-deck' : ''}`}>
                <button className="pick-card" onClick={(e) => keepButtonPosition(e.currentTarget, () => onChange(m, 1, zone))} title={`${m.name}をデッキに1枚追加`}>
                  <CardThumb card={m} fallback={<CostBadge cost={m.cost} civs={m.civ as Civilization[]} />} />
                  {inDeck > 0 && <span className="grid-count">×{inDeck}</span>}
                </button>
                <span className="pick-name">{m.name}</span>
                <span className="pick-meta">
                  所持{own}
                  {variants > 1 && <button className="link" onClick={() => setExpanded(expanded === m.name ? null : m.name)}>イラスト{variants}</button>}
                </span>
              </div>
              {expanded === m.name && (
                <div className="pick-variants">
                  <CardGroups groups={cardDb.groupByName([m])} cardDb={cardDb} owned={st.owned} counts={deckCounts} countLabel="デッキに" onChange={(mm, d) => onChange(mm, d, zone)} />
                </div>
              )}
              </Fragment>
            );
          })}
        </div>
        {(q || civs.length > 0 || cost !== '') && !results.length && <p className="hint">該当なし</p>}
      </section>
    </>
  );
}
