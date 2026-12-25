// Googleドライブ同期の判断ロジック（ブラウザ API に依存しない純粋関数）。
// アプリ（src/sync.ts）と確認用スクリプト（scripts/check-sync-logic.mjs）の両方から使う。

/**
 * 文字列のハッシュ（cyrb53 を種違いで2回 → 26桁ほどの16進）。暗号用ではなく「中身が同じか」の判定用。
 * crypto.subtle は http の LAN 開発環境では使えないため、同期で計算できるこちらを使う。
 * @param {string} str
 */
export function contentHash(str) {
  const h = (seed) => {
    let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
  };
  return h(0) + h(0x9e3779b9);
}

/**
 * ローカルとドライブのどちらを正にするかを決める。
 *
 * 「最後に同期したとき」の状態（base）と比べて、それぞれ変わったかどうかで判断する:
 * - 中身が同じ                          → noop（同期済みとして base を更新）
 * - ドライブだけ変わった                → download（ドライブが新しい）
 * - ローカルだけ変わった                → upload（ローカルが新しい）
 * - 両方変わった                        → conflict（黙って上書きせず、ユーザーに選ばせる）
 *   ただし一度も同期していない端末でローカルが空なら、ドライブをそのまま取り込む（新しい端末の初回）
 * - ドライブにファイルが無い            → ローカルが空でなければ upload、空なら noop
 * - ローカルの変更が「枚数0の記録の掃除」だけ（base.cleanupLocalHash と一致）なら、
 *   ドライブが変わっていれば download（取り込み時にも掃除されるので失うものはない）、
 *   変わっていなければ upload（掃除結果をほかの端末へ伝える）。掃除だけで競合にはしない
 *
 * @param {{
 *   localHash: string,
 *   localEmpty: boolean,
 *   localChangedAt?: number | null,
 *   remote: { hash: string, updatedAt: number } | null,
 *   base: { localHash: string, remoteHash: string, cleanupLocalHash?: string } | null,
 * }} s
 * @returns {{ action: 'noop' | 'upload' | 'download' | 'conflict', reason: string, newer: 'local' | 'remote' | null }}
 */
export function decideSync(s) {
  const { localHash, localEmpty, remote, base } = s;
  const newer = remote && s.localChangedAt != null
    ? (s.localChangedAt > remote.updatedAt ? 'local' : 'remote')
    : null;
  if (!remote) {
    return localEmpty
      ? { action: 'noop', reason: 'ドライブにもこの端末にもデータがない', newer }
      : { action: 'upload', reason: 'ドライブにまだファイルがない', newer };
  }
  if (remote.hash && remote.hash === localHash) return { action: 'noop', reason: '中身が同じ', newer };
  const remoteChanged = base ? remote.hash !== base.remoteHash : true;
  if (base?.cleanupLocalHash && localHash === base.cleanupLocalHash && localHash !== base.localHash) {
    return remoteChanged
      ? { action: 'download', reason: 'この端末の変更は枚数0の記録の掃除だけで、ドライブが新しくなっている', newer }
      : { action: 'upload', reason: 'この端末で枚数0の記録を掃除した', newer };
  }
  const localChanged = base ? localHash !== base.localHash : !localEmpty;
  if (!localChanged && !remoteChanged) return { action: 'noop', reason: 'どちらも変わっていない', newer };
  if (remoteChanged && !localChanged) return { action: 'download', reason: 'ドライブだけが新しくなっている', newer };
  if (localChanged && !remoteChanged) return { action: 'upload', reason: 'この端末だけが新しくなっている', newer };
  if (!base && localEmpty) return { action: 'download', reason: 'この端末は初めての同期で、データが空', newer };
  return { action: 'conflict', reason: base ? '前回の同期のあと、両方で変更がある' : '初めての同期で、両方にデータがある', newer };
}

/**
 * Drive API のエラー応答を、原因を切り分けられる日本語にする。
 * @param {number} status HTTP ステータス（ネットワークエラーは 0）
 * @param {any} body 応答の JSON（読めなければ null）
 * @returns {{ kind: 'auth' | 'api-disabled' | 'scope' | 'rate' | 'quota' | 'not-found' | 'network' | 'server' | 'other', message: string }}
 */
export function describeDriveError(status, body) {
  const err = body?.error ?? {};
  const reasons = [
    ...(Array.isArray(err.errors) ? err.errors.map((e) => e?.reason) : []),
    ...(Array.isArray(err.details) ? err.details.map((d) => d?.reason) : []),
    err.status,
  ].filter(Boolean).map(String);
  const msg = String(err.message ?? '');
  const has = (r) => reasons.includes(r);
  if (status === 0) return { kind: 'network', message: 'ネットに接続できませんでした。電波・Wi-Fi を確認してください（データはこの端末に保存されています）' };
  if (status === 401) return { kind: 'auth', message: 'Google のログインの有効期限が切れました。もう一度「同期する」を押してください' };
  if (has('accessNotConfigured') || has('SERVICE_DISABLED') || /has not been used|is disabled/i.test(msg)) {
    return { kind: 'api-disabled', message: 'Google Drive API が有効になっていません。Google Cloud コンソールの「API とサービス」→「ライブラリ」で Google Drive API を有効にしてください（有効にしてから数分かかることがあります）' };
  }
  if (has('insufficientPermissions') || has('ACCESS_TOKEN_SCOPE_INSUFFICIENT') || /insufficient authentication scopes/i.test(msg)) {
    return { kind: 'scope', message: 'ドライブへのアクセスが許可されていません。いったん切断して接続し直し、Google の画面でドライブのチェックを入れてください' };
  }
  if (has('storageQuotaExceeded')) return { kind: 'quota', message: 'Google ドライブの容量がいっぱいです' };
  if (status === 429 || has('rateLimitExceeded') || has('userRateLimitExceeded')) return { kind: 'rate', message: 'Google ドライブへのアクセスが混み合っています。少し待ってからもう一度試してください' };
  if (status === 404) return { kind: 'not-found', message: 'ドライブ上の同期ファイルが見つかりませんでした' };
  if (status >= 500) return { kind: 'server', message: `Google ドライブ側でエラーが起きました（${status}）。少し待ってからもう一度試してください` };
  return { kind: 'other', message: `Google ドライブでエラーが起きました（${status}${msg ? `: ${msg}` : ''}）` };
}

/**
 * Google Identity Services（ログイン画面）のエラーを日本語にする。
 * @param {string} type error_callback の type（popup_failed_to_open / popup_closed / unknown）か、トークン応答の error
 * @returns {string}
 */
export function describeAuthError(type) {
  switch (type) {
    case 'popup_failed_to_open':
      return 'Google のログイン画面（ポップアップ）を開けませんでした。ブラウザのポップアップブロックを解除して、もう一度押してください';
    case 'popup_closed':
      return 'Google のログイン画面が閉じられました。画面に「アクセスをブロック」「Error 403: access_denied」と出た場合は、Google Cloud の OAuth 同意画面でこのアカウントをテストユーザーに追加してください。「Error 400: origin_mismatch」なら、承認済みの JavaScript 生成元にこのページのアドレスを登録してください';
    case 'access_denied':
      return 'ドライブへのアクセスが許可されませんでした（テストユーザーに追加されていないアカウントでもこの表示になります）';
    case 'scope_not_granted':
      return 'ドライブへのアクセスにチェックが入っていませんでした。もう一度接続して、Google の画面でチェックを入れてください';
    case 'script_load_failed':
      return 'Google のログイン部品（accounts.google.com）を読み込めませんでした。ネット接続や、広告・トラッキングのブロック機能を確認してください';
    default:
      return `Google へのログインに失敗しました（${type || '不明なエラー'}）`;
  }
}
