#!/usr/bin/env node
// Computes which packages a push touched by walking the workspace dependency graph (`workspace:` specifiers), not by
// regex, so a moved or newly-dependent package is affected by construction. Not `turbo --affected`: this runs before
// install, and turbo lives in node_modules. The regexes below only cover what the graph can't answer.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { workingTree } from "../../checks/lib/tree.mjs";
import { affectedBy, readWorkspaceGraph } from "../../checks/lib/workspace-graph.mjs";
import { repoRoot } from "../../constants/src/node.mjs";
import { imagePayload as readImagePayload } from "../image/payload.mjs";

const root = repoRoot(import.meta.url);
const [base, head, ...flags] = process.argv.slice(2);
const explain = flags.includes("--explain");
if (!head) {
    console.error("usage: affected.mjs <base-sha> <head-sha> [--explain] [--bases <file>]");
    process.exit(2);
}
// On main each trigger has a base of its own, the last commit its check passed at (_tools/scripts/ci/passed-bases.mjs); a
// trigger the file leaves out keeps <base-sha>.
const bases = flags.includes("--bases") ? JSON.parse(readFileSync(flags[flags.indexOf("--bases") + 1], "utf8")) : {};

const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const note = (line) => explain && console.error(line);

// No usable base (first push, force-push, manual dispatch): treat every tracked path as changed rather than skip the
// jobs that decide what gets checked.
const isUsable = (from) => {
    if (!from || /^0+$/.test(from)) {
        return false;
    }
    try {
        git("cat-file", "-e", `${from}^{commit}`);
        return true;
    } catch {
        return false;
    }
};

const graph = readWorkspaceGraph(workingTree(root));
note(`workspace: ${graph.packages.size} packages`);

const measured = new Map();
/** What moved between `from` and head: the paths, and the packages they reach. Once per base, since triggers share them. */
const movedSince = (from) => {
    if (!measured.has(from)) {
        const usable = isUsable(from);
        const changed = (usable ? git("diff", "--name-only", from, head) : git("ls-files")).split("\n").filter(Boolean);
        note(usable ? `base ${from} → head ${head}: ${changed.length} changed paths` : `no usable base (${from}), treating every tracked path as changed`);
        const { global, seeds, affected } = affectedBy(graph, changed);
        if (global !== undefined) {
            note(`${global} changed: every package is affected`);
        } else {
            note(`directly changed packages (${seeds.size}): ${[...seeds].sort().join(", ") || "none"}`);
            note(`affected including dependents (${affected.size}): ${[...affected].sort().join(", ") || "none"}`);
        }
        measured.set(from, { changed, affected });
    }
    return measured.get(from);
};

// The list prepare-image-trees.sh builds from.
const { trees, bundles } = readImagePayload(root);
const imagePayload = new Set([...trees.keys(), ...bundles.map((ext) => `@intentic/ext-${ext}`)]);
for (const name of imagePayload) {
    if (!graph.packages.has(name)) {
        console.error(`affected.mjs: the image payload names ${name}, which is not a workspace package`);
        process.exit(1);
    }
}
note(`image payload (${imagePayload.size}): ${[...imagePayload].sort().join(", ")}`);

// ic the Rust the desktop app builds by path: the crates beside ic (_hosts/ic) and pq-suite.
// blood every package written in Blood (workspace.blood) with the compiler's own folder, the contract files their tests
// read or write, and the daemon's end of netd's socket (src/netd, src/git/feed, src/hosts/remote), whose suites
// blood-check runs on the binaries it builds.
// terminals _editor/desktop-app/terminals, the library the desktop app loads, over _devices/remoted/crates/terminals, vt100 and jsonx.
// browser-engine _editor/browser-engine/wire, which the desktop app builds by path, and the program at its other end.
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
        /^(_hosts\/(ic|os\/base)\/|_editor\/desktop-app\/(explorer-menu|terminals)\/|_shared\/(jsonx|vt100)\/|_editor\/browser-engine\/(wire|window)\/|_editor\/browser-engine\/Cargo\.|_tools\/blood\/|_devices\/remoted\/crates\/|_site\/site\/public\/scripts\/|_tools\/ci-desktop\/|_tools\/scripts\/(desktop\/|build\/build-ic\.sh|build\/build-intentic-engine\.sh|lib\/desktop-artifacts\.sh)|\.github\/(actions\/pnpm-setup\/|workflows\/(ci|checks|nightly|release|windows-smoke)\.yml))/,
    ic: /^(_hosts\/ic\/(Cargo\.|(bounded|docker-host|ic-client|sway-ipc)\/)|_shared\/pq-suite\/|_shared\/sandbox-(contract\/golden|run)\/|\.github\/workflows\/checks\.yml)/,
    blood: /^(_tools\/scripts\/(ci\/blood-(check|stores)\.sh|build\/(build-(ic|win-launcher|remoted)\.sh|ziglang-requirements\.txt))$|workspace\.blood$|package\.lock$|_tools\/blood\/|_sandbox\/(netd|castd|run-holder|filesd)\/|_sandbox\/sandbox\/(golden|src\/(netd|git\/feed|hosts\/remote|agent\/run\/held|workspace\/filesd))\/|_platform\/ingress\/|_devices\/(remoted|win-launcher)\/|_editor\/(mobile-core|desktop-app\/(explorer-menu|terminals))\/|_hosts\/(ic|os\/base)\/|_shared\/(awslc|dbus-wire|fetch|ignore-rules|jsonx|pq-suite|quic|reactor|relay|rtc|vt100)\/|_shared\/(sandbox-contract\/(golden\/|contract\.lock\.json$|src\/(netd|ids|protocol)\/)|sandbox-run\/|api-contract\/src\/(schemas\.ts$|ingress\/))|\.github\/workflows\/checks\.yml)/,
    images: /^(_extensions\/delivery\.json$|_sandbox\/sandbox\/(Dockerfile|packs\/)|_sandbox\/(netd|castd|run-holder|filesd)\/|_shared\/(awslc|ignore-rules|jsonx|quic|reactor|relay|rtc)\/|_tools\/blood\/|workspace\.blood$|_tools\/scripts\/build\/ziglang-requirements\.txt$|package\.lock$|_tools\/scripts\/image\/|\.github\/(actions\/(pnpm-setup|prepare-image-trees)\/|workflows\/(ci|checks|release)\.yml))/,
    platform: /^(_tools\/scripts\/platform\/|_sandbox\/netd\/crates\/(tunnel|browser-wire)\/|_shared\/(awslc|jsonx|pq-suite|quic|reactor|relay)\/|_tools\/blood\/|package\.lock$|\.github\/(actions\/pnpm-setup\/|workflows\/(ci|checks|release)\.yml))/,
    // The tier's own spec and harness live in @intentic/e2e, which nothing of the face depends on.
    "local-face": /^(_tools\/e2e\/local-face\/|\.github\/workflows\/checks\.yml)/,
    // The sign-in gate's spec, fakes and stack live in @intentic/e2e, which neither the api nor the web depends on. The
    // N-1 check (`e2e-compat`) is built on that stack and runs on the same trigger, so its own harness is named too.
    signin: /^(_tools\/e2e\/(signin|compat)\/|\.github\/workflows\/checks\.yml)/,
    // The lockfiles the advisory scan reads, its exceptions (osv-scanner.toml beside a lockfile), and the scan itself.
    advisories: /(?:^|\/)(?:pnpm-lock\.yaml|Cargo\.lock|osv-scanner\.toml)$|^_tools\/blood\/pins\.env$|^_tools\/scripts\/verify\/dependency-advisories\.sh$/,
    // Every _devices package by the graph (ROOTS below); by path, the runner the lane runs the suites with, the script that
    // reads its verdict, and the workflow the lane is written in.
    "devices-windows": /^(_tools\/(testing\/bin\/suites|scripts\/(lib\/installed-bun|verify\/suites-verdict))\.mjs|\.github\/workflows\/ci\.yml)$/,
    // The agents compiled ahead of time for a person's computer (ROOTS below); by path, the scripts that compile them.
    "agents-aot": /^(_tools\/scripts\/build\/(compile-agent|build-agent-binaries)\.sh|\.github\/workflows\/(checks|release)\.yml)$/,
    "ci-base-changed": /^_tools\/ci-base\//,
    // ci-desktop's FROM is ci-base's mutable `latest`; a ci-base change forces a rebuild here too.
    "ci-desktop-changed": /^_tools\/ci-(desktop|base)\//,
};

// Asserts each named script path still exists: a prefix that stops matching doesn't fail, it silently skips the job it
// triggers, so a rename or move fails here instead.
const NAMED_SCRIPT_PATHS = [
    "_tools/blood",
    "_tools/scripts/ci/blood-check.sh",
    "_tools/scripts/ci/blood-stores.sh",
    "_tools/scripts/build/ziglang-requirements.txt",
    "_tools/scripts/build/build-remoted.sh",
    "_tools/scripts/build/build-win-launcher.sh",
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
    // What ships as a standalone executable compiled by Bun ahead of time (compile-agent.sh): checks.yml's agents-aot job runs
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
    const { changed, affected } = movedSince(bases[trigger] ?? base);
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
