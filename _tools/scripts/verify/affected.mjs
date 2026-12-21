#!/usr/bin/env node
// Computes which packages a push touched by walking the workspace dependency graph (`workspace:` specifiers), not by
// regex, so a moved or newly-dependent package is affected by construction. Not `turbo --affected`: this runs before
// install, and turbo lives in node_modules. The regexes below only cover what the graph can't answer.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { affectedBy, readWorkspaceGraph } from "../../checks/lib/workspace-graph.mjs";
import { repoRoot } from "../../constants/src/node.mjs";

const root = repoRoot(import.meta.url);
const [base, head, ...flags] = process.argv.slice(2);
const explain = flags.includes("--explain");
if (!head) {
    console.error("usage: affected.mjs <base-sha> <head-sha> [--explain]");
    process.exit(2);
}

const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const note = (line) => explain && console.error(line);

// No usable base (first push, force-push, manual dispatch): treat every tracked path as changed rather than skip the
// jobs that decide what gets checked.
const usable =
    base &&
    !/^0+$/.test(base) &&
    (() => {
        try {
            git("cat-file", "-e", `${base}^{commit}`);
            return true;
        } catch {
            return false;
        }
    })();
const changed = (usable ? git("diff", "--name-only", base, head) : git("ls-files")).split("\n").filter(Boolean);
note(usable ? `base ${base} → head ${head}: ${changed.length} changed paths` : `no usable base (${base}), treating every tracked path as changed`);

const graph = readWorkspaceGraph(root);
note(`workspace: ${graph.packages.size} packages`);
const { global, seeds, affected } = affectedBy(graph, changed);
if (global !== undefined) {
    note(`${global} changed: every package is affected`);
} else {
    note(`directly changed packages (${seeds.size}): ${[...seeds].sort().join(", ") || "none"}`);
    note(`affected including dependents (${affected.size}): ${[...affected].sort().join(", ") || "none"}`);
}

// Reads TREES/BUNDLES back from prepare-image-trees.sh instead of keeping a third copy; an unrecognized shape is
// reported, not silently skipped.
const payloadScript = readFileSync(join(root, "_tools/scripts/image/prepare-image-trees.sh"), "utf8");
const treesBlock = payloadScript.match(/^TREES="\n([\s\S]*?)^"/m);
const bundlesLine = payloadScript.match(/^BUNDLES="([^"]*)"/m);
if (!treesBlock || !bundlesLine) {
    console.error(
        "affected.mjs: cannot read TREES/BUNDLES out of _tools/scripts/image/prepare-image-trees.sh, the shape changed, so the `images` trigger can no longer be derived from it",
    );
    process.exit(1);
}
const imagePayload = new Set([
    ...treesBlock[1]
        .split("\n")
        .map((line) => line.split(":")[0].trim())
        .filter(Boolean),
    ...bundlesLine[1]
        .split(/\s+/)
        .filter(Boolean)
        .map((ext) => `@intentic/ext-${ext}`),
]);
for (const name of imagePayload) {
    if (!graph.packages.has(name)) {
        console.error(`affected.mjs: prepare-image-trees.sh names ${name}, which is not a workspace package`);
        process.exit(1);
    }
}
note(`image payload (${imagePayload.size}): ${[...imagePayload].sort().join(", ")}`);

// ic the device-side Rust crates (_hosts/ic, _devices/win-launcher, _devices/remoted), not workspace packages, the
// netd crates, relay and pq-suite they build by path, and the contract's administrator-grant vector remoted's tests read.
// netd the tunnel's two Rust ends (_sandbox/netd, _platform/ingress), with the contract files they generate or read,
// and the daemon's end of netd's socket (src/netd, src/git/feed, src/hosts/remote), whose suites netd-check runs on
// the binary, the remote terminal's beside intentic-remoted (_devices/remoted), which it builds for that.
// shims _site/site/public/scripts holds the connect/recreate one-liners bundled into the installer.
// recipes Dockerfiles and feature packs: the image's own contents, invisible to pnpm.
// assembly the shell scripts that build, verify and publish the artifacts.
// workflows the CI definition itself, an input to what CI produces.
// ci images _tools/ci-base and _tools/ci-desktop are Dockerfiles for the job containers; the second trigger is a docker
// probe the caller runs.
// Scripts matched by family directory (`_tools/scripts/desktop/`, etc.), not by name, so a new file in a family needs
// no new entry. `build-ic.sh`, `build-intentic-engine.sh` and `desktop-artifacts.sh` are named directly: genuinely shared
// across families (the engine's rootfs rides in the Windows desktop artifact its smoke tier runs).
const LOOSE = {
    desktop:
        /^(_hosts\/ic\/|_site\/site\/public\/scripts\/|_tools\/ci-desktop\/|_tools\/scripts\/(desktop\/|build\/build-ic\.sh|build\/build-intentic-engine\.sh|lib\/desktop-artifacts\.sh)|\.github\/(actions\/pnpm-setup\/|workflows\/(ci|nightly|release|windows-smoke)\.yml))/,
    ic: /^(_hosts\/ic\/|_devices\/(win-launcher|remoted)\/|_sandbox\/netd\/crates\/(tunnel|browser-wire)\/|_shared\/relay\/|_shared\/pq-suite\/|_shared\/sandbox-contract\/golden\/admin-grant\.json|_site\/site\/public\/scripts\/)/,
    netd: /^(_sandbox\/netd\/|_sandbox\/sandbox\/src\/(netd|git\/feed|hosts\/remote)\/|_devices\/remoted\/|_platform\/ingress\/|_shared\/relay\/|_shared\/pq-suite\/|_shared\/sandbox-contract\/golden\/crypto-suites\.json|_shared\/sandbox-contract\/src\/(netd\/|ids\/hostnames\.fixture\.json|protocol\/ingress-contract\.(fixture\.json|ts))|\.github\/workflows\/ci\.yml)/,
    images: /^(_sandbox\/sandbox\/(Dockerfile|packs\/)|_sandbox\/netd\/|_shared\/relay\/|_tools\/scripts\/image\/|\.github\/(actions\/pnpm-setup\/|workflows\/(ci|release)\.yml))/,
    platform: /^(_tools\/scripts\/platform\/|_sandbox\/netd\/crates\/(tunnel|browser-wire)\/|_shared\/relay\/|\.github\/(actions\/pnpm-setup\/|workflows\/(ci|release)\.yml))/,
    // The tier's own spec and harness live in @intentic/e2e, which nothing of the face depends on.
    "local-face": /^(_tools\/e2e\/local-face\/|\.github\/workflows\/ci\.yml)/,
    // The sign-in gate's spec, fakes and stack live in @intentic/e2e, which neither the api nor the web depends on. The
    // N-1 check (`e2e-compat`) is built on that stack and runs on the same trigger, so its own harness is named too.
    signin: /^(_tools\/e2e\/(signin|compat)\/|\.github\/workflows\/ci\.yml)/,
    // The lockfiles the advisory scan reads, its exceptions (osv-scanner.toml beside a lockfile), and the scan itself.
    advisories: /(?:^|\/)(?:pnpm-lock\.yaml|Cargo\.lock|osv-scanner\.toml)$|^_tools\/scripts\/verify\/dependency-advisories\.sh$/,
    // Every _devices package by the graph (ROOTS below); by path, the runner the lane runs the suites with and the script
    // that reads its verdict.
    "devices-windows": /^_tools\/(testing\/bin\/suites|scripts\/verify\/suites-verdict)\.mjs$/,
    // The agents compiled ahead of time for a person's computer (ROOTS below); by path, the scripts that compile them.
    "agents-aot": /^(_tools\/scripts\/build\/(compile-agent|build-agent-binaries)\.sh|\.github\/workflows\/(ci|release)\.yml)$/,
    "ci-base-changed": /^_tools\/ci-base\//,
    // ci-desktop's FROM is ci-base's mutable `latest`; a ci-base change forces a rebuild here too.
    "ci-desktop-changed": /^_tools\/ci-(desktop|base)\//,
};

// Asserts each named script path still exists: a prefix that stops matching doesn't fail, it silently skips the job it
// triggers, so a rename or move fails here instead.
const NAMED_SCRIPT_PATHS = [
    "_tools/scripts/desktop",
    "_tools/scripts/image",
    "_tools/scripts/platform",
    "_tools/scripts/build/build-ic.sh",
    "_tools/scripts/lib/desktop-artifacts.sh",
    "_tools/scripts/build/compile-agent.sh",
    "_tools/scripts/build/build-agent-binaries.sh",
];
for (const named of NAMED_SCRIPT_PATHS) {
    if (!existsSync(join(root, named))) {
        console.error(`affected.mjs: a trigger names ${named}, which is not in this checkout — the job behind it would silently stop running`);
        process.exit(1);
    }
}
// Root package each trigger is about; the graph above reaches everything that depends on it.
const ROOTS = {
    desktop: ["@intentic/desktop-app", "@intentic/desktop-smoke", "@intentic/desktop-smoke-windows"],
    images: [...imagePayload],
    // Grouped under one trigger because one pipeline builds and ships them together, not by naming convention.
    platform: ["@intentic/api", "@intentic/web", "@intentic/ingress"],
    // What the local face is built from and served by: the editor, the UI kit, the sidecar and the contract all reach
    // it through the desktop app's graph.
    "local-face": ["@intentic/desktop-app", "@intentic/local-files"],
    // A person signing in crosses exactly these two: the web build's pages and router, and the api's auth and handoff.
    signin: ["@intentic/api", "@intentic/web"],
    // The packages that run on a person's own computer, Windows among them: ci.yml's devices-windows lane runs their unit
    // suites on the Windows runner. Read from the graph by directory, as that job's `./_devices/*` filter is.
    "devices-windows": [...graph.packages.values()].filter(({ dir }) => dir.startsWith("_devices/")).map(({ name }) => name),
    // What ships as a standalone executable compiled by Bun ahead of time (compile-agent.sh): ci.yml's agents-aot job runs
    // their suites compiled the same way and builds the release's binaries.
    "agents-aot": ["@intentic/machine", "@intentic/keyring", "@intentic/local-files"],
};
for (const [trigger, names] of Object.entries(ROOTS)) {
    for (const name of names) {
        if (!graph.packages.has(name)) {
            console.error(`affected.mjs: the \`${trigger}\` trigger names ${name}, which is not a workspace package`);
            process.exit(1);
        }
    }
}
// Driven off LOOSE rather than a list of its own, so adding a trigger is one entry and not two.
const answers = {};
for (const trigger of Object.keys(LOOSE)) {
    const viaGraph = (ROOTS[trigger] ?? []).filter((name) => affected.has(name));
    const viaPath = changed.filter((path) => LOOSE[trigger].test(path));
    answers[trigger] = viaGraph.length > 0 || viaPath.length > 0;
    note(
        `${trigger}=${answers[trigger]}${
            viaGraph.length > 0 ? ` · packages: ${viaGraph.slice(0, 6).join(", ")}${viaGraph.length > 6 ? ` +${viaGraph.length - 6}` : ""}` : ""
        }${viaPath.length > 0 ? ` · paths: ${viaPath.slice(0, 4).join(", ")}${viaPath.length > 4 ? ` +${viaPath.length - 4}` : ""}` : ""}`,
    );
}
for (const [trigger, value] of Object.entries(answers)) {
    process.stdout.write(`${trigger}=${value}\n`);
}
