import { useMemo, useRef, useState } from 'react';
import { useBackLayer } from '../history';
import { useLiveQuery } from 'dexie-react-hooks';
import { changeOwnedCount, db } from '../db';
import { addMaster, changeBoxItem } from '../storage';
import type { Box } from '../types';
import { cardImageUrl, normNo, normSet, type CardDb, type MasterCard } from '../carddb';
import type { OcrResult } from '../ocr';
import { ScanPanel } from './ScanPanel';
import { CardScanner } from './CardScanner';
import { cropCard, NameIndex, warmUpNameOcr, type CardRect, type NameRecResult } from '../namerec';
import { loadFeatures } from '../imagerec';
import { warmUpEmbed } from '../embed';
import { warmUpCostCiv, type CostCiv } from '../costciv';
import { identifyCard } from '../identify';
import { detectCard, warpCard } from '../cardDetect';
import { useEffect } from 'react';
import { CardForm, type FormValues } from './CardForm';
import { CardGroups } from './CardGroups';
import { MultiPanel } from './MultiPanel';
import { IconCamera, IconCheck, IconImage, IconSearch } from './Icons';

interface Props {
  cardDb: CardDb | null;
  lockedSet: string;
  setLockedSet: (s: string) => void;
  notify: (m: string) => void;
  /** 登録したカードを入れる箱 */
  targetBox?: Box | null;
  onClearTarget?: () => void;
}

export { addMaster } from '../storage';

export function AddPanel({ cardDb, lockedSet, setLockedSet, notify, targetBox, onClearTarget }: Props) {
  const owned = useLiveQuery(async () => new Map((await db.cards.toArray()).map((c) => [c.id, c.count])), []);
  const ownedSets = useLiveQuery(() => db.cards.orderBy('setCode').uniqueKeys(), []) as string[] | undefined;
  const [scan, setScan] = useState<OcrResult | null>(null);
  const [query, setQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const sameNameStripRef = useRef<HTMLDivElement>(null);
  /** 直前バーの列を最後に追従させたカード名と、キーボード移動による追従かどうか */
  const stripShownNameRef = useRef<string | null>(null);
  const stripKbdMoveRef = useRef(false);
  /** 直前に登録したカード（検索を消した後も「もう1枚」や別イラストを足せるように） */
  const [lastAdded, setLastAdded] = useState<MasterCard | null>(null);
  /** 登録後も検索語を残すか（同じカードの別イラストを続けて入れる人向け。既定は消す） */
  const [keepQuery, setKeepQuery] = useState(() => {
    try { return localStorage.getItem('keepQuery') === '1'; } catch { return false; }
  });
  /** キーボード操作で選んでいる候補（グループ番号と、その中の刷の番号） */
  const [sel, setSel] = useState({ g: 0, c: 0 });
  /** ↑↓で候補選択に入った状態（この間だけ←→を刷の選択に使う。通常は文字カーソル移動） */
  const [kbdActive, setKbdActive] = useState(false);
  /** 直前バーの同名刷列でキーボード選択している刷のid（nullなら直前に登録した刷） */
  const [stripSelId, setStripSelId] = useState<string | null>(null);
  /**
   * 直前バーのキーボード操作が有効な状態。登録直後（検索語が空）に有効になり、
   * ←→で別イラストを選んでEnterで追加できる。検索語を打ち始めるかEscで無効になる。
   * 検索語がある間は候補選択（↑↓←→Enter）が優先される。
   */
  const [stripActive, setStripActive] = useState(false);
  const [manual, setManual] = useState<{ key: number; values: Partial<FormValues> } | null>(null);

  /**
   * 直前バーの同名収録違い列の横スクロール追従。
   * クリックで登録するたびに列が動くと、次に押そうとした位置に別のカードが来て
   * 誤登録の原因になるため、追従するのはキーボードで選択を動かしたときと、
   * 別のカードの列に切り替わった初回（登録した収録違いが見えるように）だけ。
   * ページ全体は動かさない（列のscrollLeftだけを最小限調整する）。
   */
  useEffect(() => {
    if (query) { stripShownNameRef.current = null; stripKbdMoveRef.current = false; return; }
    const strip = sameNameStripRef.current;
    if (!strip || !lastAdded) return;
    const kbdMove = stripKbdMoveRef.current;
    stripKbdMoveRef.current = false;
    const nameChanged = stripShownNameRef.current !== lastAdded.name;
    stripShownNameRef.current = lastAdded.name;
    if (!kbdMove && !nameChanged) return;
    const cur = strip.querySelector<HTMLElement>('.same-name-item.kbd-selected')
      ?? strip.querySelector<HTMLElement>('.same-name-item.current');
    if (!cur) return;
    const pad = 8;
    const left = cur.offsetLeft;
    const right = left + cur.offsetWidth;
    if (left < strip.scrollLeft + pad) strip.scrollLeft = Math.max(0, left - pad);
    else if (right > strip.scrollLeft + strip.clientWidth - pad) strip.scrollLeft = right - strip.clientWidth + pad;
  }, [lastAdded, query, stripSelId, stripActive]);

  const nameIndex = useMemo(() => (cardDb ? new NameIndex(cardDb) : null), [cardDb]);
  const [whole, setWhole] = useState<'idle' | 'camera'>('idle');
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState('');
  const [nameRes, setNameRes] = useState<(NameRecResult & { exact: MasterCard[]; ranked: { card: MasterCard; score: number }[] }) | null>(null);
  const [wholeError, setWholeError] = useState('');
  useBackLayer(whole === 'camera', () => setWhole('idle'));
  const [warped, setWarped] = useState('');
  const [costCiv, setCostCiv] = useState<CostCiv | null>(null);
  useEffect(() => { if (cardDb) { warmUpNameOcr(); loadFeatures(); warmUpEmbed(); warmUpCostCiv(); } }, [cardDb]);

  /** カード全体の画像から判別する。右下の番号が読めればそれで確定、だめならカード名で候補を出す */
  async function identify(src: HTMLCanvasElement | HTMLImageElement, rect: CardRect, isPhoto = false) {
    if (!cardDb || !nameIndex) return;
    setBusy(true);
    setWholeError('');
    setNameRes(null);
    try {
      setStage('カードを切り出しています…');
      // カードの四隅が見つかれば、まっすぐに直して切り出す。見つからなければ枠（写真なら全体）で切り出す
      const det = detectCard(src, isPhoto ? undefined : rect);
      const found = !!det && det.confidence >= 0.5;
      const card = found ? warpCard(src, det!.corners, 1300) : cropCard(src, rect, 1300);
      setWarped(card.toDataURL('image/jpeg', 0.7));
      // 写真から選んで輪郭が見つからなかったときは、中央からいくつかの大きさで切り出して試す
      const res = await identifyCard(card, {
        cardDb, nameIndex, knownSets, lockedSet, onStage: setStage,
        crops: isPhoto && !found ? photoCrops(src) : undefined,
      });
      setCostCiv(res.costCiv);
      const { exact, ranked } = res;
      setNameRes(res);
      setWhole('idle');
      if (!exact.length && !ranked.length) setWholeError('見つかりませんでした。明るい場所で撮り直してみてください');
    } catch (e) {
      setWholeError('読み取りに失敗しました');
      console.error(e);
    } finally {
      setBusy(false);
      setStage('');
    }
  }

  function onWholePhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    const img = new Image();
    img.onload = () => { identify(img, { x: 0, y: 0, w: 1, h: 1 }, true); URL.revokeObjectURL(img.src); };
    img.src = URL.createObjectURL(f);
  }

  const knownSets = useMemo(
    () => [...new Set([...(cardDb?.sets ?? []), ...(ownedSets ?? []).filter(Boolean).map(normSet)])],
    [cardDb, ownedSets],
  );

  const isValid = cardDb
    ? (p: { setCode: string; number: string }) => !!p.number && cardDb.findByCode(lockedSet || p.setCode, p.number).length > 0
    : undefined;

  // 読み取った番号に一致するカード。見つからなければ、同じパックの同じ番号あたりを候補に出す
  const scanHits = useMemo(() => {
    if (!scan || !cardDb) return { exact: [] as MasterCard[], near: [] as MasterCard[] };
    const set = lockedSet || scan.setCode;
    const exact = scan.number ? cardDb.findByCode(set, scan.number) : [];
    if (exact.length) return { exact, near: [] };
    const n = normNo(scan.number).split('/')[0];
    const inSet = set ? cardDb.cardsOfSet(set) : [];
    const near = inSet.length
      ? inSet.filter((c) => !n || normNo(c.no).split('/')[0] === n || normNo(c.no).split('/')[1] === normNo(scan.number).split('/')[1]).slice(0, 30)
      : scan.number
        ? cardDb.list.cards.filter((c) => normNo(c.no) === normNo(scan.number)).slice(0, 30)
        : [];
    return { exact, near };
  }, [scan, cardDb, lockedSet]);

  const results = useMemo(() => (cardDb && query ? cardDb.search(query) : []), [cardDb, query]);

  /**
   * イラストごとの −/＋。0枚になったら所持記録は消える（changeOwnedCount）。
   * 直前バーは lastAdded（公式リストのカード）で表示するので、記録が消えても「所持0枚」と出るだけで壊れない。
   * 登録で所持数が更新されると再描画・画像の遅延読み込み・同期バナーの出入りで
   * ブラウザのスクロール位置調整（scroll anchoring）が働き、画面が上へ飛ぶことが
   * あるため、操作前の位置を覚えて、意図しない移動があれば戻す。
   */
  async function change(m: MasterCard, delta: number, keepScroll = true) {
    const y = window.scrollY;
    const n = owned?.get(m.id) ?? 0;
    if (delta > 0) {
      await addMaster(m, delta);
      if (targetBox) await changeBoxItem(targetBox.id, m, delta, false);
      notify(`${m.name} を追加（${n + delta}枚）${targetBox ? ` → ${targetBox.name}` : ''}`);
    } else if (n > 0) {
      const next = await changeOwnedCount(m.id, delta);
      if (targetBox) await changeBoxItem(targetBox.id, m, delta, false);
      notify(`${m.name} を減らしました（${next}枚）`);
    }
    if (keepScroll) {
      requestAnimationFrame(() => {
        if (Math.abs(window.scrollY - y) > 4) window.scrollTo(0, y);
      });
    }
  }

  /** 検索ボックスへフォーカスを戻し、検索欄がヘッダーの下に見える位置へ寄せる */
  function focusSearch() {
    const box = searchBoxRef.current;
    if (box) {
      const top = box.getBoundingClientRect().top + window.scrollY - 64;
      window.scrollTo(0, Math.max(0, top));
    }
    searchInputRef.current?.focus({ preventScroll: true });
  }

  /**
   * 検索結果からの登録。登録したら検索語を消して検索ボックスに戻り、
   * そのまま次のカード名を打てるようにする。同じカードを続けて足したい
   * ときは、検索欄の下に出る「もう1枚」ボタンで足せる。
   */
  async function changeFromSearch(m: MasterCard, delta: number) {
    await change(m, delta, delta < 0 || keepQuery);
    if (delta > 0) {
      setLastAdded(m);
      setStripSelId(m.id);
      // 検索語が空になる（最初から空、または登録で消える）ときだけ直前バーの
      // キーボード操作を有効にする。検索語を残す設定で候補が残っている間は
      // 候補選択を優先し、直前バー操作は無効のままにする。
      setStripActive(!query || !keepQuery);
      if (!keepQuery) {
        setQuery('');
        setSel({ g: 0, c: 0 });
        setKbdActive(false);
        requestAnimationFrame(focusSearch);
      }
    }
  }

  const photoGroups = useMemo(() => {
    if (!cardDb || !nameRes) return [];
    return cardDb.groupByName([...nameRes.exact, ...nameRes.ranked.map((r) => r.card)], nameRes.exact.length ? 3 : 6);
  }, [cardDb, nameRes]);
  const scanGroups = useMemo(
    () => (cardDb ? cardDb.groupByName(scanHits.exact.length ? scanHits.exact : scanHits.near) : []),
    [cardDb, scanHits],
  );
  const resultGroups = useMemo(() => (cardDb ? cardDb.groupByName(results) : []), [cardDb, results]);

  const selGroup = resultGroups[Math.min(sel.g, Math.max(0, resultGroups.length - 1))];
  // 収録違いの並びは公式リスト順で固定なので、検索で当たった収録違い（first）の位置から
  // キーボード選択を始める（パック番号検索で当たった収録違いをEnterで登録できるように）
  const firstHitIndex = (g: typeof selGroup) => Math.max(0, g?.cards.findIndex((c) => g.first.has(c.id)) ?? 0);
  const selCard = selGroup?.cards[kbdActive
    ? Math.min(sel.c, Math.max(0, selGroup.cards.length - 1))
    : firstHitIndex(selGroup)];

  /** 直前バーの同名刷列（別イラスト一覧）と、その中でキーボード選択している刷 */
  const sameNameCards = useMemo(
    () => (cardDb && lastAdded ? cardDb.sameName(lastAdded.name) : []),
    [cardDb, lastAdded],
  );
  const stripSelCard = sameNameCards.find((c) => c.id === stripSelId) ?? lastAdded;

  /** 直前バーの同名刷列の選択を左右に動かす（端では止まる） */
  function moveStrip(d: number) {
    if (sameNameCards.length < 2) return;
    const cur = Math.max(0, sameNameCards.findIndex((c) => c.id === stripSelCard?.id));
    const next = Math.min(sameNameCards.length - 1, Math.max(0, cur + d));
    stripKbdMoveRef.current = true;
    setStripSelId(sameNameCards[next].id);
    setStripActive(true);
  }

  /**
   * 検索欄でのキーボード操作。
   * 検索語がある間: ↑↓で候補、←→で刷（↑↓で選択に入った後）、Enterで登録、Escでクリア。
   * 検索語が空で直前バーが出ている間: ←→で直前バーの別イラストを選び、
   * Enterで選択中の刷を1枚追加（追加後もそのまま続けられる）。Escで直前バー選択を解除。
   * 検索語を打ち始めたら通常の検索・候補選択に戻る（onChangeで直前バー操作を無効化）。
   */
  function onSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return; // IME変換中のEnter等を誤爆しない
    if (e.key === 'Escape') {
      setQuery('');
      setSel({ g: 0, c: 0 });
      setKbdActive(false);
      setStripActive(false);
      return;
    }
    if (!query && lastAdded) {
      // 直前バー操作。検索語が空なので←→の文字カーソル移動とは競合しない
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        if (sameNameCards.length < 2) return;
        e.preventDefault();
        moveStrip(e.key === 'ArrowRight' ? 1 : -1);
      } else if (e.key === 'Enter' && stripActive && stripSelCard) {
        e.preventDefault();
        void changeFromSearch(stripSelCard, 1);
      }
      return;
    }
    if (!resultGroups.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setKbdActive(true);
      const d = e.key === 'ArrowDown' ? 1 : -1;
      setSel((prev) => {
        const g = Math.min(resultGroups.length - 1, Math.max(0, prev.g + d));
        return { g, c: firstHitIndex(resultGroups[g]) };
      });
    } else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && kbdActive) {
      if (!selGroup) return;
      e.preventDefault();
      const d = e.key === 'ArrowRight' ? 1 : -1;
      setSel((prev) => ({ g: prev.g, c: Math.min(selGroup.cards.length - 1, Math.max(0, prev.c + d)) }));
    } else if (e.key === 'Enter' && selCard) {
      e.preventDefault();
      void changeFromSearch(selCard, 1);
    }
  }

  function onScan(r: OcrResult) {
    setScan(r);
    setManual(null);
    if (!cardDb) setManual({ key: Date.now(), values: { setCode: lockedSet || r.setCode, number: r.number, rarity: r.rarity } });
  }

  const scannedSet = scan ? lockedSet || scan.setCode : '';

  return (
    <>
      {targetBox && (
        <div className="target-box">
          <span>登録先: <b>{targetBox.name}</b></span>
          <button className="btn small" onClick={onClearTarget}>解除</button>
        </div>
      )}
      {cardDb && (
        <section className="panel">
          {whole === 'camera' ? (
            <CardScanner busy={busy} onCapture={identify} onClose={() => setWhole('idle')} />
          ) : (
            <div className="big-actions">
              <button className="btn primary" disabled={busy} onClick={() => { setWhole('camera'); setNameRes(null); setWholeError(''); }}>
                <IconCamera />カメラで撮る
              </button>
              <label className="btn file-btn">
                <IconImage />写真から選ぶ
                <input type="file" accept="image/*" capture="environment" onChange={onWholePhoto} hidden />
              </label>
            </div>
          )}
          {busy && <p className="progress-line"><span className="spinner" />{stage || '判別中…'}</p>}
          {wholeError && <p className="error">{wholeError}</p>}
          {nameRes && photoGroups.length > 0 && (
            <>
              {nameRes.exact.length > 0 ? <p className="match-badge"><IconCheck />番号で一致</p> : <p className="section-label">候補</p>}
              {cardDb && <CardGroups groups={photoGroups} cardDb={cardDb} owned={owned} onChange={change} highlight />}
            </>
          )}
          {nameRes && (
            <details className="ocr-debug">
              <summary>読み取り結果</summary>
              <p className="hint">名前: {nameRes.lines.slice(0, 6).join(' / ') || '—'}</p>
              {costCiv && <p className="hint">コスト: {costCiv.cost ?? '—'}　文明: {costCiv.civConfidence > 0.3 ? Object.entries(costCiv.civ).filter(([, v]) => v >= 0.5).map(([k]) => k).join('/') : '—'}</p>}
              {warped && <img className="warped" src={warped} alt="切り出したカード" />}
            </details>
          )}
        </section>
      )}
      {cardDb && (
        <section className="panel">
          <MultiPanel cardDb={cardDb} nameIndex={nameIndex} lockedSet={lockedSet} notify={notify}
            onRegister={async (list) => {
              for (const { card, n } of list) {
                await addMaster(card, n);
                if (targetBox) await changeBoxItem(targetBox.id, card, n, false);
              }
            }} />
        </section>
      )}

      {cardDb ? (
        <section className="panel">
          <div className="search-sticky" ref={searchBoxRef}>
            <div className="search-box">
              <IconSearch />
              <input type="search" ref={searchInputRef} value={query}
                onChange={(e) => { setQuery(e.target.value); setSel({ g: 0, c: 0 }); setKbdActive(false); setStripActive(false); }}
                onKeyDown={onSearchKeyDown}
                placeholder="カード名・パック番号で検索（断片や空白区切りでも可）" />
            </div>
            <label className="keep-query">
              <input type="checkbox" checked={keepQuery} onChange={(e) => {
                setKeepQuery(e.target.checked);
                try { localStorage.setItem('keepQuery', e.target.checked ? '1' : '0'); } catch { /* 保存できなくても動作には影響しない */ }
              }} />
              登録後も検索語を残す
            </label>
            {lastAdded && !query && (
              <div className="last-added-wrap" onKeyDown={(e) => {
                // Tabで直前バーのボタンにフォーカスがある場合も←→で選択を動かせるようにする。
                // Enterはボタンの通常動作（クリック＝追加）に任せる。
                if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                  e.preventDefault();
                  moveStrip(e.key === 'ArrowRight' ? 1 : -1);
                  searchInputRef.current?.focus({ preventScroll: true });
                }
              }}>
                <div className="last-added">
                  <span>直前: {lastAdded.name}（{lastAdded.set} {lastAdded.no}）所持{owned?.get(lastAdded.id) ?? 0}枚</span>
                  <button className="btn small" title="Enterでも追加できます" onClick={() => void changeFromSearch(lastAdded, 1)}>もう1枚 ＋</button>
                </div>
                {sameNameCards.length > 1 && (
                  <>
                    <p className="hint same-name-hint">同じカードの別イラストも、←→で選んでEnter（またはタップ）で1枚追加できます。Escで選択解除</p>
                    <div className="same-name-strip" ref={sameNameStripRef}>
                      {sameNameCards.map((c) => (
                        <button key={c.id} type="button"
                          className={`same-name-item${c.id === lastAdded.id ? ' current' : ''}${stripActive && c.id === stripSelCard?.id ? ' kbd-selected' : ''}`}
                          title={`${c.name}（${c.set} ${c.no}）を1枚追加`}
                          onClick={() => void changeFromSearch(c, 1)}>
                          <CardThumb card={c} fallback={<span className="same-name-fallback">{c.set}</span>} />
                          <span className="same-name-set">{c.set}</span>
                          <span className="same-name-count">{owned?.get(c.id) ?? 0}枚</span>
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
          {query && !results.length && <p className="hint">該当するカードがありません。漢字の一部や、空白で区切った断片でも探せます</p>}
          {results.length > 0 && (
            <>
              <p className="hint">↑↓で候補を選ぶと←→で収録違いを選べます。Enterで登録し、検索欄に戻ります</p>
              <CardGroups groups={resultGroups} cardDb={cardDb} owned={owned} onChange={changeFromSearch}
                highlight={/^[A-Za-z0-9-]{3,10}(\s|$)/.test(query.trim())}
                selectedId={selCard?.id} followSelected={kbdActive} />
            </>
          )}
        </section>
      ) : (
        <section className="panel">
          <p className="hint">カードリストを読み込めていません。手入力で登録できます。</p>
        </section>
      )}

      <details className="panel manual" open={!cardDb}>
        <summary>番号で読み取る</summary>
        <ScanPanel knownSets={knownSets} setLocked={!!lockedSet} isValid={isValid} onResult={onScan} />

      {cardDb && scan && (
        <section className="panel">
          {scanHits.exact.length > 0 ? (
            <CardGroups groups={scanGroups} cardDb={cardDb} owned={owned} onChange={change} highlight />
          ) : (
            <>
              <h2>{scan.number || scan.setCode ? `「${[scannedSet, scan.number].filter(Boolean).join(' ')}」は見つかりません` : '読み取れませんでした'}</h2>
              {scanHits.near.length > 0 && <CardGroups groups={scanGroups} cardDb={cardDb} owned={owned} onChange={change} highlight />}
            </>
          )}
          {scannedSet && (
            <label className="check">
              <input type="checkbox" checked={!!lockedSet} onChange={(e) => setLockedSet(e.target.checked ? scannedSet : '')} />
              パック「{lockedSet || scannedSet}」に固定
            </label>
          )}
        </section>
      )}
      </details>

      <details className="panel manual" open={!cardDb || !!manual}>
        <summary>手入力で登録</summary>
        <CardForm key={manual?.key ?? 0} initial={manual?.values ?? {}} onSaved={notify} cardDb={cardDb} lockedSet={lockedSet} onLockChange={setLockedSet} />
      </details>
    </>
  );
}

/** 公式サイトのカード画像。読み込めないときは代わりの表示を出す */
export function CardThumb({ card, fallback, big }: { card: { id: string; img?: string; name: string }; fallback: React.ReactNode; big?: boolean }) {
  const url = cardImageUrl(card);
  const [failed, setFailed] = useState(false);
  if (!url || failed) return <>{fallback}</>;
  return <img className={`thumb ${big ? 'big' : ''}`} src={url} alt={card.name} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
}

/** 写真の中央から、カードの縦横比（63:88）でいくつかの大きさに切り出す */
function photoCrops(src: HTMLCanvasElement | HTMLImageElement): HTMLCanvasElement[] {
  const W = src instanceof HTMLImageElement ? src.naturalWidth : src.width;
  const H = src instanceof HTMLImageElement ? src.naturalHeight : src.height;
  const aspect = 63 / 88;
  return [1, 0.85, 0.72, 0.6].map((s) => {
    let h = H * s, w = h * aspect;
    if (w > W * s) { w = W * s; h = w / aspect; }
    return cropCard(src, { x: (W - w) / 2 / W, y: (H - h) / 2 / H, w: w / W, h: h / H }, 650);
  });
}
