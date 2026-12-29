import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { isLockedWorkspacePath } from "@intentic/sandbox-contract/state/workspace-state";
import { parentDir } from "@intentic/ui/path";
import type { DesktopFolder } from "../../../app/environments/presence/desktopFolders";
import { explorerShows } from "../explorer/explorerFilter";

// WHICH FOLDERS A NEW TAB OFFERS of the sandbox this PC came with, and in what order: the ones the person pinned, the ones they
// open files out of again and again, then every other, for typing the name of one. Pure.

/** As many as are worth finding by name, the ones nearest the root first; the app keeps no more (its setup_link/folders.rs). */
const MOST = 400;
/** A new tab has room for a few, and the pinned ones come before them. */
const OFTEN = 4;
/** Files opened out of a folder before it is one gone to often. */
const OFTEN_FROM = 2;

// What a person made, and nothing of the tools': the files' own filters at their plainest, whatever this reader set theirs to.
const PLAIN = { showIgnored: false, hideTests: false, hideTechnical: true };
const isOffered = (entry: WorkspaceTreeEntry): boolean =>
    entry.type === `dir` && entry.link?.state === undefined && !isLockedWorkspacePath(entry.path) && explorerShows(entry, PLAIN);

/** Every folder there is to find, level by level. */
const foldersOf = (tree: readonly WorkspaceTreeEntry[]): readonly string[] => {
    const found: string[] = [];
    let level = tree.filter(isOffered);
    while (level.length > 0 && found.length < MOST) {
        found.push(...level.map(({ path }) => path));
        level = level.flatMap(({ children = [] }) => children.filter(isOffered));
    }
    return found;
};

/** Whether `path` is known to be gone: a folder not listed so far, like one that git ignores, may well be there. */
const isGone = (tree: readonly WorkspaceTreeEntry[], path: string): boolean => {
    let level: readonly WorkspaceTreeEntry[] | undefined = tree;
    let at = ``;
    for (const name of path.split(`/`)) {
        if (level === undefined) {
            return false;
        }
        at = at === `` ? name : `${at}/${name}`;
        const entry: WorkspaceTreeEntry | undefined = level.find((candidate) => candidate.path === at);
        if (entry?.type !== `dir`) {
            return true;
        }
        level = entry.children;
    }
    return false;
};

/** The folders of `files`, most files first, and of two alike the one used last. */
const mostUsed = (files: readonly string[]): readonly string[] => {
    const counts = new Map<string, number>();
    for (const folder of files.map(parentDir)) {
        counts.set(folder, (counts.get(folder) ?? 0) + 1);
    }
    return [...counts]
        .filter(([, count]) => count >= OFTEN_FROM)
        .toSorted(([, left], [, right]) => right - left)
        .map(([folder]) => folder);
};

export const offeredFolders = (
    tree: readonly WorkspaceTreeEntry[],
    { pinned, recent }: { readonly pinned: readonly string[]; /** The files opened last, the last one first. */ readonly recent: readonly string[] },
): readonly DesktopFolder[] => {
    const there = foldersOf(tree);
    const kept = pinned.filter((path) => !isGone(tree, path));
    const often = mostUsed(recent)
        .filter((path) => there.includes(path) && !kept.includes(path))
        .slice(0, OFTEN);
    const leads = new Set([...kept, ...often]);
    return [
        ...kept.map((path) => ({ path, pinned: true as const })),
        ...often.map((path) => ({ path, often: true as const })),
        ...there.filter((path) => !leads.has(path)).map((path) => ({ path })),
    ].slice(0, MOST);
};
