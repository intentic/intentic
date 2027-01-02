import { lstat, readdir, rm } from "node:fs/promises";
import { errorMessage } from "@intentic/base/errors";
import { join, posix } from "node:path";
import type { Log } from "@intentic/local-agent";
import { clearableOnDevice, type DeviceConflict } from "@intentic/sandbox-contract/schemas/devices";
import type { SandboxEndpoint } from "../endpoint.js";
import { isBuiltInIgnore } from "../ssh.js";

// BUILD OUTPUT IS NOT A CONFLICT. Two-way-safe exists to stop one person's edit overwriting another's, and for that it
// is right; but the standoff it produces most often on a workspace has no two sides at all. An agent moves or deletes a
// package directory in the sandbox. This device still holds `node_modules`, `dist`, `.turbo` and `.cache` inside it —
// content the session is told to ignore, which Mutagen therefore scans as `untracked` and refuses to destroy along with
// the directory, because it cannot know whether anyone wanted it. So the deletion never lands, the conflict stands, and
// a monorepo where every package carries three ignored directories produces one of these per directory an agent moves.
//
// The sweep checks whole directories on disk before replacing a session. Cleanup for an existing conflict can use
// Mutagen's list of blockers to remove individual build outputs and leave the deletion to the live session.

// Mutagen's ignore syntax is broader than what this agent writes. Only the two spellings it actually uses are
// understood: a bare name, matching that segment at any depth, and a `/`-anchored name, matching only at the sync root.
// Anything else matches NOTHING, so a pattern this matcher was never taught can only leave residue standing — never
// widen what gets deleted.
const PLAIN_PATTERN = /^[^/*?[\]!\\]+$/;

// A REPOSITORY IS NOT BUILD OUTPUT, however the session's patterns classify it. `.git` is ignored here exactly as
// `node_modules` is, so a husk check reading those patterns would call a clone's directory empty and remove it —
// and no build puts a repository back. Checked by name at every level rather than by descending into it, so the
// walk still prunes there and costs nothing.
const REPOSITORY = ".git";

// SECRETS ARE NOT BUILD OUTPUT EITHER, though the session ignores them too: they stay off the wire because they are
// private (ssh.ts IGNORES: `.env`, `.env.local`, the credential files), not because a build writes them again. A folder
// holding one is never residue, so the patterns that name them are not taught here, whichever build made the session.
const isPrivateName = (name: string): boolean => name.startsWith(".env") || name === ".secrets.json" || name === "claude.json";

// WHAT A REPOSITORY ASKED NOT TO SYNC IS NOT BUILD OUTPUT EITHER (repo-ignores.ts): a `/runs` someone left out holds
// recordings no build makes again, so only this agent's own patterns are taught here, whatever the session carries.
export const ignoreMatcher = (patterns: readonly string[]): ((path: string) => boolean) => {
    const anywhere = new Set<string>();
    const atRoot = new Set<string>();
    for (const pattern of patterns.filter((candidate) => isBuiltInIgnore(candidate) && !isPrivateName(candidate.replace(/^\//, "")))) {
        if (PLAIN_PATTERN.test(pattern)) {
            anywhere.add(pattern);
        } else if (pattern.startsWith("/") && PLAIN_PATTERN.test(pattern.slice(1))) {
            atRoot.add(pattern.slice(1));
        }
    }
    return (path: string): boolean => {
        const firstSlash = path.indexOf("/");
        if (firstSlash === -1) {
            return anywhere.has(path) || atRoot.has(path);
        }
        let start = 0;
        for (;;) {
            const slash = path.indexOf("/", start);
            const segment = slash === -1 ? path.slice(start) : path.slice(start, slash);
            if (anywhere.has(segment)) {
                return true;
            }
            if (slash === -1) {
                return false;
            }
            start = slash + 1;
        }
    };
};

// A path this module will join onto the sync root and delete: relative, forward-slashed, no traversal, no backslash
// (which `split("/")` would carry a whole second segment past), no NUL. Mutagen spells its conflict roots exactly this
// way, so anything else is a path this agent does not recognise and leaves standing.
export const isSafeRelativePath = (path: string): boolean => {
    const len = path.length;
    if (len === 0 || path.charCodeAt(0) === 47) {
        return false;
    }
    let segStart = 0;
    for (let i = 0; i <= len; i += 1) {
        const code = i === len ? 47 : path.charCodeAt(i);
        if (code === 92 || code === 0) {
            return false;
        }
        if (code === 47) {
            const segLen = i - segStart;
            if (segLen === 0) {
                return false;
            }
            if (segLen === 1 && path.charCodeAt(segStart) === 46) {
                return false;
            }
            if (segLen === 2 && path.charCodeAt(segStart) === 46 && path.charCodeAt(segStart + 1) === 46) {
                return false;
            }
            segStart = i + 1;
        }
    }
    return true;
};

// Stricter, for the one place a path reaches a REMOTE shell: ssh joins its arguments into a command string the far side
// re-parses, so only paths that survive that unchanged are ever asked about. A folder with a space in its name is left
// out of the sweep rather than mangled into a different path.
export const isShellSafePath = (path: string): boolean => isSafeRelativePath(path) && /^[A-Za-z0-9._][A-Za-z0-9._/-]*$/.test(path);

// Whether `path` holds only ignored content (empty counts, unreadable or `.git` never does); `found` gets the outermost husks inside it.
export const isDerivedHusk = async (root: string, path: string, ignored: (path: string) => boolean, found: string[] = []): Promise<boolean> => {
    const entries = await readdir(join(root, path), { withFileTypes: true }).catch(() => undefined);
    if (entries === undefined) {
        return false;
    }
    let husk = true;
    const nested: string[] = [];
    for (const entry of entries) {
        const child = posix.join(path, entry.name);
        if (entry.name !== REPOSITORY && ignored(child)) {
            continue;
        }
        // depth-first by design; the walk prunes at every ignore match
        if (entry.name !== REPOSITORY && entry.isDirectory() && (await isDerivedHusk(root, child, ignored, found))) {
            nested.push(child);
        } else {
            husk = false;
        }
    }
    if (!husk) {
        found.push(...nested);
    }
    return husk;
};

// The outermost husks under the sync root, never the root itself: this sweeps inside a folder, it does not empty one.
export const findDerivedHusks = async (root: string, ignored: (path: string) => boolean): Promise<string[]> => {
    const found: string[] = [];
    await isDerivedHusk(root, "", ignored, found);
    return found;
};

export interface ResidueExec {
    /** stdout, or undefined when the command failed — which must never be read as "the sandbox does not have it". */
    readonly run: (command: string, args: readonly string[]) => Promise<string | undefined>;
}

// `$0` is the placeholder a shell needs before positional arguments; `$1` is the sync root, and the rest are the paths.
// Over ssh it is quoted here rather than by a helper, because ssh joins its argv into one string that the far side
// re-parses: these quotes are what survive that. No single quote appears inside, which is what makes the wrapping pair
// safe. `docker exec` hands its argv straight to the program, so there the script goes in as it is.
const ABSENT_SCRIPT = `d=$1; shift; for p in "$@"; do [ -e "$d/$p" ] || printf "%s\\n" "$p"; done`;
const ABSENT_PROBE = `'${ABSENT_SCRIPT}'`;

// The probe's command line for the way the pairing reaches its sandbox (endpoint.ts).
export const absentProbeArgv = (
    remote: SandboxEndpoint,
    remoteDir: string,
    askable: readonly string[],
): { readonly command: string; readonly args: readonly string[] } =>
    remote.kind === "ssh"
        ? { command: "ssh", args: ["-o", "BatchMode=yes", remote.alias, "sh", "-c", ABSENT_PROBE, "_", remoteDir, ...askable] }
        : { command: "docker", args: ["exec", remote.container, "sh", "-c", ABSENT_SCRIPT, "_", remoteDir, ...askable] };

// Which of these paths the sandbox does NOT have, while their parent directory still exists there. Both halves matter:
// absence alone would sweep a whole tree against a sandbox that is mid-rebuild with an empty /work, whereas a parent
// that is still present says the directory really was removed from somewhere that remains. One call, and undefined when
// it failed — a sandbox that did not answer must remove nothing.
export const absentInSandbox = async (
    exec: ResidueExec,
    remote: SandboxEndpoint,
    remoteDir: string,
    paths: readonly string[],
): Promise<ReadonlySet<string> | undefined> => {
    const askable = paths.filter(isShellSafePath);
    if (askable.length === 0) {
        return new Set();
    }
    const probe = absentProbeArgv(remote, remoteDir, askable);
    const out = await exec.run(probe.command, probe.args);
    if (out === undefined) {
        return undefined;
    }
    return new Set(
        out
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line !== ""),
    );
};

// The sync root for a root-level path, which is never asked about: it exists whenever ssh answered at all.
const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));

// Residue the sandbox has no counterpart for: gone there, present here, and holding nothing but ignored content.
// `undefined` from the probe means the sandbox was not asked successfully, and nothing is swept.
export const sweepableHusks = (husks: readonly string[], absent: ReadonlySet<string> | undefined): string[] =>
    absent === undefined ? [] : husks.filter((path) => absent.has(path) && !absent.has(parentOf(path)));

// `recursive` because a husk is a tree of ignored directories; `force` so a race that already removed it counts as done
// rather than as a failure that leaves the session wedged.
const removeResidue = async (root: string, path: string): Promise<boolean> =>
    await rm(join(root, path), { recursive: true, force: true }).then(
        () => true,
        () => false,
    );

export interface ResidueOutcome {
    /** Paths removed from this device, each already logged by name. */
    readonly removed: readonly string[];
    /** Conflicts cleanup could not clear. */
    readonly standing: number;
}

// What the heal reads of a conflict: the row a report shows, and, when ALL this device's side did there was hold content
// the session ignores, every such path Mutagen named (mutagen.ts untrackedOf). Never put in a report.
export interface HealConflict extends DeviceConflict {
    readonly untracked?: readonly string[];
}

// Mutagen lists the ignored entries keeping the deletion back. The directory can still hold synced files until
// Mutagen is able to apply that deletion. Only the reported build-output entries are ours to remove.
export const buildOutputBlockers = (
    root: string,
    untracked: readonly string[] | undefined,
    ignored: (path: string) => boolean,
): readonly string[] | undefined => {
    if (!isSafeRelativePath(root) || untracked === undefined || untracked.length === 0) {
        return undefined;
    }
    return untracked.every(
        (path) =>
            isSafeRelativePath(path) &&
            path.startsWith(`${root}/`) &&
            !path.split("/").includes(REPOSITORY) &&
            ignored(path) &&
            !ignored(parentOf(path)),
    )
        ? untracked
        : undefined;
};

const removeBuildOutput = async (root: string, path: string, log: Log): Promise<boolean> => {
    try {
        let parent = root;
        for (const segment of path.split("/").slice(0, -1)) {
            parent = join(parent, segment);
            // A parent may have been replaced with a link since Mutagen scanned it.
            if (!(await lstat(parent)).isDirectory()) {
                log(`  ${path}: expected a directory at ${parent}`);
                return false;
            }
        }
    } catch (error) {
        log(`  ${path}: could not verify its parent directory (${errorMessage(error)})`);
        return false;
    }
    if (!(await removeResidue(root, path))) {
        log(`  ${path}: could not clear build output`);
        return false;
    }
    return true;
};

const clearBuildOutput = async (root: string, directory: string, paths: readonly string[], log: Log): Promise<string[]> => {
    const removed: string[] = [];
    for (const path of paths) {
        if (await removeBuildOutput(root, path, log)) {
            removed.push(path);
        }
    }
    if (removed.length > 0) {
        log(`  ${directory}: cleared build output blocking the sandbox's deletion (${removed.join(", ")})`);
    }
    return removed;
};

// THE GIT BRIDGE'S CLONES in a workspace pairing's folder (bridge/git-bridge.ts), by repository id relative to the sync
// root. Absent where nothing in the folder is the bridge's: a project pairing's folder is the owner's own repository.
export interface BridgeClones {
    // Whether the clone is plainly the bridge's and holds nothing the sandbox did not have.
    readonly retirable: (repo: string) => Promise<boolean>;
    // Its `.git` out of the folder and into this agent's trash; answers where it went.
    readonly retire: (repo: string) => Promise<string>;
}

// A REPOSITORY THE SANDBOX DELETED (2026-11-30). The bridge keeps a clone in every repository folder, file sync ignores
// `.git`, and so Mutagen scans the clone as untracked and holds the WHOLE deletion back as a conflict: every file of the
// repo stays on this device, and nothing settles it. A session made from scratch afterwards (a release's new rules)
// has no record of the deletion and copies the repo back into /work, which is how a starter `site/` an owner deleted
// kept coming back after updates. The clone is this agent's own doing, though, like a build's `node_modules`: so where
// a repository folder (or a folder holding repository folders) is gone from the sandbox and all this device holds there
// besides its synced files is bridge clones and build output, those go: each clone only once the bridge says it holds
// nothing the sandbox did not have, and into the trash rather than deleted. The synced files stay for Mutagen, which
// deletes them only as it still finds them, unmodified since the two ends last agreed: an edit made here keeps them.
// Undefined when the conflict is not that shape, which leaves it to a person.
const deletedRepoBlockers = (
    conflict: HealConflict,
    ignored: (path: string) => boolean,
): { readonly clones: readonly string[]; readonly derived: readonly string[] } | undefined => {
    const { path: root, untracked } = conflict;
    if (conflict.sandbox !== "deleted" || !isSafeRelativePath(root) || untracked === undefined) {
        return undefined;
    }
    const clones: string[] = [];
    const derived: string[] = [];
    for (const path of untracked) {
        if (!isSafeRelativePath(path) || !(path === root || path.startsWith(`${root}/`))) {
            return undefined;
        }
        const segments = path.split("/");
        const repository = segments.indexOf(REPOSITORY);
        if (repository === segments.length - 1 && repository > 0) {
            clones.push(segments.slice(0, -1).join("/"));
        } else if (repository === -1 && ignored(path)) {
            derived.push(path);
        } else {
            return undefined;
        }
    }
    return clones.length === 0 ? undefined : { clones, derived };
};

// The blockers of one deleted repository gone, all or nothing as far as this agent can tell beforehand: every clone is
// asked first, and none moves unless all may. Answers what went, each named in the log; empty when nothing did.
const retireDeletedRepo = async (
    root: string,
    blockers: { readonly clones: readonly string[]; readonly derived: readonly string[] },
    clones: BridgeClones,
    log: Log,
): Promise<string[]> => {
    for (const repo of blockers.clones) {
        // asked one at a time, as the bridge runs its git
        if (!(await clones.retirable(repo))) {
            return [];
        }
    }
    const gone: string[] = [];
    for (const repo of blockers.clones) {
        try {
            // sequenced so a failure names one repository
            const where = await clones.retire(repo);
            gone.push(posix.join(repo, REPOSITORY));
            log(
                `  ${repo}: the sandbox deleted it, and the git bridge's clone here was all that held that deletion back on this device; it held nothing the sandbox did not have, so its history went to ${where} and file sync can remove the rest`,
            );
        } catch (error) {
            log(
                `  ${repo}: the sandbox deleted it, but the git bridge's clone here could not be moved out of the way (${errorMessage(error)}); left as it is`,
            );
            return gone;
        }
    }
    for (const path of blockers.derived) {
        // sequenced so a failure names one path
        if (await removeResidue(root, path)) {
            gone.push(path);
        }
    }
    return gone;
};

// Remove the build output and bridge clones that Mutagen reports as blockers. Mutagen applies the deletion itself.
export const clearConflictResidue = async (args: {
    readonly root: string;
    readonly conflicts: readonly HealConflict[];
    readonly ignores: readonly string[];
    readonly log: Log;
    readonly clones?: BridgeClones | undefined;
}): Promise<ResidueOutcome> => {
    const { root, clones, log } = args;
    const ignored = ignoreMatcher(args.ignores);
    const removed: string[] = [];
    let standing = 0;
    for (const conflict of args.conflicts) {
        if (clearableOnDevice(conflict)) {
            const paths = buildOutputBlockers(conflict.path, conflict.untracked, ignored) ?? [];
            const gone = await clearBuildOutput(root, conflict.path, paths, log);
            removed.push(...gone);
            standing += gone.length === 0 || gone.length < paths.length ? 1 : 0;
            continue;
        }
        const blockers = clones === undefined ? undefined : deletedRepoBlockers(conflict, ignored);
        const retired = blockers === undefined || clones === undefined ? [] : await retireDeletedRepo(root, blockers, clones, log);
        removed.push(...retired);
        standing += retired.length === 0 ? 1 : 0;
    }
    return { removed, standing };
};

// THE SWEEP. The same removal, found by walking rather than by waiting for Mutagen to flag it. Run where a session is
// about to be created from nothing, since residue that is merely sitting there — never yet conflicted — is what a fresh
// session with no history to compare against propagates BACK to the sandbox as empty directories.
export const sweepDerivedResidue = async (args: {
    readonly exec: ResidueExec;
    readonly root: string;
    readonly remote: SandboxEndpoint;
    readonly remoteDir: string;
    readonly ignores: readonly string[];
    readonly log: Log;
}): Promise<readonly string[]> => {
    const ignored = ignoreMatcher(args.ignores);
    const husks = await findDerivedHusks(args.root, ignored);
    if (husks.length === 0) {
        return [];
    }
    const absent = await absentInSandbox(
        args.exec,
        args.remote,
        args.remoteDir,
        [...husks, ...husks.map(parentOf)].filter((path) => path !== ""),
    );
    const sweepable = sweepableHusks(husks, absent);
    const removed: string[] = [];
    for (const path of sweepable) {
        // sequenced so a failure names one path
        if (await removeResidue(args.root, path)) {
            removed.push(path);
        }
    }
    if (removed.length > 0) {
        args.log(
            `  swept ${removed.length} director${removed.length === 1 ? "y" : "ies"} of build output the sandbox no longer has: ${removed.join(", ")}`,
        );
    }
    return removed;
};
