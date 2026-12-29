export declare function isHashCardId(id: unknown): boolean;
export declare function hashIdCodeKey(id: string): string | null;
export interface MergeMaster { id: string; set?: string; no?: string; img?: string }
export declare function mergeHashOwned<C extends { id: string; count: number; setCode?: string; number?: string; memo?: string; img?: string; createdAt?: number; updatedAt?: number },
  B extends { id: string; boxId: string; cardId: string; count: number },
  D extends { id: string; deckId: string; cardId: string; count: number }>(
  cards: C[],
  boxItems: B[],
  deckItems: D[],
  masterByCode: Map<string, MergeMaster>,
): { cards: C[]; boxItems: B[]; deckItems: D[]; merged: { from: string; to: string; count: number }[] };
