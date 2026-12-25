export declare function contentHash(str: string): string;
export interface SyncDecision {
  action: 'noop' | 'upload' | 'download' | 'conflict';
  reason: string;
  newer: 'local' | 'remote' | null;
}
export declare function decideSync(s: {
  localHash: string;
  localEmpty: boolean;
  localChangedAt?: number | null;
  remote: { hash: string; updatedAt: number } | null;
  base: { localHash: string; remoteHash: string; cleanupLocalHash?: string } | null;
}): SyncDecision;
export type DriveErrorKind = 'auth' | 'api-disabled' | 'scope' | 'rate' | 'quota' | 'not-found' | 'network' | 'server' | 'other';
export declare function describeDriveError(status: number, body: unknown): { kind: DriveErrorKind; message: string };
export declare function describeAuthError(type: string): string;
