export type SortablePostit = { due: string | null; position?: number; created_at?: string };
export function sortPostits<T extends SortablePostit>(list: T[]): T[];
export function splitPostits<T extends SortablePostit>(list: T[], max: number, expanded: boolean): { shown: T[]; hidden: number };
