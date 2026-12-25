import { useEffect } from 'react';
import { connect, disconnect, getBackupJson, preloadGis, resolveConflict, syncNow, useSync, type SyncView } from '../sync';

function fmt(t: number | null) {
  return t ? new Date(t).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
}

function statusText(s: SyncView) {
  switch (s.phase) {
    case 'off': return '未接続（データはこの端末だけに保存されています）';
    case 'needs-auth': return s.pendingLocal ? 'ログイン待ち（この端末に未同期の変更があります）' : 'ログイン待ち（「同期する」を押すと同期します）';
    case 'syncing': return '同期しています…';
    case 'ok': return s.pendingLocal ? `未同期の変更あり（最後の同期 ${fmt(s.lastSyncAt)}）` : `同期済み（${fmt(s.lastSyncAt)}）`;
    case 'error': return 'エラー';
    case 'conflict': return 'この端末とドライブの両方に変更があります。どちらを残すか選んでください';
  }
}

/** 設定画面の「Googleドライブ同期」 */
export function SyncPanel() {
  const s = useSync();
  // ボタンを押したときにすぐポップアップを開けるよう、ログイン部品を先に読み込んでおく
  useEffect(() => { preloadGis(); }, []);

  function downloadBackup() {
    const json = getBackupJson();
    if (!json) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    a.download = 'duema-collection-before-sync.json';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <section className="panel">
      <h2>Googleドライブ同期</h2>
      <p className={s.phase === 'error' ? 'error' : undefined}>{statusText(s)}</p>
      {s.error && <p className="error sync-error">{s.error}</p>}
      <p className="hint">スマホとPCで同じ Google アカウントに接続すると、所持カード・ストレージ・デッキが同じになります。
        ドライブ内のこのアプリ専用の場所に1つだけファイルを置き、ほかのファイルは見ません。</p>
      <div className="stack">
        {!s.enabled ? (
          <button className="btn primary" onClick={() => void connect()} disabled={s.phase === 'syncing'}>Googleドライブに接続</button>
        ) : (
          <>
            <button className="btn primary" onClick={() => void syncNow()} disabled={s.phase === 'syncing'}>
              {s.phase === 'conflict' ? 'どちらを残すか選ぶ' : '今すぐ同期する'}
            </button>
            <button className="btn danger" onClick={() => { if (confirm('Googleドライブとの同期をやめます（ドライブのデータもこの端末のデータも消えません）。よろしいですか？')) disconnect(); }}>
              切断する
            </button>
          </>
        )}
        {s.hasBackup && <button className="btn small" onClick={downloadBackup}>同期で置き換える前のデータを書き出す</button>}
      </div>
    </section>
  );
}

/** 画面上部の帯。接続しているのにログインが切れている・エラー・競合のときだけ出す */
export function SyncBanner() {
  const s = useSync();
  if (!s.enabled) return null;
  let text: string | null = null;
  if (s.phase === 'needs-auth') text = s.pendingLocal ? '未同期の変更があります。タップしてGoogleドライブと同期' : 'タップしてGoogleドライブと同期';
  else if (s.phase === 'error') text = '同期に失敗しました。タップでもう一度';
  else if (s.phase === 'conflict' && s.conflictDismissed) text = '同期の競合があります。タップして選ぶ';
  if (!text) return null;
  return (
    <button className={`sync-banner ${s.phase === 'error' ? 'bad' : ''}`} onClick={() => void syncNow()}>
      <span aria-hidden>☁</span>{text}
      {s.phase === 'error' && s.error && <small>{s.error}</small>}
    </button>
  );
}

/** 競合したときに、どちらを残すか選ぶ画面 */
export function ConflictDialog() {
  const s = useSync();
  const c = s.conflict;
  if (s.phase !== 'conflict' || !c || s.conflictDismissed) return null;
  return (
    <div className="sync-overlay" role="dialog" aria-modal="true" aria-labelledby="sync-conflict-title">
      <div className="panel sync-dialog">
        <h2 id="sync-conflict-title">どちらのデータを残しますか？</h2>
        <p className="hint">{c.reason}ため、自動では上書きしていません。</p>
        <div className="sync-compare">
          <div className={c.newer === 'local' ? 'newer' : undefined}>
            <b>この端末</b>
            <span>{c.local.cards} 種類</span>
            <span className="hint">最後の変更 {fmt(c.local.changedAt)}</span>
            {c.newer === 'local' && <span className="sync-tag">新しい</span>}
          </div>
          <div className={c.newer === 'remote' ? 'newer' : undefined}>
            <b>Googleドライブ</b>
            <span>{c.remote.cards} 種類</span>
            <span className="hint">{fmt(c.remote.updatedAt)}{c.remote.device ? `（${c.remote.device}）` : ''}</span>
            {c.newer === 'remote' && <span className="sync-tag">新しい</span>}
          </div>
        </div>
        <div className="stack">
          <button className="btn primary" onClick={() => void resolveConflict('local')}>この端末のデータを残す（ドライブを上書き）</button>
          <button className="btn primary" onClick={() => void resolveConflict('remote')}>ドライブのデータを残す（この端末を置き換え）</button>
          <button className="btn" onClick={() => void resolveConflict('merge')}>両方を合わせる</button>
          <p className="hint">「合わせる」は、片方にしかないカード・ストレージ・デッキを両方残し、同じものはドライブ側の内容（枚数）にします。削除したものは戻ることがあります。
            この端末のデータを置き換える・合わせるときは、元のデータを設定から書き出せるよう1つ取っておきます。</p>
          <button className="btn small" onClick={() => void resolveConflict('later')}>あとで決める</button>
        </div>
      </div>
    </div>
  );
}
