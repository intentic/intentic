import { readdir, readFile, readlink, stat } from "node:fs/promises";
import { join, posix } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { pathExists } from "@intentic/base/fs";
import { lastKnown } from "@intentic/base/held";
import type { CheckoutChangeKind, CheckoutFreshness } from "@intentic/sandbox-contract/schemas/environment";
import { parseAllDocuments } from "yaml";
import { z } from "zod";
import { opt } from "../opt.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { bootedAt } from "../version.js";
import { runCheck } from "../workload/run-check.js";

// Tells a developer on `/settings` whether a checkout-built sandbox is up to date, needs a fast daemon restart
// (`dev-restart.sh`), or needs a full image rebuild (`pnpm rebuild:sandbox`), read entirely inside the container from
// the mounted checkout (`/opt/sandbox/dev-checkout`), the mounted `dist` trees and the baked image files beside them.
//
// Image-only artifacts (`Dockerfile`, `docker-entrypoint.sh`, `image-packs`, `bin`, `app-recipes`, `seed-skills`,
// `claude-policy`, output-cleaners CLIs) are compared byte-for-byte against the copies baked into the image, and daemon third-party
// runtime dependencies are compared against `/opt/sandbox/pnpm-lock.yaml` (the same closure check dev-image-drift.mjs
// uses). Code and `netd` freshness are compared against this process's `bootedAt` and each package's compiled `dist`.

const DEFAULT_SANDBOX_ROOT = "/opt/sandbox";
const DEFAULT_CHECKOUT_DIR = "/opt/sandbox/dev-checkout";
const DEFAULT_LOCAL_BIN = "/usr/local/bin";
const DAEMON_IMPORTER = "_sandbox/sandbox";
const MAX_MISSING_DEPS = 6;
// How old the answer may be before a read has the checkout looked at again, and how long the first read of a boot waits for
// it: a developer's edit shows within one look of the page being read, and nothing else on the card waits for it.
const FRESHNESS_REFRESH_MS = 15_000;
const FIRST_READ_WAIT_MS = 300;

const SKIP_DIRS: ReadonlySet<string> = new Set(["node_modules", "dist", ".turbo", ".cache", "target", ".git", "__fixtures__"]);
const TEST_SOURCE = /(?:\.(?:integration\.|e2e\.)?test|\.testing)\.[cm]?[jt]sx?$|_tests?\.(?:blood|rs)$/u;
const COMPILED_NOISE = /\.d\.ts$|\.map$/u;
const GIT_SHA = /^[0-9a-f]{7,40}$/iu;

// ---- lockfile dependency closure (mirrors scripts/dev-image-drift.mjs) ----

const DepVersionSchema = z.union([z.string(), z.object({ version: z.string() }).transform((entry) => entry.version)]);
const DepMapSchema = z.record(z.string(), DepVersionSchema);
const DepGroupSchema = z.object({
    dependencies: DepMapSchema.optional(),
    optionalDependencies: DepMapSchema.optional(),
});
const LockDocumentSchema = z.object({
    importers: z.record(z.string(), DepGroupSchema).optional(),
    snapshots: z.record(z.string(), DepGroupSchema).optional(),
});
type LockDocument = z.infer<typeof LockDocumentSchema>;

const PackageManifestSchema = z.object({
    name: z.string().optional(),
    dependencies: z.record(z.string(), z.string()).optional(),
    optionalDependencies: z.record(z.string(), z.string()).optional(),
});
type PackageManifest = z.infer<typeof PackageManifestSchema>;

const bareVersion = (version: string): string => version.split("(")[0] ?? version;

const runtimeDepEntries = (group: z.infer<typeof DepGroupSchema> | undefined): [string, string][] => {
    const entries: [string, string][] = [];
    for (const map of [group?.dependencies, group?.optionalDependencies]) {
        if (map === undefined) {
            continue;
        }
        for (const [name, version] of Object.entries(map)) {
            entries.push([name, version]);
        }
    }
    return entries;
};

// A package pnpm patched says so in its version, ahead of its peers: `9.0.2(patch_hash=3e61…)(typescript@7.1.2)`.
const PATCHED = /^([^(]+)\(patch_hash=([0-9a-f]+)\)/u;

// `name@version` → its patch, for every patched package reachable from `start`. A patch is mostly on a dependency of a
// dependency (playwright-core, 2026-12-26), which the closures below, direct dependencies only, never reach.
const patchedFrom = (lock: LockDocument, start: readonly (readonly [string, string])[]): Map<string, string> => {
    const patches = new Map<string, string>();
    const seen = new Set<string>();
    const waiting = [...start];
    for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
        const [name, version] = next;
        // An alias, and a workspace package in a deploy lockfile, is named whole by its version.
        const key = lock.snapshots?.[version] === undefined ? `${name}@${version}` : version;
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        const [, bare, patch] = PATCHED.exec(key) ?? [];
        if (bare !== undefined && patch !== undefined) {
            patches.set(bare, patch);
        }
        waiting.push(...runtimeDepEntries(lock.snapshots?.[key]));
    }
    return patches;
};

const addVersion = (closure: Map<string, Set<string>>, name: string, version: string): void => {
    const versions = closure.get(name) ?? new Set<string>();
    versions.add(version);
    closure.set(name, versions);
};

// Every dependency the daemon and the workspace packages it links name themselves, in the checkout's root lockfile.
const checkoutDeps = (lock: LockDocument): [string, string][] => {
    const deps: [string, string][] = [];
    const seen = new Set<string>();
    const walk = (importer: string): void => {
        if (seen.has(importer)) {
            return;
        }
        seen.add(importer);
        for (const [name, version] of runtimeDepEntries(lock.importers?.[importer])) {
            if (version.startsWith("link:")) {
                walk(posix.normalize(posix.join(importer, version.slice("link:".length))));
            } else {
                deps.push([name, version]);
            }
        }
    };
    walk(DAEMON_IMPORTER);
    return deps;
};

/** Third-party production dependencies of `@intentic/sandbox` in the checkout's root lockfile. */
const checkoutDepClosure = (lock: LockDocument): Map<string, Set<string>> => {
    const closure = new Map<string, Set<string>>();
    for (const [name, version] of checkoutDeps(lock)) {
        addVersion(closure, name, bareVersion(version));
    }
    return closure;
};

/** Third-party production dependencies baked into the image's deploy lockfile (`/opt/sandbox/pnpm-lock.yaml`). */
const imageDepClosure = (lock: LockDocument): Map<string, Set<string>> => {
    const closure = new Map<string, Set<string>>();
    const seen = new Set<string>();
    const visit = (entries: readonly [string, string][]): void => {
        for (const [name, version] of entries) {
            if (version.startsWith(`${name}@file:`)) {
                if (!seen.has(version)) {
                    seen.add(version);
                    visit(runtimeDepEntries(lock.snapshots?.[version]));
                }
            } else if (!version.startsWith("link:")) {
                addVersion(closure, name, bareVersion(version));
            }
        }
    };
    visit(runtimeDepEntries(lock.importers?.["."]));
    return closure;
};

interface MissingDep {
    readonly name: string;
    readonly version: string;
    readonly baked: readonly string[];
}

export const describeMissingDep = ({ name, version, baked }: MissingDep): string =>
    baked.length === 0 ? `${name} ${version}` : `${name} ${baked.join(", ")} → ${version}`;

/** Parses a pnpm lockfile (handling pnpm 12's leading `packageManagerDependencies` document). */
export const parsePnpmLock = (text: string): LockDocument => {
    const docs = parseAllDocuments(text).map((doc) => LockDocumentSchema.safeParse(doc.toJS() ?? {}).data ?? {});
    return docs.findLast((doc) => doc.snapshots !== undefined) ?? docs.at(-1) ?? {};
};

export const missingDepsFromImage = (checkoutLock: LockDocument, imageLock: LockDocument): MissingDep[] => {
    const baked = imageDepClosure(imageLock);
    const bakedPatches = patchedFrom(imageLock, runtimeDepEntries(imageLock.importers?.["."]));
    const missing: MissingDep[] = [];
    for (const [name, versions] of checkoutDepClosure(checkoutLock)) {
        for (const version of versions) {
            if (!baked.get(name)?.has(version)) {
                missing.push({ name, version, baked: [...(baked.get(name) ?? [])].toSorted() });
            }
        }
    }
    for (const [patched, patch] of patchedFrom(checkoutLock, checkoutDeps(checkoutLock))) {
        const at = patched.lastIndexOf("@");
        const [name, version] = [patched.slice(0, at), patched.slice(at + 1)];
        if (bakedPatches.get(patched) !== patch && !missing.some((entry) => entry.name === name && entry.version === version)) {
            missing.push({ name, version: `${version} (patched)`, baked: [] });
        }
    }
    return missing.toSorted((left, right) => left.name.localeCompare(right.name) || left.version.localeCompare(right.version));
};

// Lockfile parse cache keyed by path + mtime + size so repeated polls never re-parse multi-MB YAML unchanged.
const lockCache = new Map<string, { readonly stamp: string; readonly doc: LockDocument }>();
const readLockCached = async (path: string): Promise<LockDocument | undefined> => {
    const info = await stat(path).catch(undefinedIfMissing);
    if (info === undefined || !info.isFile()) {
        return undefined;
    }
    const stamp = `${info.mtimeMs}:${info.size}`;
    const hit = lockCache.get(path);
    if (hit !== undefined && hit.stamp === stamp) {
        return hit.doc;
    }
    const text = await readFile(path, "utf8").catch(undefinedIfMissing);
    if (text === undefined) {
        return undefined;
    }
    const doc = parsePnpmLock(text);
    lockCache.set(path, { stamp, doc });
    return doc;
};

// ---- async filesystem comparisons ----

const readBytes = (path: string): Promise<Buffer | undefined> => readFile(path).catch(undefinedIfMissing);

const fileDiffers = async (bakedPath: string, checkoutPath: string): Promise<boolean> => {
    const [baked, checkout] = await Promise.all([readBytes(bakedPath), readBytes(checkoutPath)]);
    // If the baked copy doesn't exist (an older image layout), treat it as incomparable rather than a false positive.
    if (baked === undefined) {
        return false;
    }
    return checkout === undefined || !baked.equals(checkout);
};

// Byte-for-byte recursive comparison of two small baked trees (image-packs, bin, app-recipes, seed-skills, claude-policy).
const treeDiffers = async (bakedDir: string, checkoutDir: string): Promise<boolean> => {
    const [bakedEntries, checkoutEntries] = await Promise.all([
        readdir(bakedDir, { withFileTypes: true }).catch(undefinedIfMissing),
        readdir(checkoutDir, { withFileTypes: true }).catch(undefinedIfMissing),
    ]);
    if (bakedEntries === undefined) {
        return false;
    }
    if (checkoutEntries === undefined) {
        return true;
    }
    const bakedMap = new Map(bakedEntries.map((entry) => [entry.name, entry]));
    const checkoutMap = new Map(checkoutEntries.map((entry) => [entry.name, entry]));
    if (bakedMap.size !== checkoutMap.size) {
        return true;
    }
    for (const [name, bakedEntry] of bakedMap) {
        const checkoutEntry = checkoutMap.get(name);
        if (checkoutEntry === undefined) {
            return true;
        }
        const bakedChild = join(bakedDir, name);
        const checkoutChild = join(checkoutDir, name);
        if (bakedEntry.isDirectory() && checkoutEntry.isDirectory()) {
            if (await treeDiffers(bakedChild, checkoutChild)) {
                return true;
            }
        } else if (bakedEntry.isFile() && checkoutEntry.isFile()) {
            if (await fileDiffers(bakedChild, checkoutChild)) {
                return true;
            }
        } else if (bakedEntry.isSymbolicLink() && checkoutEntry.isSymbolicLink()) {
            const [bakedTarget, checkoutTarget] = await Promise.all([
                readlink(bakedChild).catch(undefinedIfMissing),
                readlink(checkoutChild).catch(undefinedIfMissing),
            ]);
            if (bakedTarget !== checkoutTarget) {
                return true;
            }
        } else {
            return true;
        }
    }
    return false;
};

// Output-cleaners scripts copied directly to `/usr/local/bin` during the image build (Dockerfile lines 412-420).
const outputCleanersDiffer = async (localBinDir: string, checkoutDir: string): Promise<boolean> => {
    const srcDir = join(checkoutDir, "_sandbox/output-cleaners/src");
    const entries = await readdir(srcDir, { withFileTypes: true }).catch(undefinedIfMissing);
    if (entries === undefined) {
        return false;
    }
    const pairs: [string, string][] = [
        [join(localBinDir, "agent-output-filter"), join(srcDir, "agent-output-filter.mjs")],
        [join(localBinDir, "retrieve-output"), join(srcDir, "retrieve-output.mjs")],
    ];
    for (const entry of entries) {
        if (entry.isFile() && entry.name.endsWith(".mjs")) {
            pairs.push([join(localBinDir, entry.name), join(srcDir, entry.name)]);
        }
    }
    for (const [bakedPath, checkoutPath] of pairs) {
        if (await fileDiffers(bakedPath, checkoutPath)) {
            return true;
        }
    }
    return false;
};

/* THE WALK IS `find`'S, NOT THE DAEMON'S (2026-12-26). It looks at some twelve thousand files. Made of awaits, one stat after
   another, each waited its turn in the event loop: over a second on an idle machine and four to seven in a daemon with
   anything else to do, on every GET /environment more than five seconds after the last, with every other read queued
   behind it for the same threads. One process looks at them all in under half a second, off the loop, and hands back the
   times. */
const WALK_TIMEOUT_MS = 60_000;
const WALK_OUTPUT_BYTES = 32 * 1024 * 1024;

// The newest modification time under each of `dirs`, in whole milliseconds; 0 for one that is not there or holds nothing
// that counts.
const newestMtimes = async (dirs: readonly string[], kind: "source" | "dist"): Promise<ReadonlyMap<string, number>> => {
    const newest = new Map(dirs.map((dir) => [dir, 0]));
    const present = (await Promise.all(dirs.map(async (dir) => ((await pathExists(dir)) ? [dir] : [])))).flat();
    if (present.length === 0) {
        return newest;
    }
    const skipped = [...SKIP_DIRS].flatMap((name, index) => (index === 0 ? ["-name", name] : ["-o", "-name", name]));
    const walked = await runCheck({
        // `%H` is the directory each file was found under, as it was given. -H: a starting point may be a link.
        argv: [
            "find",
            "-H",
            ...present,
            "-mindepth",
            "1",
            "-type",
            "d",
            "(",
            ...skipped,
            ")",
            "-prune",
            "-o",
            "-type",
            "f",
            "-printf",
            "%T@\\t%H\\t%f\\n",
        ],
        timeoutMs: WALK_TIMEOUT_MS,
        workload: { class: "command" },
        kind: "probe",
        captureBytes: WALK_OUTPUT_BYTES,
    });
    // Exit 1 is a file that went between being listed and being looked at; what was found still counts.
    if (walked.exitCode === undefined || walked.exitCode > 1 || walked.truncated) {
        throw new Error(`the checkout could not be walked: ${walked.spawnError ?? walked.ended ?? walked.stderr.trim().slice(0, 200)}`);
    }
    const uncounted = kind === "source" ? TEST_SOURCE : COMPILED_NOISE;
    for (const line of walked.stdout.split("\n")) {
        const [seconds = "", dir = "", name = ""] = line.split("\t");
        const at = Math.floor(Number(seconds) * 1000);
        if (at > (newest.get(dir) ?? Number.POSITIVE_INFINITY) && !uncounted.test(name)) {
            newest.set(dir, at);
        }
    }
    return newest;
};

// A bind mount crosses a filesystem boundary (different st_dev than its parent directory).
const isMountedOver = async (parentDir: string, childDir: string): Promise<boolean> => {
    const [parent, child] = await Promise.all([stat(parentDir).catch(undefinedIfMissing), stat(childDir).catch(undefinedIfMissing)]);
    return parent !== undefined && child !== undefined && parent.dev !== child.dev;
};

const readManifest = async (path: string): Promise<PackageManifest | undefined> => {
    const text = await readFile(path, "utf8").catch(undefinedIfMissing);
    if (text === undefined) {
        return undefined;
    }
    try {
        return PackageManifestSchema.safeParse(JSON.parse(text)).data;
    } catch {
        // an unparseable manifest contributes no workspace package to the walk.
        return undefined;
    }
};

interface WorkspacePkg {
    readonly name: string;
    readonly dir: string;
    readonly deps: Readonly<Record<string, string>>;
}

// Discovers all `_*/<pkg>` workspace packages in the checkout and returns `@intentic/sandbox`'s transitive workspace closure.
const daemonWorkspacePackages = async (checkoutDir: string): Promise<WorkspacePkg[]> => {
    const rootEntries = await readdir(checkoutDir, { withFileTypes: true }).catch(undefinedIfMissing);
    if (rootEntries === undefined) {
        return [];
    }
    const byName = new Map<string, WorkspacePkg>();
    for (const group of rootEntries) {
        if (!group.isDirectory() || !group.name.startsWith("_")) {
            continue;
        }
        const groupDir = join(checkoutDir, group.name);
        const dirs = await readdir(groupDir, { withFileTypes: true }).catch(undefinedIfMissing);
        if (dirs === undefined) {
            continue;
        }
        await Promise.all(
            dirs.map(async (entry) => {
                if (!entry.isDirectory()) {
                    return;
                }
                const dir = join(groupDir, entry.name);
                const manifest = await readManifest(join(dir, "package.json"));
                if (manifest?.name !== undefined) {
                    byName.set(manifest.name, {
                        name: manifest.name,
                        dir,
                        deps: { ...manifest.dependencies, ...manifest.optionalDependencies },
                    });
                }
            }),
        );
    }
    const closure: WorkspacePkg[] = [];
    const seen = new Set<string>();
    const visit = (name: string): void => {
        if (seen.has(name)) {
            return;
        }
        seen.add(name);
        const pkg = byName.get(name);
        if (pkg === undefined) {
            return;
        }
        closure.push(pkg);
        for (const [dep, spec] of Object.entries(pkg.deps)) {
            if (spec.startsWith("workspace:")) {
                visit(dep);
            }
        }
    };
    visit("@intentic/sandbox");
    return closure;
};

// Reads checkout HEAD directly from `.git` without spawning `git` (which refuses uid-mismatched read-only mounts).
const readGitHead = async (checkoutDir: string): Promise<string | undefined> => {
    const dotGit = join(checkoutDir, ".git");
    const info = await stat(dotGit).catch(undefinedIfMissing);
    if (info === undefined) {
        return undefined;
    }
    let gitDir = dotGit;
    if (info.isFile()) {
        const pointer = (await readFile(dotGit, "utf8").catch(undefinedIfMissing))?.trim() ?? "";
        if (!pointer.startsWith("gitdir:")) {
            return undefined;
        }
        const target = pointer.slice("gitdir:".length).trim();
        gitDir = target.startsWith("/") ? target : join(checkoutDir, target);
    }
    const head = (await readFile(join(gitDir, "HEAD"), "utf8").catch(undefinedIfMissing))?.trim();
    if (head === undefined) {
        return undefined;
    }
    if (GIT_SHA.test(head)) {
        return head.slice(0, 8);
    }
    if (!head.startsWith("ref:")) {
        return undefined;
    }
    const ref = head.slice("ref:".length).trim();
    const loose = (await readFile(join(gitDir, ref), "utf8").catch(undefinedIfMissing))?.trim();
    if (loose !== undefined && GIT_SHA.test(loose)) {
        return loose.slice(0, 8);
    }
    const packed = await readFile(join(gitDir, "packed-refs"), "utf8").catch(undefinedIfMissing);
    if (packed === undefined) {
        return undefined;
    }
    for (const line of packed.split("\n")) {
        if (line.startsWith("#") || line.startsWith("^")) {
            continue;
        }
        const [sha, name] = line.trim().split(/\s+/u);
        if (name === ref && sha !== undefined && GIT_SHA.test(sha)) {
            return sha.slice(0, 8);
        }
    }
    return undefined;
};

interface CheckoutFreshnessOptions {
    readonly sandboxRoot?: string;
    readonly checkoutDir?: string;
    readonly localBinDir?: string;
    readonly bootedAtMs?: number;
    /** Overrides mount detection (`st_dev` check) in unit tests. */
    readonly devMounts?: boolean;
}

/**
 * Inspects the checkout mounted into a dev sandbox against the running container.
 * Returns `undefined` when no checkout is mounted (e.g. a published image or an older dev container without `/opt/sandbox/dev-checkout`).
 */
export const readCheckoutFreshness = async (options: CheckoutFreshnessOptions = {}): Promise<CheckoutFreshness | undefined> => {
    const sandboxRoot = options.sandboxRoot ?? DEFAULT_SANDBOX_ROOT;
    const checkoutDir = options.checkoutDir ?? DEFAULT_CHECKOUT_DIR;
    const localBinDir = options.localBinDir ?? DEFAULT_LOCAL_BIN;
    const daemonBootedAt = options.bootedAtMs ?? bootedAt;

    const checkoutStat = await stat(checkoutDir).catch(undefinedIfMissing);
    if (checkoutStat === undefined || !checkoutStat.isDirectory()) {
        return undefined;
    }

    const checkoutSandbox = join(checkoutDir, "_sandbox/sandbox");
    const [
        devMounts,
        dockerfileChanged,
        entrypointChanged,
        packsChanged,
        binChanged,
        recipesChanged,
        cleanersChanged,
        skillsChanged,
        policyChanged,
        checkoutLock,
        imageLock,
        packages,
        head,
    ] = await Promise.all([
        options.devMounts !== undefined ? Promise.resolve(options.devMounts) : isMountedOver(sandboxRoot, join(sandboxRoot, "dist")),
        fileDiffers(join(sandboxRoot, "Dockerfile"), join(checkoutSandbox, "Dockerfile")),
        fileDiffers(join(sandboxRoot, "docker-entrypoint.sh"), join(checkoutSandbox, "docker-entrypoint.sh")),
        treeDiffers(join(sandboxRoot, "image-packs"), join(checkoutSandbox, "image-packs")),
        treeDiffers(join(sandboxRoot, "bin"), join(checkoutSandbox, "bin")),
        treeDiffers(join(sandboxRoot, "app-recipes"), join(checkoutSandbox, "app-recipes")),
        outputCleanersDiffer(localBinDir, checkoutDir),
        treeDiffers(join(sandboxRoot, "seed-skills"), join(checkoutSandbox, "seed-skills")),
        treeDiffers(join(sandboxRoot, "claude-policy"), join(checkoutSandbox, "claude-policy")),
        readLockCached(join(checkoutDir, "pnpm-lock.yaml")),
        readLockCached(join(sandboxRoot, "pnpm-lock.yaml")),
        daemonWorkspacePackages(checkoutDir),
        readGitHead(checkoutDir),
    ]);

    const rebuildChanges: CheckoutChangeKind[] = [];
    let missingDeps: string[] | undefined;

    if (dockerfileChanged || entrypointChanged || packsChanged) {
        rebuildChanges.push("dockerfile");
    }
    if (checkoutLock !== undefined && imageLock !== undefined) {
        const missing = missingDepsFromImage(checkoutLock, imageLock);
        const bakedNames = imageDepClosure(imageLock);
        // Also catch a new third-party dependency added to a manifest before `pnpm install` updated the lockfile.
        const undeclared = new Set<string>();
        for (const pkg of packages) {
            for (const [dep, spec] of Object.entries(pkg.deps)) {
                if (!spec.startsWith("workspace:") && !bakedNames.has(dep) && !missing.some((entry) => entry.name === dep)) {
                    undeclared.add(`${dep} ${spec}`);
                }
            }
        }
        const combined = [...missing.map(describeMissingDep), ...[...undeclared].toSorted()];
        if (combined.length > 0) {
            rebuildChanges.push("dependencies");
            missingDeps = combined.slice(0, MAX_MISSING_DEPS);
        }
    }
    // What the commands and the daemon read from the image beside them.
    if (binChanged || recipesChanged || cleanersChanged) {
        rebuildChanges.push("bins");
    }
    if (skillsChanged) {
        rebuildChanges.push("skills");
    }
    if (policyChanged) {
        rebuildChanges.push("policy");
    }

    // Code and `netd` freshness against this process's boot and each package's compiled `dist`.
    let sourceChanged = false;
    let distChanged = false;
    const built = packages.map((pkg) => ({
        src: join(pkg.dir, "src"),
        dist: pkg.name === "@intentic/sandbox" ? join(sandboxRoot, "dist") : join(sandboxRoot, "node_modules", pkg.name, "dist"),
    }));
    const netdSrc = join(checkoutDir, "_sandbox/netd/crates");
    const [sources, dists, netdBin] = await Promise.all([
        newestMtimes([...built.map(({ src }) => src), netdSrc], "source"),
        newestMtimes(
            built.map(({ dist }) => dist),
            "dist",
        ),
        stat(join(sandboxRoot, "netd/intentic-netd")).catch(undefinedIfMissing),
    ]);
    for (const { src, dist } of built) {
        const [srcNewest = 0, distNewest = 0] = [sources.get(src), dists.get(dist)];
        distChanged ||= distNewest > daemonBootedAt;
        // A source-exported package with no compiled `dist/` (e.g. `@intentic/output-cleaners`) runs as it stood at boot.
        sourceChanged ||= srcNewest > (distNewest > 0 ? distNewest : daemonBootedAt);
    }
    const netdChanged = netdBin !== undefined && (netdBin.mtimeMs > daemonBootedAt || (sources.get(netdSrc) ?? 0) > Math.floor(netdBin.mtimeMs));

    const restartChanges: CheckoutChangeKind[] = [];
    if (sourceChanged) {
        restartChanges.push("source");
    }
    if (distChanged) {
        restartChanges.push("dist");
    }
    if (netdChanged) {
        restartChanges.push("netd");
    }

    if (rebuildChanges.length > 0) {
        return {
            state: "rebuild",
            changes: [...rebuildChanges, ...restartChanges],
            ...opt("missingDeps", missingDeps),
            devMounts,
            ...opt("head", head),
        };
    }
    if (restartChanges.length > 0) {
        if (!devMounts) {
            return {
                state: "rebuild",
                changes: ["no-dev-mounts", ...restartChanges],
                devMounts,
                ...opt("head", head),
            };
        }
        return {
            state: "restart",
            changes: restartChanges,
            devMounts,
            ...opt("head", head),
        };
    }
    return {
        state: "current",
        changes: [],
        devMounts,
        ...opt("head", head),
    };
};

const sameFreshness = (before: CheckoutFreshness | undefined, after: CheckoutFreshness | undefined): boolean =>
    JSON.stringify(before) === JSON.stringify(after);

// Never on a reader's clock: GET /environment carries what was last read, and a look that finds something else is said as a
// change of the environment, which is what has the card ask again.
const freshness = lastKnown<"checkout", CheckoutFreshness | undefined>({
    refreshMs: FRESHNESS_REFRESH_MS,
    firstWaitMs: FIRST_READ_WAIT_MS,
    same: sameFreshness,
    changed: () => publishRuntimeChange("environment"),
});

export const checkoutFreshnessNow = (): Promise<CheckoutFreshness | undefined> => freshness.get("checkout", () => readCheckoutFreshness());
