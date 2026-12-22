// The two trees a file rule reads (lib/file-rules.mjs), under one shape: `paths()`, every file git holds there,
// `read(path)`, one file's text or undefined when it holds none, and `load(paths)`, said before reading many. A rule that
// reads a second file (a catalog, a manifest) reads it through the tree it was handed, so the base commit is judged with
// the catalog and the manifests it had.
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const git = (root, args, { input, env } = {}) => {
    const { status, stdout, stderr } = spawnSync("git", args, { cwd: root, input, env, maxBuffer: 1024 * 1024 * 1024 });
    // An empty list is a rule that read nothing and vouches for everything.
    if (status !== 0) {
        throw new Error(`git ${args.join(" ")} failed in ${root} (${String(stderr).trim()}): a rule cannot judge a tree it cannot list`);
    }
    return stdout;
};

const listed = (root, ...args) => [...new Set(git(root, args).toString("utf8").split("\0"))].filter((path) => path !== "");

/**
 * The checkout as it stands: every tracked file still on disk, and every new one git does not ignore, since a file a
 * change created stays untracked until the work is committed. A git pointed at another index (GIT_INDEX_FILE) lists by it.
 */
export const workingTree = (root) => {
    let paths;
    const onDisk = (path) => statSync(join(root, path), { throwIfNoEntry: false })?.isFile() === true;
    return {
        root,
        paths: () => (paths ??= listed(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard").filter(onDisk)),
        read: (path) => (onDisk(path) ? readFileSync(join(root, path), "utf8") : undefined),
        load: () => {},
    };
};

/**
 * What the tree as it stands changed since `base`, through the index the environment names, since a file moved and not
 * yet added shows as a deletion and an untracked file otherwise: `renames`, each moved file's new path to its old one by
 * git's own rename detection, and `touched`, every path of `base` that was edited, moved or deleted.
 */
export const movedSince = (root, base, env = process.env) => {
    const fields = git(root, ["diff", "-M", "--diff-filter=RMDT", "--name-status", "-z", base], { env }).toString("utf8").split("\0");
    const renames = new Map();
    const touched = [];
    // `R100 <from> <to>`, and `M <path>` for the rest.
    for (let at = 0; at + 1 < fields.length; at += fields[at].startsWith("R") ? 3 : 2) {
        touched.push(fields[at + 1]);
        if (fields[at].startsWith("R")) {
            renames.set(fields[at + 2], fields[at + 1]);
        }
    }
    return { renames, touched };
};

/**
 * The tree of commit `rev`, which has to be one this clone holds, and what the checkout `now` (workingTree) changed since
 * (movedSince). A file it left alone is read off `now`, and git is asked for the `touched` ones, in one process a `load`.
 */
export const treeAt = (root, rev, now) => {
    git(root, ["rev-parse", "-q", "--verify", `${rev}^{commit}`]);
    const { renames, touched } = movedSince(root, rev);
    const changed = new Set(touched);
    const texts = new Map();
    let paths;
    const all = () => (paths ??= new Set(listed(root, "ls-tree", "-r", "-z", "--name-only", rev)));
    const load = (wanted) => {
        const asked = wanted.filter((path) => changed.has(path) && !texts.has(path));
        if (asked.length === 0) {
            return;
        }
        const out = git(root, ["cat-file", "--batch"], { input: asked.map((path) => `${rev}:${path}\n`).join("") });
        let at = 0;
        for (const path of asked) {
            const end = out.indexOf(10, at);
            // `<sha> blob <size>`, then the bytes and a newline; one line alone for what is no file, a submodule.
            const [, size] = / blob (\d+)$/.exec(out.toString("utf8", at, end)) ?? [];
            texts.set(path, size === undefined ? undefined : out.toString("utf8", end + 1, end + 1 + Number(size)));
            at = end + 1 + (size === undefined ? 0 : Number(size) + 1);
        }
    };
    const read = (path) => {
        if (!changed.has(path)) {
            return all().has(path) ? now.read(path) : undefined;
        }
        load([path]);
        return texts.get(path);
    };
    return { root, paths: () => [...all()], read, load, renames, touched };
};

/** `compute(tree)` once per tree: what a rule reads off other files, kept beside the tree it was read from. */
export const perTree = (compute) => {
    const kept = new WeakMap();
    return (tree) => {
        if (!kept.has(tree)) {
            kept.set(tree, compute(tree));
        }
        return kept.get(tree);
    };
};
