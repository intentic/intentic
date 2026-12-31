import { STATE_DIR } from "@intentic/constants";
import { SEARCHABLE_STATE_PATHS, WORKSPACE_STATE_FILES } from "@intentic/sandbox-contract/state/workspace-state";
import { ARTIFACTS_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";

// An allow-list over `.intentic`, not a deny-list: SEARCHABLE_STATE_PATHS is the versioned/authored slice a person or
// agent wrote; everything else is out of scope by construction, including anything added later.
const intenticTails = (paths: readonly string[]): string[] => paths.map((path) => path.slice(`${STATE_DIR}/`.length));
const ALLOWED_TAILS = intenticTails(SEARCHABLE_STATE_PATHS);

// Mirrors the table's prefix semantics: a dir tail keeps its slash and claims its subtree, a file tail is a prefix.
// Lets the walk descend toward a nested allowed dir rather than pruning at its parent.
const isAllowedTail = (tail: string): boolean =>
    ALLOWED_TAILS.some((allowed) => tail.startsWith(allowed) || allowed === `${tail}/` || allowed.startsWith(`${tail}/`));

// Matched at any depth: a workspace can contain checkouts that are themselves intentic workspaces. The searches'
// always-on floor; every found path is filtered through it, and `ignored` never lifts it. `artifacts` lets through the one
// folder of it that holds work rather than state, the root's own artifacts folder, for a person looking for a file there.
export const isStateDenied = (relPath: string, artifacts = false): boolean => {
    if (!relPath.includes(STATE_DIR)) {
        return false;
    }
    if (artifacts && relPath.startsWith(ARTIFACTS_DIR)) {
        return false;
    }
    const segments = relPath.split("/").filter((segment) => segment !== "");
    const index = segments.indexOf(STATE_DIR);
    if (index === -1) {
        return false;
    }
    const tail = segments.slice(index + 1).join("/");
    // The state dir itself descends; pruning here would hide the allowed slice along with the rest.
    return tail !== "" && !isAllowedTail(tail);
};

// rg prune from the same table: an optimization, not the authority; the post-filter above is the real gate.
const DENIED_GLOBS = intenticTails(WORKSPACE_STATE_FILES.map((file) => file.path))
    .filter((tail) => !isAllowedTail(tail.replace(/\/$/, "")))
    .map((tail) => `!**/${STATE_DIR}/${tail.replace(/\/$/, "")}`);

/** The prune for a walk, which leaves the artifacts folder in where the walk may enter it. */
export const deniedGlobs = (artifacts: boolean): readonly string[] =>
    artifacts ? DENIED_GLOBS.filter((glob) => !`${glob}/`.startsWith(`!**/${ARTIFACTS_DIR}`)) : DENIED_GLOBS;
