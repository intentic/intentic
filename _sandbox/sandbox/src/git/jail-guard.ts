import { lstat, mkdir, readdir, writeFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { errnoCode, undefinedIfMissing } from "@intentic/base/errors";
import { REFERENCE_DIR } from "@intentic/workspace-ignore";
import { readRegularFile } from "../store/plain-files/regular-file.js";

/* WHAT A JAILED TURN CANNOT DO TO GIT (2026-12-20). The daemon runs git as root in every repository a jailed turn writes
   into: the Changes panel's status, checkpoints, version commits, landing, backups. Git trusts a repository's own control
   files. Its config names programs to run (fsmonitor, filters, diff and merge drivers, credential helpers), its hooks
   run, and `commondir`, a linked worktree's admin files and a checkout's `.git` pointer say where all of those are read
   from. Everything a jailed agent writes is root's on disk (its uid 1000 is the container's root outside), so git's
   ownership check cannot tell its writes from the owner's, and an fsmonitor it set ran as root on the next status.

   So the whole-workspace jail (turn-sandbox.ts) shows these read-only:
   - in each repository's git dir under /history/gits (and any `.git` directory in the checkout): `config`,
     `config.worktree`, `commondir`, `hooks`, and `worktrees` and `modules` whole, other checkouts' admin dirs and
     submodules' git dirs among them;
   - the admin dir of each linked worktree this checkout is stays writable (its HEAD, index and logs), its `commondir`,
     `gitdir` and `config.worktree` not;
   - every `.git` pointer in the checkout.
   It also pins every directory those sit in, and every directory on the way to a pointer, by binding it over itself: a
   directory holding a read-only file can still be renamed away and a crafted one put at its name (tried 2026-12-20). A
   git dir gets an empty `config.worktree` and a `commondir` of "." (the git dir itself, which git reads exactly as no
   commondir: status, commit, linked worktrees and gc tried) before the jail starts, since neither can be sealed where
   none exists and either, planted, redirects git. Objects, refs, HEAD and the index stay writable, so a jailed turn still
   commits, branches and stashes; it cannot change a repository's config (a remote, an upstream), add a worktree or
   install hooks.

   The daemon's own git also runs no hooks and no fsmonitor at all (@intentic/base/git GIT_SAFETY_ARGS), since a
   repository's hooks path often names a folder of the checkout. Not covered: a repository the turn creates while it runs
   (a clone, `git init`), whose control files are its own to write. The daemon's root git there is the open item
   workload/domain/agent-domain-rollout.ts names. */

export interface GuardMount {
    // A pin is a directory bound over itself, writable; a seal a file or directory bound over itself, read-only.
    readonly kind: "pin" | "seal";
    readonly source: string;
    readonly target: string;
}

export interface GitGuard {
    // Laid right after the checkout, before anything bound under it, so every later mount lands on the pinned directory.
    readonly checkout: readonly GuardMount[];
    // Laid right after the git dirs' own bind.
    readonly gits: readonly GuardMount[];
}

export const NO_GIT_GUARD: GitGuard = { checkout: [], gits: [] };

/** The bwrap arguments for a guard's mounts, in order. */
export const guardArgs = (mounts: readonly GuardMount[]): string[] =>
    mounts.flatMap((mount) => [mount.kind === "pin" ? "--bind" : "--ro-bind", mount.source, mount.target]);

type Kind = "file" | "directory" | "other";

// Never following a link: a link is something the jail could have planted, and binding over one binds its target.
const kindOf = async (path: string): Promise<Kind | undefined> => {
    const entry = await lstat(path).catch(undefinedIfMissing);
    if (entry === undefined) {
        return undefined;
    }
    return entry.isFile() ? "file" : entry.isDirectory() ? "directory" : "other";
};

// Written only where nothing is: an existing file, whatever it holds, is the repository's own.
const plant = async (path: string, content: string): Promise<void> => {
    try {
        await writeFile(path, content, { flag: "wx" });
    } catch (error) {
        if (errnoCode(error) !== "EEXIST") {
            throw error;
        }
    }
};

// A git dir's own files git reads as configuration or as a link elsewhere, each with what it gets where it is missing.
const GIT_DIR_FILES: readonly (readonly [string, string])[] = [
    ["config", ""],
    ["config.worktree", ""],
    ["commondir", ".\n"],
];
const GIT_DIR_SEALED_DIRS = ["hooks", "worktrees", "modules"];
const ADMIN_FILES = ["commondir", "gitdir", "config.worktree"];

const sealsOf = async (source: string, target: string, names: readonly string[], kind: Kind): Promise<GuardMount[]> => {
    const found = await Promise.all(names.map(async (name) => ((await kindOf(join(source, name))) === kind ? name : undefined)));
    return found.filter((name) => name !== undefined).map((name) => ({ kind: "seal", source: join(source, name), target: join(target, name) }));
};

// One main git dir: its missing files planted, then the dir pinned and its control files and other checkouts sealed.
const guardGitDir = async (source: string, target: string): Promise<GuardMount[]> => {
    await mkdir(join(source, "hooks"), { recursive: true });
    for (const [name, content] of GIT_DIR_FILES) {
        await plant(join(source, name), content);
    }
    return [
        { kind: "pin", source, target },
        ...(await sealsOf(source, target, GIT_DIR_FILES.map(([name]) => name), "file")),
        ...(await sealsOf(source, target, GIT_DIR_SEALED_DIRS, "directory")),
    ];
};

// A linked worktree's admin dir this checkout writes through: open again over its sealed `worktrees`, links sealed.
const guardAdminDir = async (admin: string): Promise<GuardMount[]> => {
    await plant(join(admin, "config.worktree"), "");
    return [{ kind: "pin", source: admin, target: admin }, ...(await sealsOf(admin, admin, ADMIN_FILES, "file"))];
};

// The admin dir a checkout's pointer leads to, when it is a linked worktree's under one of the git dirs guarded.
const adminDirOf = async (pointer: string, gits: string, guarded: ReadonlySet<string>): Promise<string | undefined> => {
    // a pointer that is a link or is gone names no admin dir to open again, so this checkout's own
    // stays sealed with the rest: its commits are refused, and nothing is opened.
    const read = await readRegularFile(pointer, { follow: false }).catch(() => undefined);
    const named = read?.bytes.toString("utf8").match(/^gitdir:\s*(.+)$/m)?.[1]?.trim();
    if (named === undefined || named === "") {
        return undefined;
    }
    const parts = relative(gits, resolve(join(pointer, ".."), named)).split(sep);
    const [entry, worktrees, name] = parts;
    if (parts.length !== 3 || entry === undefined || name === undefined || worktrees !== "worktrees" || !guarded.has(entry)) {
        return undefined;
    }
    const admin = join(gits, entry, "worktrees", name);
    return (await kindOf(admin)) === "directory" ? admin : undefined;
};

// Every directory on the way to each pointer below the checkout's root, shallowest first.
const ancestorsOf = (rels: readonly string[]): string[] => {
    const all = new Set<string>();
    for (const rel of rels.filter((candidate) => candidate !== "")) {
        const segments = rel.split("/");
        segments.forEach((_, index) => all.add(segments.slice(0, index + 1).join("/")));
    }
    return [...all].toSorted((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
};

interface GitGuardInput {
    // The repositories' git dirs (workspace/layout/git-dir-owners.ts gitsRoot).
    readonly gits: string;
    // The checkout as the daemon sees it, and where the jail shows it.
    readonly checkout: string;
    readonly root: string;
    // Every directory in the checkout holding a `.git` entry, root-relative (turn-sandbox.ts gitPointersIn).
    readonly pointers: readonly string[];
}

/** What a whole-workspace jail must pin and seal so its turn cannot steer the daemon's git, read from the host now. */
export const gitGuardOf = async (input: GitGuardInput): Promise<GitGuard> => {
    const entries = (await readdir(input.gits, { withFileTypes: true }).catch(undefinedIfMissing)) ?? [];
    const gitDirs = (
        await Promise.all(
            entries.filter((entry) => entry.isDirectory()).map(async (entry) => ((await kindOf(join(input.gits, entry.name, "HEAD"))) === "file" ? entry.name : undefined)),
        )
    ).filter((name) => name !== undefined);
    const guarded = new Set(gitDirs);
    // The shelf is bound again from the main checkout over an isolated one, and the daemon runs no git in it.
    const pointers = input.pointers.filter((rel) => rel !== REFERENCE_DIR && !rel.startsWith(`${REFERENCE_DIR}/`));
    const checkout: GuardMount[] = [];
    for (const rel of ancestorsOf(pointers)) {
        if ((await kindOf(join(input.checkout, rel))) === "directory") {
            checkout.push({ kind: "pin", source: join(input.checkout, rel), target: join(input.root, rel) });
        }
    }
    const admins = new Set<string>();
    for (const rel of pointers) {
        const source = join(input.checkout, rel, ".git");
        const target = join(input.root, rel, ".git");
        const kind = await kindOf(source);
        if (kind === "file") {
            checkout.push({ kind: "seal", source, target });
            const admin = await adminDirOf(source, input.gits, guarded);
            if (admin !== undefined) {
                admins.add(admin);
            }
        } else if (kind === "directory") {
            checkout.push(...(await guardGitDir(source, target)));
        }
    }
    const gits: GuardMount[] = [];
    for (const name of gitDirs) {
        // Made where there is none yet, since what is not there cannot be sealed: a submodule's git dir comes to it while a turn
        // runs (gitlinks/submodule-place.ts), and its config is as much one git reads.
        await mkdir(join(input.gits, name, "modules"), { recursive: true });
        gits.push(...(await guardGitDir(join(input.gits, name), join(input.gits, name))));
    }
    for (const admin of [...admins].toSorted()) {
        gits.push(...(await guardAdminDir(admin)));
    }
    return { checkout, gits };
};
