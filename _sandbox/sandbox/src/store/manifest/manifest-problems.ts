import { relative, sep } from "node:path";
import { HISTORY_ROOT } from "@intentic/constants";
import { isInside } from "@intentic/base/contained";
import { isNewer } from "@intentic/sandbox-contract/state/versions";
import { isReportedManifest } from "@intentic/sandbox-contract/state/workspace-state";
import type { ManifestProblem, ManifestProblemReport } from "@intentic/sandbox-contract/schemas/system";
import { version } from "../../version.js";
import { newestRunVersion } from "../newest-run.js";

// Records what a manifest read under `<workspace>/.intentic/` could not parse or validate, so a browser can show it
// instead of the daemon failing silently (all-defaults, a dropped key, a skipped entry). Replaced per file on every
// read, so fixing the file clears the notice on its own.

// Re-exported from the contract, not redeclared: these are wire types the browser renders, documented there.
export type { ManifestProblem, ManifestProblemReport };

// Keyed by the file's absolute path, as jsonFile holds it; made workspace-relative on the way out.
const byPath = new Map<string, readonly ManifestProblem[]>();

// What was wrong with a whole file when this process opened it, which no later read of its contents clears: the
// conversation database found missing or damaged at boot, and what was done about it, or a stored file this build could
// not convert as it started (store/evolution/state-convergence.ts). Kept for the process's life, since the file this
// build now reads is a different one from the file that was wrong, or reads the same way until another build runs.
// Recorded only for what the owner must hear about, so reported whatever the file, unlike what reads record.
const standing = new Map<string, readonly ManifestProblem[]>();

// Called on every manifest read, healthy or not; always calling is what makes the registry self-clearing, since a
// healthy read erases the previous complaint.
export const recordManifestProblems = (path: string, problems: readonly ManifestProblem[]): void => {
    if (problems.length === 0) {
        byPath.delete(path);
        return;
    }
    byPath.set(path, problems);
};

// Reported ahead of whatever the file's reads record, and replaced by none of them.
export const recordStandingProblem = (path: string, problem: ManifestProblem): void => {
    standing.set(path, [...(standing.get(path) ?? []), problem]);
};

// Manifests with a problem a person can act on, sorted by path for a stable poll; what reads record is indiscriminate,
// and its audience filter (isReportedManifest) happens in reportedProblems below, where the path is workspace-relative.
// A schema rejection looks identical whether hand-mangled or written by a newer, rolled-back build. If the workspace's
// stamp says newer, the report says so instead of implying damage; nothing reads the file differently.
export const withSkewHint = (problems: readonly ManifestProblem[], running: string, newest: string | undefined): ManifestProblem[] =>
    problems.map((problem) => {
        if (newest === undefined || !isNewer(newest, running)) {
            return problem;
        }
        // Matched by reason (readDocument names it), never by the wording of `detail`.
        if (problem.kind === "unreadable" && problem.reason === "rejected") {
            return {
                ...problem,
                detail: `it was written by intentic ${newest}, newer than this sandbox (${running})`,
                // The file is probably fine; editing it to match an older build is how a good config breaks by hand.
                fix: `Update the sandbox — the file itself is probably fine.`,
            };
        }
        if (problem.kind === "unknownKey") {
            // A key a newer build added, kept on every write since passthrough (passthrough.ts): not a typo to correct,
            // so no "did you mean" guess, which would invite renaming it into something this build reads wrongly.
            return {
                kind: problem.kind,
                detail: problem.detail,
                fix: `Probably from intentic ${newest}, newer than this sandbox (${running}): it is kept as it is, and read again once you update.`,
            };
        }
        return problem;
    });

// How a report names a file: workspace-relative, or, for one on the daemon's volume, the absolute path it has there
// (`/history/conversations.db`) whatever root this daemon was started with; one on neither (an AI provider's home moved
// off the workspace) by its absolute path.
const reportedPath = (root: string, historyRoot: string | undefined, path: string): string => {
    if (historyRoot !== undefined && path.startsWith(`${historyRoot}${sep}`)) {
        return `${HISTORY_ROOT}/${relative(historyRoot, path).split(sep).join("/")}`;
    }
    return isInside(root, path) ? relative(root, path) : path;
};

// One file's problems: its standing ones first, then what its last read recorded, which only the files the contract
// lists are reported for. A conversion that failed when this build started fails the same way on every read, so a read
// saying so again is left out.
const reportedProblems = (path: string, rel: string): ManifestProblem[] => {
    const held = standing.get(path) ?? [];
    if (!isReportedManifest(rel)) {
        return [...held];
    }
    const convertFailed = held.some((problem) => problem.reason === "conversion-failed");
    return [...held, ...(byPath.get(path) ?? []).filter((problem) => !(convertFailed && problem.reason === "conversion-failed"))];
};

export const manifestProblems = (root: string, historyRoot?: string): ManifestProblemReport[] =>
    [...new Set([...standing.keys(), ...byPath.keys()])]
        .map((path) => {
            const rel = reportedPath(root, historyRoot, path);
            return { rel, problems: reportedProblems(path, rel) };
        })
        .filter(({ problems }) => problems.length > 0)
        // Copied on the way out, never by reference, since this is the registry's own array.
        .map(({ rel, problems }) => ({ path: rel, problems: withSkewHint(problems, version, newestRunVersion()) }))
        .toSorted((a, b) => a.path.localeCompare(b.path));

// What the last read of one file recorded, whether or not the file is one the browser is shown.
export const recordedProblems = (path: string): readonly ManifestProblem[] => byPath.get(path) ?? [];

// Test seam: resets the module-level registry between suites.
export const clearManifestProblems = (): void => {
    byPath.clear();
    standing.clear();
};
