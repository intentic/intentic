import { join } from "node:path";
import { MAIN_MOUNT, PACKAGE_STORE, SHARED_STATE } from "../../workload/worktree-paths.js";
import type { IsolationPlan } from "./isolation.js";
import { OVERLAY_FS_NAME, overlayOptions } from "./layers/overlay-layers.js";

// An isolated turn's mount table: what the namespace mounts, in order, spelled as fstab(5) reads it, and the mount
// points it needs on disk first. Pure: isolation.ts prepares the disk and starts the holder that mounts it.
// Reference repos cloned only to be read against; workspace content, not repo content, so a worktree needs it mounted
// back in or hits ENOENT. Writable, as the main checkout's own: the guidance tells every turn to clone a codebase it
// studies into the shelf (agent/prompt/guidance.ts `refs`), and an unfenced turn's checkout is the whole workspace, so
// a clone made here lands on the one shared shelf. Until 2026-12-08 it was bound read-only, and every such clone failed
// with "Read-only file system" and was improvised under /tmp instead. A fenced turn's sandbox keeps its part of the
// shelf read-only (turn-sandbox.ts checkoutArgs).
export const SHELF = "refs";

// One line of the namespace's mount table, as fstab(5) spells it.
export interface MountEntry {
    readonly source: string;
    readonly target: string;
    readonly type: "none" | "overlay";
    readonly options: string;
}

// What the plan alone does not say: whether the main checkout has a reference shelf and a package store to bring back,
// and whether this kernel takes volatile overlays (overlayVolatileAvailable).
export interface MountFacts {
    readonly shelf: boolean;
    readonly store: boolean;
    readonly volatile: boolean;
}

// Where one mirror's overlay layer lives, outside the worktree; the fenced sandbox shares the convention.
export const layerDirOf = (plan: Pick<IsolationPlan, "overlays">, rel: string): string => join(plan.overlays, encodeURIComponent(rel));

const bind = (source: string, target: string, options = "bind"): MountEntry => ({ source, target, type: "none", options });

// A mirror's own overlay: the main checkout's copy below, this conversation's layer above.
export const mirrorEntry = (plan: IsolationPlan, rel: string, volatile: boolean): MountEntry => {
    const layer = layerDirOf(plan, rel);
    const options = overlayOptions(join(MAIN_MOUNT, rel), join(layer, "upper"), join(layer, "work"));
    return { source: OVERLAY_FS_NAME, target: join(plan.root, rel), type: "overlay", options: volatile ? `${options},volatile` : options };
};

/**
 * What an uncheckedout repository is covered by, in mount order: the main checkout's tree read-only over the hole the
 * root checkout has there, and, where its git dir lives outside that tree, the git dir read-only over itself. Without
 * the second a `git commit` or `git checkout -b` in the read-only tree would still follow its `.git` pointer and move
 * main's own HEAD and index.
 */
export const siblingTargets = (plan: Pick<IsolationPlan, "root">, repo: string, gitDir: string | undefined): readonly [string, ...string[]] => [
    join(plan.root, repo),
    ...(gitDir === undefined ? [] : [gitDir]),
];

const siblingEntries = (plan: IsolationPlan): MountEntry[] =>
    [...(plan.siblings ?? [])].flatMap(([repo, gitDir]) => {
        const [tree, ...guarded] = siblingTargets(plan, repo, gitDir);
        return [bind(join(MAIN_MOUNT, repo), tree, "bind,ro"), ...guarded.map((dir) => bind(dir, dir, "bind,ro"))];
    });

// The namespace's mounts, in the order they are made. Ordering is the whole argument: the root bound aside before the
// worktree shadows it, then shared state, the shelf and the package store from MAIN_MOUNT, then the repositories this
// conversation has no checkout of, then the mirrors over the main checkout's copies. Mounted by one `mount -a` (isolationScript); an entry it cannot mount fails the whole setup.
export const mountTable = (plan: IsolationPlan, facts: MountFacts): MountEntry[] => {
    const entries = [bind(plan.root, MAIN_MOUNT), bind(plan.worktree, plan.root)];
    for (const rel of SHARED_STATE) {
        entries.push(bind(join(MAIN_MOUNT, rel), join(plan.root, rel)));
    }
    // Most workspaces have neither; the table carries them only where the main checkout has them (MountFacts).
    if (facts.shelf) {
        entries.push(bind(join(MAIN_MOUNT, SHELF), join(plan.root, SHELF)));
    }
    if (facts.store) {
        entries.push(bind(join(MAIN_MOUNT, PACKAGE_STORE), join(plan.root, PACKAGE_STORE)));
    }
    entries.push(...siblingEntries(plan), ...plan.mirrors.map((rel) => mirrorEntry(plan, rel, facts.volatile)));
    return entries;
};

// fstab(5) separates fields by whitespace and reads octal escapes in each, so a path holding a space, tab, newline or
// backslash is spelled with them.
const fstabField = (value: string): string => value.replace(/[\\ \t\n]/gu, (char) => `\\${char.charCodeAt(0).toString(8).padStart(3, "0")}`);

export const fstabOf = (entries: readonly MountEntry[]): string =>
    `${entries.map((entry) => [fstabField(entry.source), fstabField(entry.target), entry.type, fstabField(entry.options), "0", "0"].join(" ")).join("\n")}\n`;

// The directories every mount in the table needs, named where the daemon sees them, so they exist before the holder
// starts and the holder spends its time mounting rather than spawning a mkdir per mount (the 157 mirrors of 2026-10-13
// were 314 spawns, each a fork and exec on a box already paging). Inside the namespace, `/work/<rel>` is the worktree's
// `<rel>` unless a bind from the main checkout lies over it: there the main checkout's copy is the mount point, and it
// already exists, since the walk found the mirror there.
export const mountPointsOf = (plan: IsolationPlan, facts: Pick<MountFacts, "shelf" | "store">): string[] => {
    const fromMain = [...SHARED_STATE, ...(facts.shelf ? [SHELF] : []), ...(facts.store ? [PACKAGE_STORE] : [])];
    const underMain = (rel: string): boolean => fromMain.some((prefix) => rel === prefix || rel.startsWith(`${prefix}/`));
    return [
        MAIN_MOUNT,
        ...SHARED_STATE.flatMap((rel) => [join(plan.root, rel), join(plan.worktree, rel)]),
        ...(facts.shelf ? [join(plan.worktree, SHELF)] : []),
        ...(facts.store ? [join(plan.worktree, PACKAGE_STORE)] : []),
        ...[...(plan.siblings?.keys() ?? [])].map((repo) => join(plan.worktree, repo)),
        ...plan.mirrors.filter((rel) => !underMain(rel)).map((rel) => join(plan.worktree, rel)),
    ];
};
