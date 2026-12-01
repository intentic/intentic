#!/usr/bin/env node
// Dev bind-mounts so a running sandbox container reads compiled JS from the working tree, not the baked image layer.
// Only existing host paths are printed; a missing dist falls back to the baked copy. Mounts compiled output only, never
// node_modules: native modules are built against the image's own ABI.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { bakedPackageNames, DEV_CHECKOUT, packageDir, REPO_ROOT, SANDBOX_ROOT, workspacePackages } from "./dev-baked-packages.mjs";

const mounts = [];
const push = (hostPath, containerPath, mode = "") => {
    if (existsSync(hostPath)) {
        mounts.push(`${hostPath}:${containerPath}${mode}`);
    }
};

// The checkout itself, read-only: the manifests the dists below were built against, which the entrypoint lays over the
// image's before the daemon starts (dev-heal-manifests.mjs), so a sandbox that sleeps on an image older than its
// checkout still wakes.
push(REPO_ROOT, DEV_CHECKOUT, ":ro");

push(join(REPO_ROOT, "_sandbox/sandbox/dist"), `${SANDBOX_ROOT}/dist`);
// netd as build-netd.sh last built it on the image's own Debian release. Its directory, not the file: a rebuild
// replaces the file, and a single-file bind mount would keep serving the replaced one.
push(join(REPO_ROOT, ".image-out/netd"), `${SANDBOX_ROOT}/netd`);

// Each baked package's compiled output, mounted over the pruned copy in the daemon's node_modules. A package that exports
// source modules (`"default": "./src/memory-room.mjs"`, @intentic/constants) runs that source rather than a dist, so its
// src is mounted too: with the dist alone, a change to such a module never reached a dev sandbox (2026-12-01, the memory
// price an ADEMark run measured on the image's old copy).
// Whether any runtime export (not `types`, not the workspace's own `@intentic/*` source conditions) points into src,
// read off each `"condition": "./src/…"` leaf of the manifest's `exports`.
const SOURCE_LEAF = /"([^"]+)"\s*:\s*"\.\/src\//g;
const runtimeSourceExports = (exportsField) =>
    [...JSON.stringify(exportsField).matchAll(SOURCE_LEAF)].some(([, key]) => key !== "types" && !key.startsWith("@intentic/"));
const exportsSource = (dir) => {
    try {
        return runtimeSourceExports(JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).exports ?? {});
    } catch {
        // allow(silent-catch): a package without a readable manifest exports nothing to mount
        return false;
    }
};
const packages = workspacePackages();
for (const name of bakedPackageNames()) {
    const dir = packages.get(name);
    if (dir !== undefined) {
        push(join(dir, "dist"), `${packageDir(name)}/dist`);
        if (exportsSource(dir)) {
            push(join(dir, "src"), `${packageDir(name)}/src`);
        }
    }
}

process.stdout.write(mounts.join("\n") + (mounts.length > 0 ? "\n" : ""));
