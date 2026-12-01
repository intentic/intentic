import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { promisify } from "node:util";
import { undefinedIfMissing } from "@intentic/base/errors";
import { repoRoot } from "@intentic/constants/node";
import { docker } from "../docker.js";
import type { Json } from "./score.js";

// Runs the Intentic arm on code built from this checkout instead of the image's own, the way a dev sandbox does
// (scripts/dev-mounts.mjs binds each compiled dist over the copy baked in the image, and the entrypoint's
// dev-heal-manifests.mjs lays the checkout's manifests over the baked ones). A bind mount from here would name a path on
// this sandbox, not on the engine's machine, so the same dists are copied into the created container before it starts.
//
// A snapshot keeps one build apart from later edits: `snapshotDev` copies every dist dev-mounts names, and the manifests
// the heal script reads, into a folder with the checkout's own layout; `overlayDev` copies such a folder (or the
// checkout itself) into the container.

const run = promisify(execFile);

const REPO_ROOT = repoRoot(import.meta.url);
const DEV_MOUNTS = join(REPO_ROOT, "_sandbox/sandbox/scripts/dev-mounts.mjs");
// Where the image keeps each built-in extension; its built server is `<name>/dist`.
const EXTENSIONS = "/opt/extensions";
const EXTENSION_SOURCES = "_extensions";

// Where the entrypoint looks for the checkout's manifests and its heal script (docker-entrypoint.sh, dev-baked-packages.mjs).
const DEV_CHECKOUT = "/opt/sandbox/dev-checkout";

interface DistMount {
    // Relative to the checkout root, e.g. `_sandbox/sandbox/dist`.
    readonly source: string;
    // Where the image keeps that package's compiled output.
    readonly target: string;
}

// The dists dev-mounts.mjs would bind, read from the script itself so the bench never keeps its own copy of the list.
const distMounts = async (): Promise<DistMount[]> => {
    const { stdout } = await run("node", [DEV_MOUNTS], { cwd: REPO_ROOT });
    return stdout
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => line.split(":"))
        .filter(([, target]) => target !== DEV_CHECKOUT)
        .map(([source = "", target = ""]) => ({ source: relative(REPO_ROOT, source), target }));
};

const exists = async (path: string): Promise<boolean> => (await stat(path).catch(undefinedIfMissing)) !== undefined;

// What dev-heal-manifests.mjs reads: the root's workspace marker and manifest, every `_` group's package manifests, and
// the sandbox's scripts it imports. Relative paths, from the checkout root.
const manifestFiles = async (root: string): Promise<string[]> => {
    const files = ["pnpm-workspace.yaml", "package.json"];
    for (const group of (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory() && entry.name.startsWith("_"))) {
        for (const pkg of (await readdir(join(root, group.name), { withFileTypes: true })).filter((entry) => entry.isDirectory())) {
            const manifest = join(group.name, pkg.name, "package.json");
            if (await exists(join(root, manifest))) {
                files.push(manifest);
            }
        }
    }
    const scripts = join("_sandbox", "sandbox", "scripts");
    for (const script of (await readdir(join(root, scripts))).filter((name) => name.endsWith(".mjs"))) {
        files.push(join(scripts, script));
    }
    return files;
};

// A package whose runtime exports point into src (`"default": "./src/memory-room.mjs"`, @intentic/constants) runs that
// source, not its dist, so its `.mjs` files travel with the dist: a dist-only copy kept the image's own and measured the
// old code. The same rule as scripts/dev-mounts.mjs: `types` and the workspace's `@intentic/*` source conditions don't count.
// Each `"condition": "./src/…"` leaf of a manifest's `exports`, read off its JSON text.
const SOURCE_LEAF = /"([^"]+)"\s*:\s*"\.\/src\//g;
const runtimeSourceExports = (exportsField: Json): boolean =>
    [...JSON.stringify(exportsField).matchAll(SOURCE_LEAF)].some(([, key = ""]) => key !== "types" && !key.startsWith("@intentic/"));

const sourceModules = async (packageDir: string): Promise<string[]> => {
    const manifest = await readFile(join(packageDir, "package.json"), "utf8").catch(undefinedIfMissing);
    const parsed: { readonly exports?: Json } = manifest === undefined ? {} : JSON.parse(manifest);
    if (parsed.exports === undefined || !runtimeSourceExports(parsed.exports) || !(await exists(join(packageDir, "src")))) {
        return [];
    }
    const found: string[] = [];
    const walk = async (folder: string): Promise<void> => {
        for (const entry of await readdir(join(packageDir, folder), { withFileTypes: true })) {
            const path = join(folder, entry.name);
            if (entry.isDirectory()) {
                await walk(path);
            } else if (entry.name.endsWith(".mjs")) {
                found.push(path);
            }
        }
    };
    await walk("src");
    return found;
};

/**
 * Copies this checkout's current dists and manifests into `dir`, so a later build cannot change what a run measures,
 * with the built server of each named extension (`_extensions/<name>/dist`) beside them.
 */
export const snapshotDev = async (dir: string, extensions: readonly string[] = []): Promise<number> => {
    await rm(dir, { recursive: true, force: true });
    let copied = 0;
    for (const mount of await distMounts()) {
        await cp(join(REPO_ROOT, mount.source), join(dir, mount.source), { recursive: true });
        const packageDir = dirname(mount.source);
        for (const module of await sourceModules(join(REPO_ROOT, packageDir))) {
            await cp(join(REPO_ROOT, packageDir, module), join(dir, packageDir, module));
        }
        copied += 1;
    }
    for (const file of await manifestFiles(REPO_ROOT)) {
        await cp(join(REPO_ROOT, file), join(dir, file));
    }
    for (const name of extensions) {
        await cp(join(REPO_ROOT, EXTENSION_SOURCES, name, "dist"), join(dir, EXTENSION_SOURCES, name, "dist"), { recursive: true });
        copied += 1;
    }
    return copied;
};

/** One line for the console after a snapshot. */
export const overlayDevNote = (dists: number, dir: string): string => `snapshot: ${dists} dists and their manifests in ${dir}`;

/** Copies the dists and manifests under `root` (a snapshot, or the checkout) into a created, not yet started, container. */
export const overlayDev = async (container: string, root: string): Promise<void> => {
    for (const mount of await distMounts()) {
        const source = join(root, mount.source);
        if (await exists(source)) {
            await docker(["cp", `${source}/.`, `${container}:${mount.target}`]);
        }
        const sources = join(root, dirname(mount.source), "src");
        if (await exists(sources)) {
            await docker(["cp", `${sources}/.`, `${container}:${dirname(mount.target)}/src`]);
        }
    }
    // Extensions the snapshot carries a build of, over the image's own; a snapshot without any keeps the image's.
    const extensionRoot = join(root, EXTENSION_SOURCES);
    for (const name of (await exists(extensionRoot)) ? await readdir(extensionRoot) : []) {
        if (await exists(join(extensionRoot, name, "dist"))) {
            await docker(["cp", `${join(extensionRoot, name, "dist")}/.`, `${container}:${EXTENSIONS}/${name}/dist`]);
        }
    }
    // The manifests and heal script, staged in a folder with the checkout's layout so one copy places them all.
    const staging = await mkdtemp(join(tmpdir(), "ademark-dev-checkout-"));
    try {
        for (const file of await manifestFiles(root)) {
            await mkdir(join(staging, file, ".."), { recursive: true });
            await cp(join(root, file), join(staging, file));
        }
        await docker(["cp", `${staging}/.`, `${container}:${DEV_CHECKOUT}`]);
    } finally {
        await rm(staging, { recursive: true, force: true });
    }
};
