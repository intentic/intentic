// Which third-party packages the checkout's daemon needs that a sandbox image was built without. The dists are mounted
// and node_modules never is, so this is the drift only an image build fixes. Compared over the daemon's production
// closure alone: the image's deploy lockfile (prepare-image-trees.sh's `pnpm deploy --prod` writes it into
// /opt/sandbox) against the checkout's importers, walked from the daemon through its workspace links. A version bump
// counts, and so does a pnpm patch on anything beneath them; a dependency some other workspace package added does not, so
// an unrelated install never costs a rebuild. src/environment/checkout-freshness.ts holds the daemon's own copy.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { parseAllDocuments } from "yaml";

import { REPO_ROOT, SANDBOX_ROOT } from "./dev-baked-packages.mjs";

const DAEMON_IMPORTER = "_sandbox/sandbox";
const IMAGE_LOCKFILE = `${SANDBOX_ROOT}/pnpm-lock.yaml`;

// `1.7.0(zod@4.6.5)` is `1.7.0` installed: the suffix records how its peers resolved, not another package.
const bare = (version) => version.split("(")[0];

// What `--prod` installs: dependencies and optional ones, never dev.
const runtimeDeps = (entry) => ({ ...entry?.dependencies, ...entry?.optionalDependencies });

const add = (closure, name, version) => {
    const versions = closure.get(name) ?? new Set();
    versions.add(version);
    closure.set(name, versions);
};

// A package pnpm patched says so in its version, ahead of its peers: `9.0.2(patch_hash=3e61…)(typescript@7.1.2)`.
const PATCHED = /^([^(]+)\(patch_hash=([0-9a-f]+)\)/u;

// `name@version` → its patch, for every patched package reachable from `start`. A patch is mostly on a dependency of a
// dependency (playwright-core, 2026-12-26), which the closures below, direct dependencies only, never reach. Pure.
const patchedFrom = (lock, start) => {
    const patches = new Map();
    const seen = new Set();
    const waiting = [...start];
    for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
        const [name, version] = next;
        // An alias, and a workspace package in a deploy lockfile, is named whole by its version.
        const key = lock.snapshots?.[version] === undefined ? `${name}@${version}` : version;
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        const [, bareKey, patch] = PATCHED.exec(key) ?? [];
        if (bareKey !== undefined) {
            patches.set(bareKey, patch);
        }
        waiting.push(...Object.entries(runtimeDeps(lock.snapshots?.[key])));
    }
    return patches;
};

// Every dependency the daemon and the workspace packages it links name themselves, as [name, version]. Pure.
const checkoutDeps = (lock) => {
    const deps = [];
    const seen = new Set();
    const walk = (importer) => {
        if (seen.has(importer)) {
            return;
        }
        seen.add(importer);
        for (const [name, { version }] of Object.entries(runtimeDeps(lock.importers?.[importer]))) {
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

// name → versions, as the checkout's root lockfile resolves them. Pure.
const checkoutClosure = (lock) => {
    const closure = new Map();
    for (const [name, version] of checkoutDeps(lock)) {
        add(closure, name, bare(version));
    }
    return closure;
};

// The image's deploy lockfile names each as `{ specifier, version }`. Pure.
const imageDeps = (lock) => Object.entries(runtimeDeps(lock.importers?.["."])).map(([name, { version }]) => [name, version]);

// The same, off a deploy lockfile: the daemon is its one importer, and each workspace package it carries is a
// `<name>@file:` snapshot holding that package's own dependencies. An importer names each as `{ specifier, version }`,
// a snapshot as the version alone. Pure.
const imageClosure = (lock) => {
    const closure = new Map();
    const seen = new Set();
    const visit = (versions) => {
        for (const [name, version] of versions) {
            if (version.startsWith(`${name}@file:`)) {
                if (!seen.has(version)) {
                    seen.add(version);
                    visit(Object.entries(runtimeDeps(lock.snapshots?.[version])));
                }
            } else if (!version.startsWith("link:")) {
                add(closure, name, bare(version));
            }
        }
    };
    visit(imageDeps(lock));
    return closure;
};

// Every package version the checkout's daemon resolves that the image does not hold, with the versions it holds of
// that name instead (empty when it has none). Sorted, so the same drift always reads the same. Pure.
export const missingFromImage = (checkoutLock, imageLock) => {
    const baked = imageClosure(imageLock);
    const missing = [];
    for (const [name, versions] of checkoutClosure(checkoutLock)) {
        for (const version of versions) {
            if (!baked.get(name)?.has(version)) {
                missing.push({ name, version, baked: [...(baked.get(name) ?? [])].sort() });
            }
        }
    }
    const bakedPatches = patchedFrom(imageLock, imageDeps(imageLock));
    for (const [patched, patch] of patchedFrom(checkoutLock, checkoutDeps(checkoutLock))) {
        const at = patched.lastIndexOf("@");
        const [name, version] = [patched.slice(0, at), patched.slice(at + 1)];
        if (bakedPatches.get(patched) !== patch && !missing.some((entry) => entry.name === name && entry.version === version)) {
            missing.push({ name, version: `${version} (patched)`, baked: [] });
        }
    }
    return missing.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
};

export const describeMissing = ({ name, version, baked }) =>
    baked.length === 0 ? `${name} ${version}` : `${name} ${baked.join(", ")} → ${version}`;

// pnpm 12 opens its lockfile with a document of its own (the package manager's pin, `packageManagerDependencies`)
// before the one describing the install; the install is the document with packages in it. Pure.
const parseLock = (text) => {
    const documents = parseAllDocuments(text).map((document) => document.toJS() ?? {});
    return documents.findLast((document) => document.snapshots !== undefined) ?? documents.at(-1) ?? {};
};

export const readCheckoutLock = () => parseLock(readFileSync(join(REPO_ROOT, "pnpm-lock.yaml"), "utf8"));

// Read out of the running container; undefined when it cannot be (an image from before the deploy wrote one).
export const readImageLock = (container) => {
    try {
        const text = execFileSync("docker", ["exec", container, "cat", IMAGE_LOCKFILE], {
            encoding: "utf8",
            maxBuffer: 64 * 1024 * 1024,
            stdio: ["ignore", "pipe", "ignore"],
        });
        return parseLock(text);
    } catch {
        // no lockfile in the container (an image from before the deploy wrote one) is the undefined documented above.
        return undefined;
    }
};
