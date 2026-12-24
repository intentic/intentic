import { spawn } from "node:child_process";
import { access, stat } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { createIgnoreScope, scannerPruneGlobs } from "@intentic/workspace-ignore";
import { deniedGlobs, isStateDenied } from "./floor.js";
import { globToRegExp } from "./glob.js";

// The walk both searches share: which files rg is pointed at, which of what it finds the caller may have, and the rg
// child itself.

// What both searches are asked to look through.
export interface WalkScope {
    readonly root: string;
    // Into node_modules, build output and everything a .gitignore names; the floor still holds.
    readonly ignored?: boolean | undefined;
    // Into the artifacts folder too, which the floor keeps every other search out of (floor.ts). Git ignores that folder, so
    // it takes `ignored` beside it.
    readonly artifacts?: boolean | undefined;
    // Root-relative subtrees (or files) to look in; undefined is the whole root, empty is nothing at all.
    readonly paths?: readonly string[] | undefined;
    // The files-to-include box, as globs over root-relative paths (search-globs.ts): any one must match (none given
    // admits every file), none of these.
    readonly globs?: readonly string[] | undefined;
    readonly notGlobs?: readonly string[] | undefined;
    // More of the walk pruned, as rg globs (`!**/node_modules`): a probe's walk, kept short (probes.ts).
    readonly prune?: readonly string[] | undefined;
    // Files given to rg by name beside the whole root, which it reads whatever `prune` leaves out.
    readonly named?: readonly string[] | undefined;
    // What may come back, in place of the floor (floor.ts): a folder on someone's own disk is no sandbox's workspace, and
    // its caller has rules of its own.
    readonly admits?: ((path: string) => boolean) | undefined;
    readonly rgPath?: string | undefined;
    // Runs rg in place of `rgPath` here: beside the files, for a folder that is inside a WSL distro.
    readonly run?: RgRunner | undefined;
    // The caller letting go: the rg child is killed, so a superseded search stops spending the machine.
    readonly signal?: AbortSignal | undefined;
}

// Ignore-file sources beyond the workspace tree's own, switched off so the two cannot disagree (text-search.ts's head).
const WALK_ARGS = ["--no-config", "--hidden", "--no-ignore-global", "--no-ignore-exclude", "--no-ignore-dot", "--no-require-git"];

// The walk's own arguments: those ignore sources off, and the pruning. Pruning only: the walk skips what the post-filter
// would drop anyway. rg anchors globs at its working directory, the root, whatever paths it is given.
export const walkArgs = (scope: WalkScope): string[] => [
    ...WALK_ARGS,
    ...(scope.ignored === true ? ["--no-ignore"] : []),
    ...[...scannerPruneGlobs(scope.ignored === true), ...(scope.admits === undefined ? deniedGlobs(scope.artifacts === true) : []), ...(scope.prune ?? [])].flatMap((glob) => ["-g", glob]),
];

const exists = async (path: string): Promise<boolean> => {
    try {
        await access(path);
        return true;
    } catch {
        // allow(silent-catch): a missing file is the answer, not a failure.
        return false;
    }
};

// Whether any directory above the root holds a .gitignore. rg reads the ignore files above every path it is given, past
// the root too, so a subtree can be handed to rg directly (sparing the walk of everything beside it) only when nothing
// above the root has rules to add; otherwise the whole root is walked with parents off and narrowed afterwards.
const ignoresAboveRoot = async (root: string): Promise<boolean> => {
    for (let dir = dirname(root); ; dir = dirname(dir)) {
        if (await exists(join(dir, ".gitignore"))) {
            return true;
        }
        if (dirname(dir) === dir) {
            return false;
        }
    }
};

// A path as rg prints it (`./a/b`) or a caller names it (`a/`), as the contract speaks it (`a/b`). On Windows rg's JSON
// names a file with backslashes whatever `--path-separator` says (that switch reaches only its plain output, measured
// 2026-10-17 with rg 15.2.0), and no Windows file name can hold one, so every backslash there is a separator.
export const normalized = (path: string, platform: NodeJS.Platform = process.platform): string => {
    const spoken = platform === "win32" ? path.replaceAll("\\", "/") : path;
    let end = spoken.length;
    while (spoken.charAt(end - 1) === "/") {
        end -= 1;
    }
    return spoken.slice(spoken.startsWith("./") ? 2 : 0, end);
};

// The scope's subtrees, spoken the same way.
export const prefixesOf = (scope: WalkScope): readonly string[] | undefined => scope.paths?.map((path) => normalized(path));

// What is at `path`: a folder, a file, or nothing.
const kindOf = async (path: string): Promise<"dir" | "file" | undefined> => {
    try {
        return (await stat(path)).isDirectory() ? "dir" : "file";
    } catch {
        // allow(silent-catch): a missing file is the answer, not a failure.
        return undefined;
    }
};

// Whether a walk from the root would reach `path`, a root-relative file or folder. rg searches whatever path it
// is handed, even one that is ignored or sits in an ignored folder, so each narrowed path is first put to the rules the
// tree grays out by (@intentic/workspace-ignore, which the walk's prune globs are derived from), from the root down:
// one .gitignore read per folder above it, rather than a walk of everything beside it.
const reached = async (root: string, path: string, isDir: boolean): Promise<boolean> => {
    const rel = posix.normalize(path);
    if (rel === "." || rel === ".." || rel.startsWith("../") || posix.isAbsolute(rel)) {
        return true;
    }
    const names = rel.split("/");
    let scope = createIgnoreScope();
    let at = "";
    for (const [i, name] of names.entries()) {
        scope = await scope.descend(join(root, at), at);
        at = at === "" ? name : `${at}/${name}`;
        if (scope.isIgnored(name, at, isDir || i < names.length - 1)) {
            return false;
        }
    }
    return true;
};

// Where rg is pointed: the subtrees themselves when that is exact, else the root with parents off. Narrowed paths that
// do not exist are dropped, since rg exits 2 on one, which would read as a failed search; so are ignored ones, unless
// ignored files were asked for, since rg would search them for being named.
export const targetsOf = async (options: WalkScope, prefixes: readonly string[] | undefined): Promise<{ args: string[]; paths: string[] }> => {
    if (prefixes === undefined) {
        return { args: options.ignored === true ? [] : ["--no-ignore-parent"], paths: ["./", ...(options.named ?? []).map((path) => `./${path}`)] };
    }
    const admitted = async (path: string): Promise<boolean> => {
        const kind = await kindOf(join(options.root, path));
        return kind !== undefined && (options.ignored === true || (await reached(options.root, path, kind === "dir")));
    };
    const found = await Promise.all(prefixes.map(async (path) => ((await admitted(path)) ? path : undefined)));
    const given = found.filter((path): path is string => path !== undefined);
    if (given.length === 0 || options.ignored === true) {
        return { args: [], paths: given };
    }
    return (await ignoresAboveRoot(options.root)) ? { args: ["--no-ignore-parent"], paths: ["./"] } : { args: [], paths: given };
};

// Which found files the caller may have: the floor first (its own or the workspace's), then the scope it asked for.
export const admitterOf = (options: WalkScope, prefixes: readonly string[] | undefined): ((path: string) => boolean) => {
    const globs = options.globs?.map(globToRegExp);
    const notGlobs = options.notGlobs?.map(globToRegExp) ?? [];
    const inPrefix = (path: string): boolean => prefixes === undefined || prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
    const included = (path: string): boolean => globs === undefined || globs.length === 0 || globs.some((glob) => glob.test(path));
    const admits = options.admits ?? ((path: string): boolean => !isStateDenied(path, options.artifacts === true));
    return (path) => admits(path) && inPrefix(path) && included(path) && !notGlobs.some((glob) => glob.test(path));
};

export interface RgRun {
    // Stopped by `onLine` answering false, not by rg finishing.
    readonly stopped: boolean;
    // rg's own: 0 found, 1 found nothing, 2 something went wrong (the pattern, or one file it could not read).
    readonly code: number;
    readonly stderr: string;
}

/** Runs rg over a folder, its stdout handed over a line at a time until `onLine` answers false. Rejects when it could not. */
export type RgRunner = (root: string, args: readonly string[], onLine: (line: string) => boolean, signal: AbortSignal | undefined) => Promise<RgRun>;

// rg over the scope's root, by the scope's own runner where it has one.
export const runOver = (scope: WalkScope, args: readonly string[], onLine: (line: string) => boolean): Promise<RgRun> =>
    scope.run === undefined ? runRg(scope.rgPath ?? "rg", scope.root, args, scope.signal, onLine) : scope.run(scope.root, args, onLine, scope.signal);

// One rg child, its stdout read a line at a time until `onLine` answers false, when the child is killed. `env` is laid
// over this process's environment for it.
export const runRg = (
    rgPath: string,
    root: string | undefined,
    args: readonly string[],
    signal: AbortSignal | undefined,
    onLine: (line: string) => boolean,
    env?: Readonly<Record<string, string>>,
): Promise<RgRun> =>
    new Promise<RgRun>((resolve, reject) => {
        // No console window flashing up for a search on Windows, where the desktop app's process has none of its own.
        const child = spawn(rgPath, args, { cwd: root, signal, windowsHide: true, env: env === undefined ? process.env : { ...process.env, ...env } });
        // Nothing is ever searched from stdin; closed at once, a `-` among the paths reads as empty.
        child.stdin.end();
        let stopped = false;
        // Kept short: read for the reason a failing run gives, and for the file a finished one could not read.
        let stderr = "";
        let carry = "";
        const take = (line: string): void => {
            if (!stopped && line !== "" && !onLine(line)) {
                stopped = true;
                child.kill();
            }
        };
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", (chunk: string) => {
            stderr = (stderr + chunk).slice(0, 2_000);
        });
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
            const lines = (carry + chunk).split("\n");
            // The last piece is whatever the chunk boundary cut in half, held back for the next one.
            carry = lines.pop() ?? "";
            lines.forEach(take);
        });
        child.on("error", (error: Error & { code?: unknown }) => {
            reject(error.code === "ENOENT" ? new Error("ripgrep (rg) not found on PATH, install ripgrep or set RG_PATH") : error);
        });
        child.on("close", (code, killedBy) => {
            take(carry);
            if (stopped) {
                resolve({ stopped, code: code ?? 0, stderr });
            } else if (code === null) {
                // Not the ceiling's own kill (the caller's abort has already rejected through `error`): what it found
                // must not read as the whole answer.
                reject(new Error(`ripgrep: killed by ${killedBy ?? "a signal"} before the search finished`));
            } else {
                resolve({ stopped, code, stderr });
            }
        });
    });
