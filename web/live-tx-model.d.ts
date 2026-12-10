export function txKey(userId: unknown): string;
export function readTxOpen(storage: Pick<Storage, "getItem"> | null | undefined, userId: unknown, wide: boolean): boolean;
export function writeTxOpen(storage: Pick<Storage, "setItem"> | null | undefined, userId: unknown, open: boolean): void;
