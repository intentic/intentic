import { spawn } from "node:child_process";
import { access, lstat, stat } from "node:fs/promises";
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

// Characters that can make ripgrep reject a glob or misread its boundaries (`[`, `]`, `\`, `:`), or invert/comment it
// at position 0, and `?`, which is one byte to ripgrep and so misses `é.ts` for `?.ts`. Brace groups are allowed only when
// balanced and non-nested, which covers `*.{ts,vue}` safely.
const UNSAFE_RG_GLOB = /[[\\\]:?]/u;
const hasBalancedBraces = (glob: string): boolean => {
    let depth = 0;
    for (const char of glob) {
        if (char === "{") {
            if (depth > 0) {
                return false;
            }
            depth += 1;
        } else if (char === "}") {
            if (depth === 0) {
                return false;
            }
            depth -= 1;
        }
    }
    return depth === 0;
};

const safeRgGlob = (glob: string): string | undefined => {
    if (glob === "" || glob.startsWith("!") || glob.startsWith("#") || UNSAFE_RG_GLOB.test(glob) || !hasBalancedBraces(glob)) {
        return undefined;
    }
    const rooted = glob.replace(/^\.\//, "");
    return rooted.endsWith("/") ? `${rooted}**` : rooted;
};

// A glob that matches a file name at any depth (`*.md`, `**/*.ts`, `*.{ts,vue}`), stripped to its bare filename pattern
// for ripgrep's `--type-add` (which filters file names only, never directories, and never overrides `.gitignore`).
const basenameGlobOf = (glob: string): string | undefined => {
    const safe = safeRgGlob(glob);
    if (safe === undefined) {
        return undefined;
    }
    const bare = safe.startsWith("**/") ? safe.slice(3) : safe;
    return bare === "" || bare.includes("/") || bare.includes("**") ? undefined : bare;
};

// Ripgrep's `-t`/`-T` and `-g` pushdowns that are strict supersets of `admitterOf` and never weaken `.gitignore`.
// `admitterOf` remains the exact authority over every edge case.
const globFilterArgs = (scope: WalkScope): string[] => {
    const args: string[] = [];
    const globs = scope.globs ?? [];
    const notGlobs = scope.notGlobs ?? [];
    if (globs.length > 0) {
        if (scope.ignored === true) {
            const safe = globs.map(safeRgGlob);
            if (safe.every((pattern): pattern is string => pattern !== undefined)) {
                for (const pattern of safe) {
                    args.push("-g", pattern);
                }
            }
        } else {
            const basenames = globs.map(basenameGlobOf);
            if (basenames.every((pattern): pattern is string => pattern !== undefined)) {
                for (const pattern of basenames) {
                    args.push("--type-add", `inc:${pattern}`);
                }
                args.push("-t", "inc");
            }
        }
    }
    const notSet = new Set(notGlobs);
    const excludeBasenames: string[] = [];
    for (const glob of notGlobs) {
        const safe = safeRgGlob(glob);
        if (safe === undefined) {
            continue;
        }
        // Negative `-g` prunes directories too, so use it only for subtree excludes (`**/dir/**`) or pairs (`g` + `g/**`)
        // that intentionally exclude directories; bare filename excludes go through `-T` so directories named like a file
        // (`dir.ts/ok.js`) are still walked.
        if (safe.endsWith("/**") || notSet.has(`${glob}/**`)) {
            args.push("-g", `!${safe}`);
            continue;
        }
        const bare = basenameGlobOf(glob);
        if (bare !== undefined) {
            excludeBasenames.push(bare);
        }
    }
    if (excludeBasenames.length > 0) {
        for (const pattern of excludeBasenames) {
            args.push("--type-add", `exc:${pattern}`);
        }
        args.push("-T", "exc");
    }
    return args;
};

// The walk's own arguments: those ignore sources off, and the pruning. Pruning only: the walk skips what the post-filter
// would drop anyway. rg anchors globs at its working directory, the root, whatever paths it is given.
export const walkArgs = (scope: WalkScope): string[] => [
    ...WALK_ARGS,
    ...(scope.ignored === true ? ["--no-ignore"] : []),
    ...[
        ...scannerPruneGlobs(scope.ignored === true),
        ...(scope.admits === undefined ? deniedGlobs(scope.artifacts === true) : []),
        ...(scope.prune ?? []),
    ].flatMap((glob) => ["-g", glob]),
    ...globFilterArgs(scope),
];

const exists = async (path: string): Promise<boolean> => {
    try {
        await access(path);
        return true;
    } catch {
        // a missing file is the answer, not a failure.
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
    const start = spoken.startsWith("./") ? 2 : 0;
    let end = spoken.length;
    while (end > start && spoken.charCodeAt(end - 1) === 47) {
        end -= 1;
    }
    return start === 0 && end === spoken.length ? spoken : spoken.slice(start, end);
};

const GLOB_META = /[*?[{\\]/u;

// Each subtree once: `a/b` goes when `a` is there too, so rg never searches a file twice.
const outermost = (paths: readonly string[]): readonly string[] =>
    [...new Set(paths)].filter((path, _, all) => !all.some((other) => path.startsWith(`${other}/`)));

// Concrete leading directory/file prefixes shared by every include glob (e.g. `./src/app/**` → `src/app`), so rg walks
// only those subtrees while `admitterOf` still applies the full globs. Undefined when any glob can match at any depth.
const globPrefixesOf = (scope: WalkScope): readonly string[] | undefined => {
    const globs = scope.globs;
    if (globs === undefined || globs.length === 0 || (scope.named !== undefined && scope.named.length > 0)) {
        return undefined;
    }
    const found: string[] = [];
    for (const glob of globs) {
        if (!glob.includes("/")) {
            return undefined;
        }
        const segments = glob.replace(/^\.\//, "").split("/");
        const literal: string[] = [];
        for (const segment of segments) {
            if (segment === "" || segment === "." || segment === ".." || GLOB_META.test(segment)) {
                break;
            }
            literal.push(segment);
        }
        if (literal.length === 0) {
            return undefined;
        }
        found.push(literal.join("/"));
    }
    return outermost(found);
};

// Whether any intermediate directory strictly between `root` and `paths` holds a `.gitignore`.
const hasIntermediateGitignore = async (root: string, paths: readonly string[]): Promise<boolean> => {
    const dirs = new Set<string>();
    for (const path of paths) {
        const parts = path.split("/");
        let current = "";
        for (let i = 0; i < parts.length - 1; i += 1) {
            current = current === "" ? parts[i]! : `${current}/${parts[i]!}`;
            dirs.add(current);
        }
    }
    for (const dir of dirs) {
        if (await exists(join(root, dir, ".gitignore"))) {
            return true;
        }
    }
    return false;
};

// The scope's subtrees, spoken the same way.
export const prefixesOf = (scope: WalkScope): readonly string[] | undefined => scope.paths?.map((path) => normalized(path));

// What is at `path`: a folder, a file, or nothing.
const kindOf = async (path: string): Promise<"dir" | "file" | undefined> => {
    try {
        return (await stat(path)).isDirectory() ? "dir" : "file";
    } catch {
        // a missing file is the answer, not a failure.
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

// Whether a link stands anywhere on the way from the root to `path`. A walk follows none, but rg does follow one it is
// handed, out of the root too.
const isThroughLink = async (root: string, path: string): Promise<boolean> => {
    const names = path.split("/");
    for (const i of names.keys()) {
        try {
            if ((await lstat(join(root, ...names.slice(0, i + 1)))).isSymbolicLink()) {
                return true;
            }
        } catch {
            // a missing file is the answer, not a failure.
            return false;
        }
    }
    return false;
};

// Where rg is pointed: the subtrees themselves when that is exact, else the root with parents off. Narrowed paths that
// do not exist are dropped, since rg exits 2 on one, which would read as a failed search; so are ignored ones, unless
// ignored files were asked for, since rg would search them for being named, and links that only a glob names.
export const targetsOf = async (options: WalkScope, prefixes: readonly string[] | undefined): Promise<{ args: string[]; paths: string[] }> => {
    const narrowed = prefixes ?? globPrefixesOf(options);
    if (narrowed === undefined) {
        return { args: options.ignored === true ? [] : ["--no-ignore-parent"], paths: ["./", ...(options.named ?? []).map((path) => `./${path}`)] };
    }
    const admitted = async (path: string): Promise<boolean> => {
        if (prefixes === undefined && (await isThroughLink(options.root, path))) {
            return false;
        }
        const kind = await kindOf(join(options.root, path));
        return kind !== undefined && (options.ignored === true || (await reached(options.root, path, kind === "dir")));
    };
    const found = await Promise.all(outermost(narrowed).map(async (path) => ((await admitted(path)) ? path : undefined)));
    const given = found.filter((path): path is string => path !== undefined);
    if (given.length === 0 || options.ignored === true) {
        return { args: [], paths: given };
    }
    if (!(await ignoresAboveRoot(options.root))) {
        return { args: [], paths: given };
    }
    // When a `.gitignore` sits above `root` (e.g. `/work/.gitignore` above `/work/intentic`), rg with `--no-ignore-parent`
    // and `--ignore-file .gitignore` still searches only `given` while honoring `root/.gitignore` (anchored at cwd) and any
    // `.gitignore` inside `given`. Fall back to walking `./` only when an intermediate directory between `root` and `given`
    // has its own `.gitignore`, or one of them is reached through a link.
    const linked = await Promise.all(given.map((path) => isThroughLink(options.root, path)));
    if (linked.includes(true) || (await hasIntermediateGitignore(options.root, given))) {
        return { args: ["--no-ignore-parent"], paths: ["./"] };
    }
    const rootIgnore = (await exists(join(options.root, ".gitignore"))) ? ["--ignore-file", ".gitignore"] : [];
    return { args: ["--no-ignore-parent", ...rootIgnore], paths: given };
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
        const child = spawn(rgPath, args, {
            cwd: root,
            signal,
            windowsHide: true,
            env: env === undefined ? process.env : { ...process.env, ...env },
        });
        // Nothing is ever searched from stdin; closed at once, a `-` among the paths reads as empty.
        child.stdin.end();
        let stopped = false;
        // Kept short: read for the reason a failing run gives, and for the file a finished one could not read.
        let stderr = "";
        let carry = "";
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", (chunk: string) => {
            if (stderr.length < 2_000) {
                stderr = (stderr + chunk).slice(0, 2_000);
            }
        });
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
            if (stopped) {
                return;
            }
            const text = carry === "" ? chunk : carry + chunk;
            let start = 0;
            for (let nl = text.indexOf("\n", start); nl !== -1; nl = text.indexOf("\n", start)) {
                if (nl > start && !onLine(text.slice(start, nl))) {
                    stopped = true;
                    carry = "";
                    child.kill();
                    return;
                }
                start = nl + 1;
            }
            carry = start < text.length ? text.slice(start) : "";
        });
        child.on("error", (error: Error & { code?: unknown }) => {
            reject(error.code === "ENOENT" ? new Error("ripgrep (rg) not found on PATH, install ripgrep or set RG_PATH") : error);
        });
        child.on("close", (code, killedBy) => {
            if (!stopped && carry !== "" && !onLine(carry)) {
                stopped = true;
            }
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
