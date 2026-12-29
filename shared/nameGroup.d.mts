export interface NameGroupIndex<T extends { id: string; name: string }> {
  byKey: Map<string, T[]>;
  displayOf: Map<string, string>;
}
export declare function nameKey(name: string): string;
export declare function buildNameIndex<T extends { id: string; name: string }>(cards: T[]): NameGroupIndex<T>;
export declare function groupCardsByName<T extends { id: string; name: string }>(
  index: NameGroupIndex<T>,
  cards: T[],
  maxGroups?: number,
): { name: string; cards: T[]; first: Set<string> }[];
