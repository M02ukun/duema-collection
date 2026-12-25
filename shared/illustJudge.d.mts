export declare const ILLUST_SURE_MIN_MARGIN: number;
export declare const ILLUST_SURE_MIN_SIM: number;
export declare const NOT_CARD_SIM: number;
export declare function summarizeTop(
  top: { id: string; sim: number }[],
  nameOf: (id: string) => string | undefined,
): { aiId: string | null; aiName: string | null; topSim: number; margin: number; otherName: string | null };
export declare function illustVerdict(r: { aiName: string | null; topSim: number; margin: number }): 'sure' | 'check' | 'notCard';
export declare function combineIllustScores(
  cands: { id: string; name: string; aiSim: number; fpSim: number; nameScore: number }[],
  fingerTop?: number,
): { id: string; name: string; score: number }[];
