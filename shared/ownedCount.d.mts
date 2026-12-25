export declare function isOwnedCount(count: unknown): count is number;
export declare function nextOwnedCount(current: unknown, delta: number): number;
export declare function ownedWrite(count: unknown): { action: 'delete' } | { action: 'put'; count: number };
export declare function dropEmptyOwned<C extends { id: string; count?: unknown }, B extends { cardId: string }>(
  cards: C[],
  boxItems: B[] | undefined,
): { cards: C[]; boxItems: B[] | undefined; removedIds: string[] };
