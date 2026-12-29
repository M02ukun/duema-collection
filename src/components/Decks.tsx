import { useMemo, useState } from 'react';
import { db } from '../db';
import { type CardDb, type MasterCard } from '../carddb';
import { importMessage } from '../../shared/deckFill.mjs';
import {
  changeDeckItem, confirmDeck, deckLines, deckPendingFillDetail, deleteDeck, importDeckText, placeLabel, resolveCard,
  type DeckLine, type PendingFillLine, type Storage,
} from '../storage';
import { DECK_ZONES, newId, zoneLabel, zoneOf, type Civilization, type Deck, type DeckZone } from '../types';
import { CardThumb } from './AddPanel';
import { CostBadge } from './CostBadge';
import { DeckEditor } from './DeckEditor';
import { keepButtonPosition } from '../scrollAnchor';
import { IconBack, IconChevron, IconDeck } from './Icons';

export function Decks({ cardDb, st, openId, setOpenId, notify, onOpenBox }: {
  cardDb: CardDb | null;
  st: Storage;
  openId: string | null;
  setOpenId: (id: string | null) => void;
  notify: (m: string) => void;
  onOpenBox: (id: string) => void;
}) {
  const [name, setName] = useState('');
  const open = st.decks.find((d) => d.id === openId);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    const id = newId();
    const now = Date.now();
    await db.decks.put({ id, name: name.trim() || `デッキ${st.decks.length + 1}`, built: false, memo: '', createdAt: now, updatedAt: now });
    setName('');
    setOpenId(id);
  }

  if (open) return <DeckDetail key={open.id} deck={open} cardDb={cardDb} st={st} onBack={() => setOpenId(null)} notify={notify} onOpenBox={onOpenBox} />;

  return (
    <>
      <form className="panel row" onSubmit={create}>
        <input className="grow" value={name} onChange={(e) => setName(e.target.value)} placeholder="新しいデッキの名前" />
        <button className="btn primary" type="submit">追加</button>
      </form>
      {!st.decks.length && <div className="empty-state"><IconDeck />デッキを作ると、足りないカードと置き場所が分かります</div>}
      {st.decks.length > 0 && (
        <ul className="place-list">
          {st.decks.map((d) => {
            const lines = deckLines(d, st);
            const total = st.deckItems.filter((i) => i.deckId === d.id && zoneOf(i) === 'main').reduce((s, i) => s + i.count, 0);
            const extra = DECK_ZONES.filter((z) => z.id !== 'main').map((z) => ({ z, n: st.deckItems.filter((i) => i.deckId === d.id && zoneOf(i) === z.id).reduce((s, i) => s + i.count, 0) })).filter((x) => x.n > 0);
            const short = lines.reduce((s, l) => s + l.short, 0);
            return (
              <li key={d.id}>
                <button onClick={() => setOpenId(d.id)}>
                  <span className="place-icon"><IconDeck /></span>
                  <span className="place-text">
                    <span className="name">{d.name} <span className={`badge ${d.built ? 'on' : ''}`}>{d.built ? '組んである' : '組みたい'}</span></span>
                    <span className="hint">{total}/40{extra.map((x) => ` · ${x.z.label}${x.n}/${x.z.limit}`).join('')}{short ? <b className="short"> · 不足{short}</b> : total ? ' · そろっている' : ''}</span>
                  </span>
                  <span className="chev"><IconChevron /></span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function DeckDetail({ deck, cardDb, st, onBack, notify, onOpenBox }: {
  deck: Deck;
  cardDb: CardDb | null;
  st: Storage;
  onBack: () => void;
  notify: (m: string) => void;
  onOpenBox: (id: string) => void;
}) {
  const [mode, setMode] = useState<'edit' | 'check'>('edit');
  const [importing, setImporting] = useState(false);
  const [text, setText] = useState('');
  const [unmatched, setUnmatched] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [onlyShort, setOnlyShort] = useState(false);
  /** 全て新規登録扱い: 確定時に既存所持分を差し引かず、デッキの全枚数を所持へ追加する */
  const [allNew, setAllNew] = useState(() => {
    try { return localStorage.getItem('deckAllNew') === '1'; } catch { return false; }
  });
  const lines = useMemo(() => deckLines(deck, st).sort((a, b) => {
    const ca = resolveCard(a.items[0].cardId, cardDb, st, a.name).cost ?? 99;
    const cb = resolveCard(b.items[0].cardId, cardDb, st, b.name).cost ?? 99;
    return ca - cb || a.name.localeCompare(b.name, 'ja');
  }), [deck, st, cardDb]);
  const total = lines.reduce((s, l) => s + l.need, 0);
  const short = lines.reduce((s, l) => s + l.short, 0);

  /**
   * デッキのカードを増減する。押した瞬間には所持へ入れない
   * （押し間違えても、「デッキ登録」を押す前なら減らして直せる）。
   */
  async function change(m: { id: string; name: string }, d: number, zone: DeckZone = 'main') {
    await changeDeckItem(deck.id, m, d, zone);
  }

  async function doImport() {
    setBusy(true);
    try {
      const r = await importDeckText(deck.id, text, cardDb, st);
      setUnmatched(r.unmatched);
      notify(importMessage({ added: r.added, missCount: r.unmatched.length }));
      if (!r.unmatched.length) { setText(''); setImporting(false); }
      else setText(r.unmatched.join('\n'));
    } finally {
      setBusy(false);
    }
  }

  // 確定したら所持へ追加される枚数（収録違い単位の不足。名前単位の不足 short とは別に数える）。
  // 「組みたい」デッキはまだ実物パーツが無いので、所持へは追加しない。
  // 全て新規登録扱いは、組んであるデッキを初めて所持登録するときだけ効く。
  // 所持登録済みのデッキでは二重登録を避けるため不足分のみにする。
  const useAllNew = allNew && deck.built && !deck.ownedRegistered;
  // 「所持未登録○枚」の内訳（収録違いごと）。追加0の項目も含むので、
  // 全て新規登録扱いのオン／オフで何が増減するかもここから出せる
  const fillDetail = useMemo(() => deckPendingFillDetail(deck.id, st, useAllNew), [deck.id, st, useAllNew]);
  const pendingLines = fillDetail.filter((p) => p.add > 0);
  const pending = pendingLines.reduce((s, p) => s + p.add, 0);
  const canAllNew = deck.built && !deck.ownedRegistered;
  const allNewDiff = fillDetail.filter((p) => p.addAllNew !== p.addNormal);
  const fillLabel = (p: PendingFillLine) => {
    const c = resolveCard(p.cardId, cardDb, st, p.name);
    return `${p.name}${c.set ? `（${c.set}${c.no ? ` ${c.no}` : ''}）` : ''}`;
  };

  /** デッキ登録の確定。不足分を選んだ絵柄で所持に追加し、所持登録済みにする */
  async function registerDeck() {
    const list = pendingLines.map((p) => `・${fillLabel(p)} +${p.add}枚`).join('\n');
    const msg = pending > 0
      ? (useAllNew
        ? `デッキ登録します。全て新規登録扱いで、デッキの${pending}枚すべてを、選んだ絵柄で所持カードに追加します（登録済みの分も差し引きません）。`
        : `デッキ登録します。不足している${pending}枚を、選んだ絵柄で所持カードに追加します。実物を持っているときだけ使ってください。`)
        + `\n\n追加されるカード（絵柄ごと）:\n${list}`
      : 'デッキ登録します（所持への追加はありません）。';
    if (!confirm(msg)) return;
    setBusy(true);
    try {
      const n = await confirmDeck(deck.id, cardDb, useAllNew);
      notify(n ? `デッキを登録し、所持に${n}枚追加しました` : 'デッキを登録しました');
    } finally {
      setBusy(false);
    }
  }

  function copy(s: string, what: string) {
    navigator.clipboard?.writeText(s).then(() => notify(`${what}をコピーしました`), () => notify('コピーできませんでした'));
  }
  const listText = DECK_ZONES.map((z) => {
    const items = st.deckItems.filter((i) => i.deckId === deck.id && zoneOf(i) === z.id);
    if (!items.length) return '';
    const body = items.map((i) => `${i.count} ${i.name}`).join('\n');
    return z.id === 'main' ? body : `【${z.label}】\n${body}`;
  }).filter(Boolean).join('\n');
  const shortText = lines.filter((l) => l.short).map((l) => `${l.short} ${l.name}`).join('\n');

  return (
    <>
      <button className="back-link" onClick={onBack}><IconBack />デッキ</button>
      <section className="panel">
        <input className="title-input" defaultValue={deck.name} aria-label="デッキの名前"
          onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== deck.name) db.decks.update(deck.id, { name: v }); }} />
        <div className="seg">
          <button className={!deck.built ? 'on' : ''} onClick={() => db.decks.update(deck.id, { built: false })}>組みたい</button>
          <button className={deck.built ? 'on' : ''} onClick={() => db.decks.update(deck.id, { built: true })}>組んである</button>
        </div>
        <div className="action-row">
          <button className={`btn ${importing ? 'primary' : ''}`} onClick={() => setImporting((s) => !s)}>貼り付け</button>
          {total > 0 && <button className="btn" onClick={() => copy(listText, 'デッキリスト')}>コピー</button>}
          {short > 0 && <button className="btn" onClick={() => copy(shortText, '不足リスト')}>不足をコピー</button>}
          <button className="btn primary" onClick={registerDeck} disabled={busy || !deck.built || (deck.ownedRegistered && pending === 0)}>
            {deck.ownedRegistered && pending === 0 ? 'デッキ登録済み' : pending > 0 ? `デッキ登録（所持に${pending}枚追加）` : 'デッキ登録'}
          </button>
        </div>
        {!deck.built && <p className="hint">「組みたい」デッキはまだ実物が無いので、所持には入りません。実物を組んで「組んである」にしたら、「デッキ登録」で中身を所持に追加できます。</p>}
        {pending > 0 && <p className="hint">カードを選んだ時点では所持に入りません。最後に「デッキ登録」を押すと、{useAllNew ? `デッキの${pending}枚すべて` : `不足分${pending}枚`}が選んだ絵柄で所持に入ります。</p>}
        <label className="check">
          <input type="checkbox" checked={allNew} disabled={!deck.built || deck.ownedRegistered} onChange={(e) => {
            setAllNew(e.target.checked);
            try { localStorage.setItem('deckAllNew', e.target.checked ? '1' : '0'); } catch { /* 保存できなくても動作には影響しない */ }
          }} />
          全て新規登録扱い（登録済みの分を差し引かず、デッキの全枚数を所持に追加）
        </label>
        {deck.built && (pending > 0 || allNewDiff.length > 0) && (
          <details className="pending-detail" open>
            <summary>所持に追加される{pending}枚の内訳（{pendingLines.length}種・絵柄ごと）</summary>
            {pendingLines.length ? (
              <ul className="pending-list">
                {pendingLines.map((p) => {
                  const c = resolveCard(p.cardId, cardDb, st, p.name);
                  return (
                    <li key={p.cardId}>
                      <span className="pending-thumb">
                        <CardThumb card={c} fallback={<CostBadge cost={c.cost} civs={c.civ as Civilization[]} />} />
                      </span>
                      <span className="pending-info">
                        <span className="name">{fillLabel(p)}</span>
                        <span className="meta">
                          {p.zones.map(zoneLabel).join('・')}に{p.need}枚 · この絵柄の所持{p.owned}枚
                          {p.usedElsewhere > 0 && ` · 他の組んであるデッキで${p.usedElsewhere}枚使用`}
                          {` · この絵柄の不足${p.short}枚`}
                        </span>
                      </span>
                      <b className="pending-add">+{p.add}枚</b>
                    </li>
                  );
                })}
              </ul>
            ) : <p className="hint">追加されるカードはありません</p>}
            {canAllNew && allNewDiff.length > 0 && (
              <>
                <p className="hint">
                  {useAllNew
                    ? '「全て新規登録扱い」のチェックを外すと、次の分は追加されなくなります（この絵柄を既に所持登録済みのため、差し引かれる分です）。'
                    : '「全て新規登録扱い」のチェックを入れると、次の分も追加されます（この絵柄を既に所持登録済みのため、いまは差し引かれている分です）。'}
                </p>
                <ul className="pending-list diff">
                  {allNewDiff.map((p) => (
                    <li key={p.cardId}>
                      <span className="pending-info">
                        <span className="name">{fillLabel(p)}</span>
                        <span className="meta">{p.zones.map(zoneLabel).join('・')}に{p.need}枚 · この絵柄の所持{p.owned}枚</span>
                      </span>
                      <b className="pending-add">{p.addAllNew - p.addNormal > 0 ? `+${p.addAllNew - p.addNormal}` : p.addAllNew - p.addNormal}枚</b>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </details>
        )}
        {deck.built && deck.ownedRegistered && (
          <p className="hint">
            このデッキは所持登録済みです。再度「デッキ登録」しても不足分だけが追加されます。
            <button className="btn" disabled={busy} onClick={async () => {
              if (!confirm('所持登録をやり直せるようにしますか？ 所持枚数は減りません。次に全て新規登録扱いで登録すると、デッキの全枚数がもう一度所持に追加されます。')) return;
              await db.decks.update(deck.id, { ownedRegistered: false, updatedAt: Date.now() });
              notify('所持登録をやり直せるようにしました');
            }}>所持登録をやり直す</button>
          </p>
        )}
        {importing && (
          <div className="stack">
            <textarea rows={8} value={text} onChange={(e) => setText(e.target.value)}
              placeholder={'4 ボルシャック・ドラゴン\n2 ボルメテウス・ホワイト・ドラゴン'} />
            {unmatched.length > 0 && (
              <div className="error">
                <p className="error">次の{unmatched.length}行は見つかりませんでした（名前を直して、もう一度追加できます）</p>
                <ul>{unmatched.map((u, i) => <li key={i}>{u}</li>)}</ul>
              </div>
            )}
            <button className="btn primary" onClick={doImport} disabled={!text.trim() || busy}>追加</button>
          </div>
        )}
      </section>
      <div className="seg wide">
        <button className={mode === 'edit' ? 'on' : ''} onClick={() => setMode('edit')}>カードを選ぶ</button>
        <button className={mode === 'check' ? 'on' : ''} onClick={() => setMode('check')}>不足・置き場所{short ? ` ${short}` : ''}</button>
      </div>
      {mode === 'edit' && (cardDb ? <DeckEditor deck={deck} lines={lines} cardDb={cardDb} st={st} onChange={change} pending={pending} /> : <p className="progress-line"><span className="spinner" />読み込み中…</p>)}
      {mode === 'check' && <section className="panel">
        {short > 0 && <label className="check"><input type="checkbox" checked={onlyShort} onChange={(e) => setOnlyShort(e.target.checked)} /> 不足のみ</label>}
        {!lines.length && <p className="hint">カードがありません</p>}
        <ul className="deck-lines">
          {lines.filter((l) => !onlyShort || l.short).map((l) => (
            <DeckRow key={l.name} line={l} cardDb={cardDb} st={st} onChange={change} onOpenBox={onOpenBox} built={deck.built}
              fillByCard={new Map(fillDetail.map((p) => [p.cardId, p]))} />
          ))}
        </ul>
      </section>}
      <section className="panel">
        <button className="btn danger" onClick={async () => {
          if (!confirm(`「${deck.name}」を削除しますか？ カードの所持枚数は変わりません。`)) return;
          await deleteDeck(deck.id);
          notify(`${deck.name} を削除しました`);
          onBack();
        }}>デッキを削除</button>
      </section>
    </>
  );
}

function DeckRow({ line: l, cardDb, st, onChange, onOpenBox, built, fillByCard }: {
  line: DeckLine;
  cardDb: CardDb | null;
  st: Storage;
  onChange: (m: MasterCard, d: number, zone: DeckZone) => void;
  onOpenBox: (id: string) => void;
  built: boolean;
  /** 収録違いごとの不足・追加予定（「所持未登録○枚」の内訳と整合させる） */
  fillByCard: Map<string, PendingFillLine>;
}) {
  const cards = l.items.map((i) => ({ item: i, card: resolveCard(i.cardId, cardDb, st, i.name) }));
  return (
    <li className={l.short ? 'is-short' : ''}>
      <div className="deck-thumbs">
        {cards.map(({ item, card }) => (
          <div key={item.id} className="deck-thumb">
            <CardThumb card={card} fallback={<CostBadge cost={card.cost} civs={card.civ as Civilization[]} />} />
            <span className="counter">
              <button onClick={(e) => keepButtonPosition(e.currentTarget, () => onChange(card, -1, zoneOf(item)))} aria-label={`${card.name}を1枚減らす`}>−</button>
              <b>{item.count}</b>
              <button onClick={(e) => keepButtonPosition(e.currentTarget, () => onChange(card, 1, zoneOf(item)))} aria-label={`${card.name}を1枚増やす`}>＋</button>
            </span>
            {zoneOf(item) !== 'main' && <span className="badge on">{zoneLabel(zoneOf(item))}</span>}
          </div>
        ))}
      </div>
      <div className="deck-info">
        <span className="name">{l.name}</span>
        <span className="meta">
          必要{l.need} · 所持{l.owned}
          {l.usedElsewhere.map((u) => ` · ${u.name}で${u.count}`).join('')}
        </span>
        {l.short > 0 ? <b className="short">不足{l.short}</b> : <span className="ok">OK</span>}
        {cards.map(({ item, card }) => {
          const p = fillByCard.get(item.cardId);
          if (!p || (p.short === 0 && p.add === 0)) return null;
          return (
            <span key={item.id} className="meta">
              {card.set ? `${card.set}${card.no ? ` ${card.no}` : ''}の絵柄` : 'この絵柄'}: {p.zones.map(zoneLabel).join('・')}に{p.need}枚 · 所持{p.owned}枚 · 不足{p.short}枚
              {built && p.add > 0 && ` · デッキ登録で+${p.add}枚`}
            </span>
          );
        })}
        {!built && l.boxes.length > 0 && (
          <span className="places">
            {l.boxes.map((p) => <button key={p.id} className="chip" onClick={() => onOpenBox(p.id)}>{placeLabel(p)}</button>)}
          </span>
        )}
      </div>
    </li>
  );
}
