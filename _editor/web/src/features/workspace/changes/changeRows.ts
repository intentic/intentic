import type { GitChange, GitDiffSide } from "@intentic/sandbox-contract/schemas/git/git";

// A Changes row as the panel selects and acts on it, apart from ReviewPanel.vue so the pure parts are tested alone.

// List selection only, never a commit target — the index alone decides what Commit records. Keyed by
// repo+side+path as JSON, since a delimited string risks collision with an arbitrary repo or file name.
export interface Row {
    readonly repo: string;
    readonly side: GitDiffSide;
    readonly path: string;
}
export const rowKey = (row: Row): string => JSON.stringify([row.repo, row.side, row.path]);

// Distinct paths, in the order drawn: a file staged and edited again is two rows over one path.
export const distinctPaths = (rows: readonly Row[], label: (row: Row) => string): string[] => [...new Set(rows.map(label))];
export const workspacePath = (row: Row): string => (row.repo === `root` ? row.path : `${row.repo}/${row.path}`);

// An embedded repository's gitlink still in the index (GitHub issue #69): its edits are committed inside it, so no commit
// of the pointer clears its row and no discard reaches them. Stopping tracking it is the move offered, on its own glyph
// and in place of Discard; a stage or Commit all makes the same move. A deletion is that move already staged (Discard
// takes it back), and a conflict has only its resolution to offer.
export const stopsTracking = (side: GitDiffSide, change: Pick<GitChange, "repository" | "status">): boolean =>
    change.repository === `embedded` && change.status !== `deleted` && side !== `conflicted`;
