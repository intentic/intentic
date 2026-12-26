import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The package as it was before this work, at its own path, for one process: a mount namespace where the files the work
// changed read as the base commit has them, and everything else (node_modules, dist, caches) is this checkout's own.
//
// A checkout of the base commit is the other way to run a test "before", and for a JavaScript test it was a detour:
// 43 of 108 `base run` test commands met no node_modules there, and an install took minutes (transcripts, 12 to 26
// December 2026). This takes a tenth of a second and leaves nothing: the base's files and whatever the tests write into
// the tree go to memory, and with the namespace's last process.
//
// Linux with the right to mount, which an agent's shell in the sandbox has; anywhere else `ready` stays unwritten.

/** What the work did to the tree since `commit`, as paths from the repository's top. */
export interface Change {
    readonly added: readonly string[];
    readonly modified: readonly string[];
    readonly removed: readonly string[];
}

const gitOut = (top: string, args: readonly string[], options: { env?: NodeJS.ProcessEnv; input?: string; timeout?: number | undefined } = {}): string =>
    execFileSync("git", [...args], {
        cwd: top,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["pipe", "pipe", "ignore"],
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", ...options.env },
        input: options.input ?? "",
        timeout: options.timeout,
    });

const fields = (text: string): string[] => text.split("\0").filter((field) => field !== "");

/** Everything between `commit` and the files on disk: committed, staged, unstaged and untracked alike. Throws where git is not done in `limitMs`. */
export const changeSince = (top: string, commit: string, limitMs?: number): Change => {
    // A repository nested in this one is listed as a folder, and is none of its files.
    const untracked = fields(gitOut(top, ["ls-files", "--others", "--exclude-standard", "-z"], { timeout: limitMs })).filter((path) => !path.endsWith("/"));
    const added = [...untracked];
    const modified: string[] = [];
    const removed: string[] = [];
    const listed = fields(gitOut(top, ["diff", "--name-status", "--no-renames", "--no-ext-diff", "-z", commit, "--"], { timeout: limitMs }));
    for (let index = 0; index + 1 < listed.length; index += 2) {
        const [status = "", path = ""] = listed.slice(index, index + 2);
        (status === "A" ? added : status === "D" ? removed : modified).push(path);
    }
    return { added, modified, removed };
};

/** The mount points inside `top`, relative to it, from a /proc mountinfo table, which escapes a space as \040. */
export const mountsInside = (top: string, mountinfo: string): string[] =>
    mountinfo.split("\n").flatMap((line) => {
        const at = line.split(" ")[4]?.replaceAll(/\\(\d{3})/gu, (_, octal: string) => String.fromCodePoint(Number.parseInt(octal, 8)));
        return at?.startsWith(`${top}/`) === true ? [at.slice(top.length + 1)] : [];
    });

// The highest folder over `path` with nothing mounted inside it. A mount laid over a folder hides those in it, and each
// package's node_modules and dist are mounts of their own in a conversation's checkout. Undefined where only the file's
// own folder is left and that one holds some: a package's package.json, beside its node_modules.
const layerOf = (path: string, mounts: readonly string[]): string | undefined => {
    const above = path.split("/").slice(0, -1);
    for (let depth = 0; depth <= above.length; depth += 1) {
        const dir = above.slice(0, depth).join("/");
        if (!mounts.some((mount) => dir === "" || mount.startsWith(`${dir}/`))) {
            return dir;
        }
    }
    return undefined;
};

/** Where the base's files are laid: a layer over each folder, a mount over each single file, or why it cannot be. */
export interface ViewPlan {
    readonly layers: ReadonlyMap<string, { readonly hidden: readonly string[] }>;
    readonly files: readonly string[];
    readonly missing: readonly string[];
}

export const planView = (change: Change, mounts: readonly string[], isThere: (path: string) => boolean): ViewPlan => {
    const layers = new Map<string, { hidden: string[] }>();
    const files: string[] = [];
    const missing: string[] = [];
    const layer = (path: string): { hidden: string[] } | undefined => {
        const dir = layerOf(path, mounts);
        if (dir === undefined || !isThere(dir)) {
            return undefined;
        }
        return layers.get(dir) ?? layers.set(dir, { hidden: [] }).get(dir);
    };
    for (const path of change.modified) {
        if (layer(path) === undefined) {
            files.push(path);
        }
    }
    for (const path of change.removed) {
        // Nothing stands where it was to lay a file over.
        if (layer(path) === undefined) {
            missing.push(path);
        }
    }
    for (const path of change.added) {
        // Beside a package's mounts it stays in sight, where nothing at the base names it.
        layer(path)?.hidden.push(path);
    }
    return { layers, files, missing };
};

const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;
// An overlay's options are split at commas and its lower layers at colons.
const option = (path: string): string => path.replaceAll(/[\\,:]/gu, String.raw`\$&`);

const scriptOf = (top: string, dir: string, plan: ViewPlan, setup: string): string => {
    const ram = join(dir, "ram");
    const stage = join(dir, "base");
    const layers = [...plan.layers].flatMap(([folder, { hidden }], index) => {
        const at = join(top, folder);
        const upper = join(ram, String(index), "upper");
        const work = join(ram, String(index), "work");
        const list = join(dir, `hidden-${String(index)}`);
        writeFileSync(list, hidden.map((path) => `${join(top, path)}\0`).join(""));
        return [
            `mkdir -p ${quoted(upper)} ${quoted(work)}`,
            `mount -t overlay intentic-base -o ${quoted(`lowerdir=${option(at)},upperdir=${option(upper)},workdir=${option(work)}`)} ${quoted(at)}`,
            ...(hidden.length === 0 ? [] : [`xargs -0 rm -f -- < ${quoted(list)}`]),
            ...(existsSync(join(stage, folder)) ? [`cp -a ${quoted(`${join(stage, folder)}/.`)} ${quoted(`${at}/`)}`] : []),
        ];
    });
    return [
        "set -e",
        `mount -t tmpfs -o size=1g,mode=700 intentic-base ${quoted(ram)}`,
        ...layers,
        ...plan.files.map((path) => `mount --bind ${quoted(join(stage, path))} ${quoted(join(top, path))}`),
        // The folder this started in is the one below the layer just laid.
        `cd "$1"`,
        "shift",
        ...(setup === "" ? [] : [`(${setup}) > /dev/null 2>&1`]),
        `: > ${quoted(join(dir, "ready"))}`,
        `exec "$@"`,
    ].join("\n");
};

export interface BaseView {
    /** The program and leading arguments that run what follows them inside the view, in `cwd` (as the base has it). */
    readonly wrap: readonly string[];
    /** Whether the view was laid out and the command started in it; false where this machine refuses the mounts. */
    readonly ready: () => boolean;
}

/**
 * `cwd` as `commit` has it, its files staged under `dir` (an empty directory of the caller's). `setup` is a shell line
 * run there first, for files a package generates from its source and git ignores. Undefined where a file the work
 * removed cannot be put back, there is no such thing as a mount namespace here, or git took longer than `limitMs`.
 */
export const baseView = (options: { top: string; commit: string; change: Change; cwd: string; dir: string; setup?: string | undefined; limitMs: number }): BaseView | undefined => {
    const { top, commit, change, cwd, dir, setup = "", limitMs } = options;
    if (process.platform !== "linux" || spawnSync("unshare", ["--version"], { stdio: "ignore" }).status !== 0) {
        return undefined;
    }
    const plan = planView(change, mountsInside(top, readFileSync("/proc/self/mountinfo", "utf8")), (path) => existsSync(join(top, path)));
    if (plan.missing.length > 0) {
        return undefined;
    }
    mkdirSync(join(dir, "ram"), { recursive: true });
    const env = { GIT_INDEX_FILE: join(dir, "index") };
    const input = [...change.modified, ...change.removed].map((path) => `${path}\0`).join("");
    try {
        gitOut(top, ["read-tree", commit], { env, timeout: limitMs });
        gitOut(top, ["checkout-index", "-z", "--stdin", `--prefix=${join(dir, "base")}/`], { env, input, timeout: limitMs });
    } catch {
        // stopped at the limit, or the commit is no longer there to read
        return undefined;
    }
    return {
        wrap: ["unshare", "--mount", "--propagation", "private", "sh", "-c", scriptOf(top, dir, plan, setup), "base-view", cwd],
        ready: () => existsSync(join(dir, "ready")),
    };
};
