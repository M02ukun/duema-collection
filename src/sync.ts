// Googleドライブ同期の本体。状態はこのモジュールに1つだけ持ち、画面は useSync() で読む。
//
// 流れ:
// - 起動時: 以前に接続していれば「同期待ち（要ログイン）」にする。トークンは保存しないので、
//   上部の帯か設定の「同期する」を1回押すとログイン（ポップアップ）→ 同期する
// - 同期: ドライブのファイルの属性（hash・更新日時）と、端末のデータの hash を、前回の同期時点（base）と比べて
//   decideSync（shared/syncLogic.mjs）で upload / download / conflict を決める
// - 端末で変更があると 3 秒待ってから自動で同期（アップロード）する。アプリに戻ってきたときもドライブを確認する
// - 両方で変更があれば conflict にして、どちらを残すか選んでもらう（黙って上書きしない）
// 未接続のときは何もしない（従来どおり端末内だけで動く）
import { useSyncExternalStore } from 'react';
import { contentHash, decideSync } from '../shared/syncLogic.mjs';
import { dataFingerprintSource, emptyOwnedIds, exportData, importJson, onLocalChange, purgeEmptyOwned, withoutChangeNotify } from './db';
import { downloadFile, getRemoteMeta, preloadGis, requestToken, revokeToken, SyncError, uploadFile, type AccessToken, type RemoteMeta } from './gdrive';

const STATE_KEY = 'duema-sync';
const BACKUP_KEY = 'duema-sync-backup';
const DEBOUNCE_MS = 3000;
/** アプリに戻ってきたとき、前回の確認からこれ以上たっていればドライブを確認する */
const RECHECK_MS = 30_000;

/** localStorage に残す状態（トークンは含めない） */
interface Persisted {
  enabled: boolean;
  /**
   * 前回同期したときの、端末側とドライブ側の hash。
   * cleanupLocalHash: 同期のあと端末で変えたのが「枚数0の記録の掃除」だけのときの、掃除後の端末の hash
   */
  base: { localHash: string; remoteHash: string; cleanupLocalHash?: string } | null;
  fileId: string | null;
  lastSyncAt: number | null;
  /** 前回の同期のあとに端末で変更があったか（表示用。判定は hash で行う） */
  pendingLocal: boolean;
  localChangedAt: number | null;
}

export interface ConflictInfo {
  local: { cards: number; changedAt: number | null };
  remote: { cards: number; updatedAt: number; device: string };
  newer: 'local' | 'remote' | null;
  reason: string;
}

export type SyncPhase = 'off' | 'needs-auth' | 'syncing' | 'ok' | 'error' | 'conflict';

export interface SyncView {
  enabled: boolean;
  phase: SyncPhase;
  lastSyncAt: number | null;
  pendingLocal: boolean;
  error: string | null;
  conflict: ConflictInfo | null;
  /** 競合の選択画面を閉じて「あとで」にしたか */
  conflictDismissed: boolean;
  hasBackup: boolean;
}

function loadPersisted(): Persisted {
  const d: Persisted = { enabled: false, base: null, fileId: null, lastSyncAt: null, pendingLocal: false, localChangedAt: null };
  try { return { ...d, ...JSON.parse(localStorage.getItem(STATE_KEY) ?? '{}') }; } catch { return d; }
}

let ps = loadPersisted();
let token: AccessToken | null = null;
let view: SyncView = {
  enabled: ps.enabled,
  phase: ps.enabled ? 'needs-auth' : 'off',
  lastSyncAt: ps.lastSyncAt,
  pendingLocal: ps.pendingLocal,
  error: null,
  conflict: null,
  conflictDismissed: false,
  hasBackup: hasBackup(),
};
let conflictRemote: { meta: RemoteMeta; text: string } | null = null;
const listeners = new Set<() => void>();

function savePersisted(p: Partial<Persisted>) {
  ps = { ...ps, ...p };
  try { localStorage.setItem(STATE_KEY, JSON.stringify(ps)); } catch { /* 保存できなくても今回の同期は続ける */ }
}

function setView(v: Partial<SyncView>) {
  view = { ...view, ...v, enabled: ps.enabled, lastSyncAt: ps.lastSyncAt, pendingLocal: ps.pendingLocal };
  listeners.forEach((f) => f());
}

export function useSync(): SyncView {
  return useSyncExternalStore((f) => { listeners.add(f); return () => { listeners.delete(f); }; }, () => view);
}

function tokenValid() {
  return !!token && token.expiresAt - Date.now() > 60_000;
}

function deviceLabel() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Androidスマホ' : 'Androidタブレット';
  if (/Windows/.test(ua)) return 'Windows PC';
  if (/Macintosh/.test(ua)) return 'Mac';
  return 'PC';
}

function countCards(data: Record<string, unknown>) {
  return Array.isArray(data.cards) ? data.cards.length : 0;
}

async function localSnapshot() {
  const data = await exportData();
  const hash = contentHash(dataFingerprintSource(data));
  const empty = ['cards', 'boxes', 'boxItems', 'decks', 'deckItems'].every((t) => !(data[t] as unknown[] | undefined)?.length);
  return { data, hash, empty };
}

function parseRemote(text: string): Record<string, unknown> {
  let d: unknown;
  try { d = JSON.parse(text); } catch { throw new SyncError('other', 'ドライブの同期ファイルが壊れています（JSON として読めません）'); }
  if (!d || typeof d !== 'object' || !Array.isArray((d as Record<string, unknown>).cards)) {
    throw new SyncError('other', 'ドライブの同期ファイルにカードデータが見つかりません');
  }
  return d as Record<string, unknown>;
}

function markSynced(localHash: string, remote: RemoteMeta) {
  savePersisted({ base: { localHash, remoteHash: remote.hash }, fileId: remote.id, lastSyncAt: Date.now(), pendingLocal: false });
}

async function upload(snap: { data: Record<string, unknown>; hash: string }, fileId: string | null) {
  const updatedAt = Date.now();
  const device = deviceLabel();
  const json = JSON.stringify({ ...snap.data, sync: { updatedAt: new Date(updatedAt).toISOString(), device, hash: snap.hash } });
  let meta: RemoteMeta;
  try {
    meta = await uploadFile(token!.token, fileId, json, { hash: snap.hash, updatedAt, device });
  } catch (e) {
    // ドライブ側でファイルが消されていたら作り直す
    if (!(e instanceof SyncError && e.kind === 'not-found' && fileId)) throw e;
    meta = await uploadFile(token!.token, null, json, { hash: snap.hash, updatedAt, device });
  }
  markSynced(snap.hash, meta);
}

/** ドライブの内容でこの端末を置き換える */
async function applyRemote(text: string, mode: 'replace' | 'merge') {
  parseRemote(text);
  await withoutChangeNotify(() => importJson(text, mode));
}

/** 置き換える前の端末のデータを1つだけ取っておく（設定から書き出せる） */
function saveBackup(data: Record<string, unknown>) {
  try {
    localStorage.setItem(BACKUP_KEY, JSON.stringify({ ...data, backupReason: 'Googleドライブ同期で置き換える前のデータ' }));
  } catch { /* 容量不足などで保存できなくても続ける */ }
}

function hasBackup() {
  try { return localStorage.getItem(BACKUP_KEY) != null; } catch { return false; }
}

export function getBackupJson(): string | null {
  try { return localStorage.getItem(BACKUP_KEY); } catch { return null; }
}

let running: Promise<void> | null = null;
let again = false;
let lastCheckAt = 0;

/** 同期を1回行う（ログイン済みのときだけ）。実行中に呼ばれたら、終わってからもう1回行う */
function runSync(): Promise<void> {
  if (running) { again = true; return running; }
  running = (async () => {
    try {
      do {
        again = false;
        await syncOnce();
      } while (again && tokenValid() && view.phase !== 'conflict');
    } finally {
      running = null;
    }
  })();
  return running;
}

async function syncOnce() {
  if (!ps.enabled) return;
  await startupCleanup;
  if (!tokenValid()) { token = null; setView({ phase: 'needs-auth' }); return; }
  setView({ phase: 'syncing', error: null });
  lastCheckAt = Date.now();
  try {
    const remote = await getRemoteMeta(token!.token);
    const snap = await localSnapshot();
    const d = decideSync({ localHash: snap.hash, localEmpty: snap.empty, localChangedAt: ps.localChangedAt, remote, base: ps.base });
    if (d.action === 'noop') {
      if (remote) markSynced(snap.hash, remote);
      else savePersisted({ lastSyncAt: Date.now(), pendingLocal: false });
    } else if (d.action === 'upload') {
      await upload(snap, remote?.id ?? ps.fileId);
    } else if (d.action === 'download') {
      const text = await downloadFile(token!.token, remote!.id);
      await applyRemote(text, 'replace');
      markSynced((await localSnapshot()).hash, remote!);
    } else {
      const text = await downloadFile(token!.token, remote!.id);
      const rd = parseRemote(text);
      conflictRemote = { meta: remote!, text };
      setView({
        phase: 'conflict',
        conflictDismissed: false,
        conflict: {
          local: { cards: countCards(snap.data), changedAt: ps.localChangedAt },
          remote: { cards: countCards(rd), updatedAt: remote!.updatedAt, device: remote!.device },
          newer: d.newer,
          reason: d.reason,
        },
      });
      return;
    }
    setView({ phase: 'ok', error: null, conflict: null, conflictDismissed: false });
  } catch (e) {
    handleError(e);
  }
}

function handleError(e: unknown) {
  if (e instanceof SyncError && e.kind === 'auth') {
    token = null;
    setView({ phase: 'needs-auth', error: e.message });
    return;
  }
  setView({ phase: 'error', error: e instanceof Error ? e.message : String(e) });
}

/** ログイン（ポップアップ）。ボタンを押した直後に呼ぶこと */
async function login() {
  setView({ phase: 'syncing', error: null });
  try {
    token = await requestToken();
    return true;
  } catch (e) {
    token = null;
    setView({ phase: ps.enabled ? 'needs-auth' : 'off', error: e instanceof Error ? e.message : String(e) });
    return false;
  }
}

/** 接続する（設定の「接続」ボタン） */
export async function connect() {
  if (!(await login())) return;
  savePersisted({ enabled: true });
  await runSync();
}

/** 今すぐ同期する。ログインが切れていればログインから（上部の帯・設定の「同期する」ボタン） */
export async function syncNow() {
  if (!ps.enabled) return connect();
  if (!tokenValid() && !(await login())) return;
  if (view.phase === 'conflict') setView({ phase: 'syncing' });
  await runSync();
}

/** 切断する。ドライブのファイルは消さない。前回の同期の記録は消すので、次に接続したときは改めて比べる */
export function disconnect() {
  if (token) revokeToken(token.token);
  token = null;
  conflictRemote = null;
  if (timer) { clearTimeout(timer); timer = null; }
  savePersisted({ enabled: false, base: null, fileId: null, lastSyncAt: null });
  setView({ phase: 'off', error: null, conflict: null, conflictDismissed: false });
}

/** 競合したときの選択 */
export async function resolveConflict(choice: 'local' | 'remote' | 'merge' | 'later') {
  if (choice === 'later') { setView({ conflictDismissed: true }); return; }
  const cr = conflictRemote;
  if (!cr) return;
  if (!tokenValid() && !(await login())) return;
  setView({ phase: 'syncing', error: null });
  try {
    if (choice === 'local') {
      await upload(await localSnapshot(), cr.meta.id);
    } else {
      saveBackup((await localSnapshot()).data);
      await applyRemote(cr.text, choice === 'remote' ? 'replace' : 'merge');
      if (choice === 'remote') markSynced((await localSnapshot()).hash, cr.meta);
      else await upload(await localSnapshot(), cr.meta.id);
    }
    conflictRemote = null;
    setView({ phase: 'ok', conflict: null, conflictDismissed: false, hasBackup: hasBackup() });
  } catch (e) {
    handleError(e);
  }
}

let timer: ReturnType<typeof setTimeout> | null = null;

function scheduleSync(ms = DEBOUNCE_MS) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; void runSync(); }, ms);
}

let started = false;
let startupCleanup: Promise<void> = Promise.resolve();

function handleLocalChange() {
  savePersisted({ pendingLocal: true, localChangedAt: Date.now() });
  setView({});
  if (ps.enabled && tokenValid() && view.phase !== 'conflict') scheduleSync();
}

/**
 * 所持枚数0の記録が残っていたら消す（以前の版は0枚でも記録を残していた）。
 * 普段は count の索引を1回引くだけで終わる。消したときは、同期済みの状態からの変更が掃除だけなら
 * base.cleanupLocalHash に印を付けて、ほかの端末の変更と競合扱いにならないようにする（decideSync）。
 * 変更通知は1回だけ（削除ごとには出さない）
 */
async function cleanupEmptyOwned() {
  try {
    if (!(await emptyOwnedIds()).length) return;
    const before = ps.enabled && ps.base ? (await localSnapshot()).hash : null;
    const removed = await withoutChangeNotify(() => purgeEmptyOwned());
    if (!removed) return;
    if (before != null && ps.base && before === ps.base.localHash) {
      const after = (await localSnapshot()).hash;
      savePersisted({ base: { ...ps.base, cleanupLocalHash: after }, pendingLocal: true });
      setView({});
    } else {
      handleLocalChange();
    }
  } catch { /* 掃除できなくても次回の起動でまた試す */ }
}

/** アプリの起動時に1回呼ぶ */
export function initSync() {
  if (started) return;
  started = true;
  if (ps.enabled) preloadGis();
  onLocalChange(handleLocalChange);
  startupCleanup = cleanupEmptyOwned();
  document.addEventListener('visibilitychange', () => {
    if (!ps.enabled || !tokenValid() || view.phase === 'conflict') return;
    if (document.visibilityState === 'hidden') {
      // 閉じる前に、待っているアップロードをすぐ行う
      if (timer) { clearTimeout(timer); timer = null; void runSync(); }
    } else if (Date.now() - lastCheckAt > RECHECK_MS) {
      void runSync();
    }
  });
}

export { preloadGis };
