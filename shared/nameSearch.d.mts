export declare function normName(s: string): string;
export declare function kanaSkeleton(normed: string): string;
export declare function scoreName(normed: string, skeleton: string, tokens: string[]): number;
export declare function queryTokens(query: string): string[];
export declare function searchByName<T extends { name: string }>(
  cards: T[],
  names: string[],
  skeletons: string[],
  query: string,
  limit?: number,
): T[];
