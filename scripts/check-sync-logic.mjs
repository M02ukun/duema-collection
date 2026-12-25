// Googleドライブ同期の判断ロジック（shared/syncLogic.mjs）の確認。
// 実アカウントなしで、競合判定の分岐をすべて通す。
import { contentHash, decideSync, describeAuthError, describeDriveError } from '../shared/syncLogic.mjs';

let fail = 0;
const check = (name, got, want) => {
  const ok = got === want;
  if (!ok) fail++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}: ${got}${ok ? '' : `（期待 ${want}）`}`);
};

check('ハッシュ: 同じ文字列は同じ', contentHash('abc') === contentHash('abc'), true);
check('ハッシュ: 違う文字列は違う', contentHash('abc') === contentHash('abd'), false);

const R = (hash, updatedAt = 1000) => ({ hash, updatedAt });
check('ドライブに無し・ローカル有り → upload',
  decideSync({ localHash: 'a', localEmpty: false, remote: null, base: null }).action, 'upload');
check('ドライブに無し・ローカル空 → noop',
  decideSync({ localHash: 'a', localEmpty: true, remote: null, base: null }).action, 'noop');
check('中身が同じ → noop',
  decideSync({ localHash: 'a', localEmpty: false, remote: R('a'), base: null }).action, 'noop');
check('ドライブだけ変更 → download',
  decideSync({ localHash: 'a', localEmpty: false, remote: R('b'), base: { localHash: 'a', remoteHash: 'a' } }).action, 'download');
check('ローカルだけ変更 → upload',
  decideSync({ localHash: 'b', localEmpty: false, remote: R('a'), base: { localHash: 'a', remoteHash: 'a' } }).action, 'upload');
check('両方変更 → conflict',
  decideSync({ localHash: 'b', localEmpty: false, remote: R('c'), base: { localHash: 'a', remoteHash: 'a' } }).action, 'conflict');
check('初回・ローカル空・ドライブ有り → download',
  decideSync({ localHash: 'a', localEmpty: true, remote: R('b'), base: null }).action, 'download');
check('初回・両方にデータ → conflict',
  decideSync({ localHash: 'a', localEmpty: false, remote: R('b'), base: null }).action, 'conflict');
check('どちらも未変更 → noop',
  decideSync({ localHash: 'a', localEmpty: false, remote: R('b'), base: { localHash: 'a', remoteHash: 'b' } }).action, 'noop');

for (const [name, s] of [
  ['Drive API未有効化の文言', describeDriveError(403, { error: { errors: [{ reason: 'accessNotConfigured' }] } }).message],
  ['認証エラーの文言', describeAuthError('popup_closed')],
]) {
  check(name, typeof s === 'string' && s.length > 0, true);
  console.log(`     → ${s}`);
}

console.log(fail === 0 ? 'すべて期待どおり' : `${fail}件が期待と違います`);
process.exit(fail === 0 ? 0 : 1);
