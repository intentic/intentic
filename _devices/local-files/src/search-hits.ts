import type { WorkspaceSearchGroup } from "@intentic/sandbox-contract/schemas/workspace/workspace-search";

// What both engines of a folder's search answer in (search.ts): ripgrep's (@intentic/text-search, the daemon's own) and
// the folder read here (search-read.ts), which keeps and cuts its lines as the other does.

// The bounds of one search: files looked at, matching lines kept, and the wall clock, read off `now`.
export interface SearchBounds {
    readonly scanned: number;
    readonly hits: number;
    readonly budgetMs: number;
    readonly now: () => number;
}
export const SEARCH_BOUNDS: SearchBounds = { scanned: 100_000, hits: 5_000, budgetMs: 15_000, now: Date.now };

// Which bound stopped a search before it had looked at everything.
export type Cut = `files` | `matches` | `time`;

// Every file's matching lines, best first, and the bound that stopped the search, if one did.
export interface Found {
    readonly groups: readonly WorkspaceSearchGroup[];
    readonly cut?: Cut | undefined;
}

// A file past this is data, not text anyone searches by hand.
export const MAX_TEXT_BYTES = 2 * 1024 * 1024;

// Most matching lines first, then by path: the order every page of one answer keeps.
export const byMatches = (a: WorkspaceSearchGroup, b: WorkspaceSearchGroup): number => b.score - a.score || (a.path < b.path ? -1 : 1);
