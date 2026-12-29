/**
 * 枚数の＋／−を押したとき、押したボタンが指／カーソルの下に留まるようにする。
 *
 * 枚数が変わると、ボタンより上にある要素の高さが変わることがある
 * （デッキ詳細の「所持に追加される内訳」の行が増える、デッキの中身ペインが伸びる、
 * 直前バーが出る、など）。そのままだとボタンが押し下がって画面がずれて見え、
 * 連打で押し間違える。overflow-anchor: none だけではこのレイアウト変化自体は止まらない。
 *
 * そこで操作前のボタンの画面内位置を覚え、再描画でボタンが動いたら
 * その差分だけスクロールして位置を戻す。DB書き込み→再描画は非同期で
 * 少し遅れることがあるため、短い間だけ毎フレーム見張る。
 * ユーザーが自分でスクロールし始めたら（タッチ移動・ホイール・キー）すぐやめる。
 * ボタンが消えた場合（検索語クリアで候補が消える等）も何もしない。
 */
export function keepButtonPosition(el: HTMLElement, fn: () => void): void {
  const top = el.getBoundingClientRect().top;
  fn();
  let cancelled = false;
  let corrected = 0;
  const cancel = () => { cancelled = true; };
  window.addEventListener('touchmove', cancel, { passive: true, once: true });
  window.addEventListener('wheel', cancel, { passive: true, once: true });
  window.addEventListener('keydown', cancel, { once: true });
  const deadline = performance.now() + 600;
  const tick = () => {
    if (cancelled || !el.isConnected) return cleanup();
    const diff = el.getBoundingClientRect().top - top;
    if (Math.abs(diff) > 0.5) {
      // 一覧の並び替え等で大きく飛ぶ場合は追いかけない（意図した移動とみなす）
      if (Math.abs(corrected + diff) > 480) return cleanup();
      corrected += diff;
      window.scrollBy(0, diff);
    }
    if (performance.now() < deadline) requestAnimationFrame(tick);
    else cleanup();
  };
  const cleanup = () => {
    window.removeEventListener('touchmove', cancel);
    window.removeEventListener('wheel', cancel);
    window.removeEventListener('keydown', cancel);
  };
  requestAnimationFrame(tick);
}
