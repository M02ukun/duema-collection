// パック記号・番号の正規化。アプリ（src/carddb.ts）と Node の検証スクリプトで同じものを使う。

/** パック記号をそろえる: 大文字化・記号除去・先頭の DM を外す（"DM24BD6" も "24BD6" も "24BD6" に） */
export function normSet(s) {
  return String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^DM(?=[A-Z0-9])/, '');
}

/** 番号をそろえる: ㊙ や空白を外し、先頭のゼロを取る */
export function normNo(s) {
  return String(s ?? '')
    .toUpperCase()
    .replace(/[㊙秘\s]/g, '')
    .replace(/／/g, '/')
    .replace(/(^|\/)([A-Z]*)0+(\d)/g, '$1$2$3');
}

/** 公式リスト引き用のキー。例: codeKey('DM24BD6', '29/60') = '24BD6#29/60' */
export const codeKey = (set, no) => `${normSet(set)}#${normNo(no)}`;
