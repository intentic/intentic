import { join } from "node:path";
import type { GitRunner } from "@intentic/base/git";
import { chunkPaths } from "../../../git/changes/changes-index.js";
import { headSha } from "../../../git/changes/changes.js";
import { readTreeOnCopy } from "../../../git/git.js";
import { ROOT_REPO } from "../../../workspace/layout/repo-discovery.js";
import { opt } from "../../../opt.js";
import { applies, changesByPath, changesNamedIn, type DeltaChange, deltaChanges, refusal } from "./apply-refusal.js";
import { classifyDelta, type DeltaReport, unwrittenReasons } from "./classify-delta.js";
import type { PatchPart } from "./land-patch.js";
import { commitIndex, mergeTree } from "./three-way.js";

// WHAT A TREE MAKES OF A DELTA (2026-12-30), the one reading a land's gate, a measure and the standing probe share. `git
// apply` places a change by the lines around it, and text that repeats itself (tests in a row, rows of a table) offers the
// same lines twice. A child's test the tree already held applied again and was written a second time; the repair that took
// the copy out un-applied, a third copy fitting as well, and read as landed with nothing written; an edit could go into
// the changed block's twin. So git's answer is taken only for a file the tree holds as the delta's base or tip has it.
// Any other is merged from that base by content: a merge that leaves the tree's copy as it is was there already, one that
// changes it is what goes in, and one that clashes is a conflict, whatever the patch would have fitted.

export interface DeltaReading {
    readonly blocked: DeltaReport["blocked"];
    // How many changes go in, a refused delta's included.
    readonly clean: number;
    // What a land writes of a delta nothing blocks; empty where the tree holds all of it already.
    readonly parts: readonly PatchPart<DeltaChange>[];
    // The delta's own patch goes in as it is.
    readonly whole?: true;
    readonly ignoredOnly?: true;
}

type OnPaths = (change: DeltaChange) => boolean;
const anyOf =
    (paths: ReadonlySet<string>): OnPaths =>
    (change) =>
        change.paths.some((path) => paths.has(path));

const differing = async (main: string, one: string, other: string, git: GitRunner): Promise<OnPaths> =>
    anyOf(new Set((await git(main, ["diff", "--name-only", "--no-renames", "-z", one, other])).stdout.split("\0")));

// The daemon's git leaves modes alone (core.fileMode=false); here a script made executable is a change like any other.
const MODES = ["-c", "core.fileMode=true"];

// Whether the tree has any of these changes' files otherwise than `commit` does, off git's own record of the tree: most
// deltas need no more than this one read, taken with the repo's lock held. A file git does not track reads as otherwise.
const anyUnlike = async (main: string, commit: string, files: readonly DeltaChange[], git: GitRunner): Promise<boolean> => {
    for (const paths of chunkPaths(files.flatMap((change) => change.paths))) {
        if ((await git(main, ["--no-optional-locks", ...MODES, "diff", "--name-only", "--no-renames", "-z", commit, "--", ...paths])).stdout !== "") {
            return true;
        }
    }
    return false;
};

// The tree's HEAD with its own copy of these changes' files, as a commit: read off the files, so what it has not staged or
// tracked counts too.
const standingAs = async (main: string, files: readonly DeltaChange[], index: string, git: GitRunner): Promise<string> => {
    const env = { GIT_INDEX_FILE: index };
    const head = await headSha(main, git);
    await (head === undefined ? git(main, ["read-tree", "--empty"], env) : readTreeOnCopy(git, main, head, env));
    for (const paths of chunkPaths(files.flatMap((change) => change.paths))) {
        await git(main, [...MODES, "update-index", "--add", "--remove", "--replace", "--", ...paths], env);
    }
    return commitIndex(main, env, head, git);
};

// A submodule's pointer is there once its checkout stands on it. Root's nested repositories land as themselves, so a
// pointer to one is never root's to write.
const pointerStands = async (main: string, repo: string, { path, pointer }: DeltaChange, git: GitRunner): Promise<boolean> =>
    pointer !== undefined && (repo === ROOT_REPO || (await headSha(join(main, path), git).catch(() => undefined)) === pointer);

// What a merge can settle. A new file is there only when it is the tip's exactly, which the patch does say.
const isEdit = (change: DeltaChange): boolean => !change.added && change.pointer === undefined;

interface Settled {
    readonly parts: readonly PatchPart<DeltaChange>[];
    readonly clashing: readonly DeltaChange[];
}

// The changes a patch applies (`clean`) or un-applies (`there`), settled by content.
const settle = async (main: string, from: string, tip: string, { clean, there }: Pick<DeltaReport, "clean" | "there">, index: string, repo: string, git: GitRunner): Promise<Settled> => {
    const standing = new Set<DeltaChange>();
    for (const change of clean) {
        if (await pointerStands(main, repo, change, git)) {
            standing.add(change);
        }
    }
    const outstanding = clean.filter((change) => !standing.has(change));
    const applying = outstanding.filter(isEdit);
    const held = there.filter(isEdit);
    if (!(await anyUnlike(main, from, applying, git)) && !(await anyUnlike(main, tip, held, git))) {
        return { parts: [{ from, tip, changes: outstanding }], clashing: [] };
    }
    const files = [...applying, ...held];
    const ours = await standingAs(main, files, index, git);
    const [moved, short] = [await differing(main, from, ours, git), await differing(main, tip, ours, git)];
    const plain: PatchPart<DeltaChange> = { from, tip, changes: outstanding.filter((change) => !isEdit(change) || !moved(change)) };
    const unsettled = files.filter((change) => moved(change) && short(change));
    if (unsettled.length === 0) {
        return { parts: [plain], clashing: [] };
    }
    const merged = await mergeTree(main, from, ours, tip, git);
    const clashes = anyOf(new Set(merged.conflicted));
    const changed = await differing(main, ours, merged.result, git);
    const fits = new Set(applying);
    return {
        parts: [plain, { from: ours, tip: merged.result, changes: unsettled.filter((change) => !clashes(change) && changed(change)) }],
        // One that un-applies keeps git's word over a merge that cannot place it: every line it adds is there.
        clashing: unsettled.filter((change) => clashes(change) && fits.has(change)),
    };
};

// What git makes of the delta's changes.
const reportOf = async (main: string, from: string, tip: string, patchPath: string, patchDir: string, repo: string, git: GitRunner): Promise<DeltaReport & { readonly applies: boolean }> => {
    const refused = await refusal(main, patchPath, "forward", git);
    if (refused === undefined) {
        return { applies: true, blocked: [], clean: await deltaChanges(main, from, tip, git), there: [] };
    }
    if (!(await applies(main, patchPath, "reverse", git))) {
        return { applies: false, ...(await classifyDelta(main, from, tip, patchDir, repo, refused, git)) };
    }
    // All of it un-applies, so none of it is blocked, however many files that is (classifyDelta stops at a ceiling).
    const changes = await deltaChanges(main, from, tip, git);
    const named = changesNamedIn(refused, changesByPath(changes));
    return named.size === 0
        ? { applies: false, blocked: [], clean: [], there: changes }
        : { applies: false, blocked: [], clean: changes.filter((change) => !named.has(change)), there: [...named] };
};

/** What `from`..`tip` comes to in `main`'s tree, read-only. `patchPath` is its whole patch, `patchDir` scratch space. */
export const readDelta = async (main: string, from: string, tip: string, patchPath: string, patchDir: string, repo: string, git: GitRunner): Promise<DeltaReading> => {
    const report = await reportOf(main, from, tip, patchPath, patchDir, repo, git);
    if (report.blocked.length > 0) {
        return { blocked: report.blocked, clean: report.clean.length, parts: [] };
    }
    const settled = await settle(main, from, tip, report, join(patchDir, `${encodeURIComponent(repo)}.standing.index`), repo, git);
    const parts = settled.parts.filter(({ changes }) => changes.length > 0);
    const clean = parts.reduce((count, { changes }) => count + changes.length, 0);
    if (settled.clashing.length > 0) {
        return { blocked: await unwrittenReasons(main, settled.clashing, git), clean, parts: [] };
    }
    const whole = report.applies && parts[0]?.from === from && parts[0].changes.length === report.clean.length;
    return { blocked: [], clean, parts, ...opt("whole", whole || undefined), ...opt("ignoredOnly", report.ignoredOnly) };
};
