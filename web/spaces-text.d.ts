export const SPACES_TEXT: Record<"en" | "nb", Record<string, string>>;
export function spacesLang(): "en" | "nb";
export function tr(key: string, vars?: Record<string, string | number>, lang?: string): string;
export function brandsFor(workspace: string): string[];
