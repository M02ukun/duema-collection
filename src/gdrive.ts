// Google Identity Services（GIS）でのログインと、Drive API v3 での同期ファイルの読み書き。
//
// スコープは drive.appdata（アプリ専用の隠しフォルダ appDataFolder だけを読み書きできる）にしている。
// - ユーザーのほかのドライブのファイルは一切見えない・触れない（drive.file も「このアプリで作ったファイルだけ」だが、
//   ファイルがマイドライブに見えるので、うっかり消したり動かしたりされやすい）
// - アプリが知る必要があるのは同期ファイル1つだけで、置き場所を選んでもらう必要もない
// - Google の分類でも「機密性の低いスコープ」で、審査なし（テストモード）でも使える
// 代わりにユーザーはドライブの画面からファイルを直接見られない（設定→アプリの管理で容量の確認・削除だけできる）。
// 手元に残したいときは、従来どおり JSON の書き出しを使う。
import { describeAuthError, describeDriveError, type DriveErrorKind } from '../shared/syncLogic.mjs';

export const GOOGLE_CLIENT_ID = '109802998431-uet8ib80ti1gtbejo2m5l9v3vkupffrv.apps.googleusercontent.com';
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const SYNC_FILE_NAME = 'duema-collection-sync.json';
const GIS_SRC = 'https://accounts.google.com/gsi/client';

/** 同期中のエラー。kind で「ログインし直せば直るか」などを判断する */
export class SyncError extends Error {
  kind: DriveErrorKind | 'gis';
  constructor(kind: DriveErrorKind | 'gis', message: string) {
    super(message);
    this.kind = kind;
  }
}

// --- GIS（必要な分だけ型を書く） ---
interface TokenResponse { access_token?: string; expires_in?: number | string; error?: string; error_description?: string; scope?: string }
interface TokenClient { requestAccessToken(o?: { prompt?: string }): void }
interface GoogleOAuth2 {
  initTokenClient(c: {
    client_id: string; scope: string;
    callback: (r: TokenResponse) => void;
    error_callback?: (e: { type?: string; message?: string }) => void;
  }): TokenClient;
  hasGrantedAllScopes(r: TokenResponse, ...scopes: string[]): boolean;
  revoke(token: string, done?: () => void): void;
}
declare global { interface Window { google?: { accounts?: { oauth2?: GoogleOAuth2 } } } }

let gisPromise: Promise<GoogleOAuth2> | null = null;

/** GIS のスクリプトを読み込む（初めて接続するときだけ） */
function loadGis(): Promise<GoogleOAuth2> {
  if (window.google?.accounts?.oauth2) return Promise.resolve(window.google.accounts.oauth2);
  gisPromise ??= new Promise<GoogleOAuth2>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = GIS_SRC;
    s.async = true;
    const fail = () => { gisPromise = null; s.remove(); reject(new SyncError('gis', describeAuthError('script_load_failed'))); };
    const timer = setTimeout(fail, 20000);
    s.onload = () => {
      clearTimeout(timer);
      const o = window.google?.accounts?.oauth2;
      if (o) resolve(o); else fail();
    };
    s.onerror = () => { clearTimeout(timer); fail(); };
    document.head.appendChild(s);
  });
  return gisPromise;
}

/** 読み込みだけ先に始めておく（ボタンを押したときにすぐポップアップを開けるように） */
export function preloadGis() {
  loadGis().catch(() => { /* 押したときにもう一度試してエラーを出す */ });
}

let tokenClient: TokenClient | null = null;
let pending: { resolve: (t: AccessToken) => void; reject: (e: Error) => void } | null = null;

export interface AccessToken { token: string; expiresAt: number }

/**
 * Google にログインしてアクセストークンをもらう。ポップアップが開くので、必ずボタンを押した直後に呼ぶこと。
 * トークンはメモリにだけ持ち、保存しない（GIS の標準的な扱い。1時間ほどで切れる）
 */
export async function requestToken(): Promise<AccessToken> {
  const oauth2 = await loadGis();
  tokenClient ??= oauth2.initTokenClient({
    client_id: GOOGLE_CLIENT_ID,
    scope: DRIVE_SCOPE,
    callback: (r) => {
      const p = pending; pending = null;
      if (!p) return;
      if (r.error || !r.access_token) return p.reject(new SyncError('gis', describeAuthError(r.error ?? '')));
      if (!oauth2.hasGrantedAllScopes(r, DRIVE_SCOPE)) return p.reject(new SyncError('scope', describeAuthError('scope_not_granted')));
      p.resolve({ token: r.access_token, expiresAt: Date.now() + (Number(r.expires_in) || 3600) * 1000 });
    },
    error_callback: (e) => {
      const p = pending; pending = null;
      p?.reject(new SyncError('gis', describeAuthError(e.type ?? '')));
    },
  });
  return new Promise<AccessToken>((resolve, reject) => {
    pending?.reject(new SyncError('gis', describeAuthError('popup_closed')));
    pending = { resolve, reject };
    tokenClient!.requestAccessToken({ prompt: '' });
  });
}

/** アプリへのアクセス許可を取り消す（切断） */
export function revokeToken(token: string) {
  try { window.google?.accounts?.oauth2?.revoke(token); } catch { /* 取り消せなくても切断はする */ }
}

// --- Drive API ---

/** 同期ファイルの属性（appProperties に入れておき、中身を落とさずに比較できるようにする） */
export interface RemoteMeta { id: string; hash: string; updatedAt: number; device: string }

async function driveFetch(token: string, url: string, init: RequestInit = {}): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } });
  } catch {
    const e = describeDriveError(0, null);
    throw new SyncError(e.kind, e.message);
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const e = describeDriveError(res.status, body);
    throw new SyncError(e.kind, e.message);
  }
  return res;
}

function toMeta(f: { id: string; modifiedTime?: string; appProperties?: Record<string, string> }): RemoteMeta {
  const p = f.appProperties ?? {};
  return {
    id: f.id,
    hash: p.hash ?? '',
    updatedAt: Number(p.updatedAt) || Date.parse(f.modifiedTime ?? '') || 0,
    device: p.device ?? '',
  };
}

/** ドライブの同期ファイルの属性を取る。無ければ null */
export async function getRemoteMeta(token: string): Promise<RemoteMeta | null> {
  const q = encodeURIComponent(`name='${SYNC_FILE_NAME}' and trashed=false`);
  const url = `https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=${q}&orderBy=modifiedTime desc&pageSize=10&fields=files(id,modifiedTime,appProperties)`;
  const res = await driveFetch(token, url);
  const files: { id: string; modifiedTime?: string; appProperties?: Record<string, string> }[] = (await res.json()).files ?? [];
  return files.length ? toMeta(files[0]) : null;
}

/** 同期ファイルの中身（JSON の文字列）を取る */
export async function downloadFile(token: string, id: string): Promise<string> {
  const res = await driveFetch(token, `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media`);
  return res.text();
}

/** 同期ファイルを書く。id があれば上書き、無ければ appDataFolder に新しく作る */
export async function uploadFile(token: string, id: string | null, json: string, props: { hash: string; updatedAt: number; device: string }): Promise<RemoteMeta> {
  const appProperties = { hash: props.hash, updatedAt: String(props.updatedAt), device: props.device.slice(0, 60) };
  const meta = id ? { appProperties } : { name: SYNC_FILE_NAME, parents: ['appDataFolder'], mimeType: 'application/json', appProperties };
  const boundary = 'duema' + Math.random().toString(36).slice(2);
  const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`
    + `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${json}\r\n--${boundary}--`;
  const url = id
    ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(id)}?uploadType=multipart&fields=id,modifiedTime,appProperties`
    : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,modifiedTime,appProperties';
  const res = await driveFetch(token, url, {
    method: id ? 'PATCH' : 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
  return toMeta(await res.json());
}
