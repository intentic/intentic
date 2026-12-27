import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { HISTORY_ROOT, STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { MIRRORED_DIRS } from "@intentic/constants/mirror-roots";
import { repoRoot } from "@intentic/constants/node";
import { SHARED_STATE_PATHS } from "@intentic/sandbox-contract/state/workspace-state";
import { shellQuote } from "@intentic/sandbox-run/quote";
import type { Logger } from "pino";
import { unstubbed } from "@intentic/testing";
import { makeOwnedDir } from "@intentic/testing/owned-dir";
import { requires } from "@intentic/testing/requires";
import {
    ANCHOR_READY,
    createTurnIsolation,
    fromWorktree,
    hiddenIn,
    inWorktree,
    type IsolationAnchor,
    type IsolationPlan,
    isolationScript,
    MAIN_MOUNT,
    prepareMountView,
    mirroredDirs,
    namespaceTargetOf,
    nsenterArgv,
    nsenterPrefix,
    startAnchor,
} from "./isolation.js";
import { ensureFor, lazyWorkspace, sh } from "./siblings/lazy-workspace.testing.js";
import { fstabOf, type MountEntry } from "../../system/fstab.js";
import { type MountFacts, mountPointsOf, mountTable } from "./mount-table.js";
import { sessionsDir } from "../../sessions/session-store.js";

// Pins the mount plan and path translation, not the real namespace (CAP_SYS_ADMIN is not guaranteed here); a wrong
// order fails silently at runtime, which is what this catches instead.

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

const plan: IsolationPlan = {
    worktree: `${HISTORY_ROOT}/worktrees/abc`,
    root: WORKSPACE_ROOT,
    mirrors: ["node_modules", "_apps/web/node_modules", "_apps/web/dist"],
    overlays: `${HISTORY_ROOT}/overlays/abc`,
    fence: undefined,
};

// The same conversation, started by someone holding areas: its checkout is a sparse one (worktree-cone.ts) and its
// sandbox has to be what makes that cut true. Read from the real placement rather than written out, so the policy is
// pinned once, where it is decided.
const isolation = createTurnIsolation({
    root: WORKSPACE_ROOT,
    historyRoot: HISTORY_ROOT,
    logger: unstubbed<Logger>("logger", { warn: () => {} }),
});

const FACTS: MountFacts = { shelf: false, store: false, volatile: true };
const FSTAB = `${HISTORY_ROOT}/overlays/abc/.mounts/t.fstab`;
const targetsOf = (table: readonly MountEntry[]): string[] => table.map((entry) => entry.target);

test("the main root is bound aside before the worktree shadows it", () => {
    const table = mountTable(plan, FACTS);
    expect(table[0]).toEqual({ source: WORKSPACE_ROOT, target: MAIN_MOUNT, type: "none", options: "bind" });
    expect(table[1]).toEqual({ source: `${HISTORY_ROOT}/worktrees/abc`, target: WORKSPACE_ROOT, type: "none", options: "bind" });
});

test("the main tree's package store is bound back in, only where one exists, so installs share one cache", () => {
    const store = { source: `${MAIN_MOUNT}/.pnpm-store`, target: `${WORKSPACE_ROOT}/.pnpm-store`, type: "none", options: "bind" } satisfies MountEntry;
    expect(mountTable(plan, FACTS)).not.toContainEqual(store);
    const table = mountTable(plan, { ...FACTS, store: true });
    expect(table).toContainEqual(store);
    // Bound before the overlays, which read from the same aside mount.
    expect(targetsOf(table).indexOf(store.target)).toBeLessThan(table.findIndex((entry) => entry.type === "overlay"));
    expect(mountPointsOf(plan, { shelf: false, store: true })).toContain(`${HISTORY_ROOT}/worktrees/abc/.pnpm-store`);
    expect(mountPointsOf(plan, { shelf: false, store: false })).not.toContain(`${HISTORY_ROOT}/worktrees/abc/.pnpm-store`);
});

test("shared state is re-bound from the aside mount, not from the shadowed path", () => {
    const table = mountTable(plan, FACTS);
    // From /work this would silently mount the worktree's empty copy; a bind, not overlay, reaches the daemon.
    const shared = SHARED_STATE_PATHS.map((path) => path.replace(/\/$/, ""));
    expect(shared).toContain(".intentic/records");
    expect(shared).toContain(".intentic/config/docs");
    const points = mountPointsOf(plan, FACTS);
    for (const rel of shared) {
        expect(table).toContainEqual({ source: `${MAIN_MOUNT}/${rel}`, target: `${WORKSPACE_ROOT}/${rel}`, type: "none", options: "bind" });
        // Both sides may not exist yet: the daemon makes them, the main tree's and the worktree's, before the holder starts.
        expect(points).toContain(`${WORKSPACE_ROOT}/${rel}`);
        expect(points).toContain(`${HISTORY_ROOT}/worktrees/abc/${rel}`);
    }
    // The tracked slice is the worktree's own; binding over it would put the owner's config outside `land`.
    expect(targetsOf(table)).not.toContain(`${WORKSPACE_ROOT}/.intentic`);
    expect(targetsOf(table)).not.toContain(`${WORKSPACE_ROOT}/.intentic/config`);
});

// A fenced turn runs in a sandbox (turn-sandbox.ts) rather than this script, so the script itself has no fenced
// branch; what the plan carries for the sandbox is pinned here, where the plan is made.
test("a fenced conversation's placement names its fence, its own session store, every repository pointer, and what to cover", async () => {
    const worktree = await mkdtemp(join(tmpdir(), "fenced-wt-"));
    tempDirs.push(worktree);
    await writeFile(join(worktree, ".git"), "gitdir: /history/gits/root/worktrees/x\n");
    await mkdir(join(worktree, "support", "docs"), { recursive: true });
    await mkdir(join(worktree, "intent"), { recursive: true });
    await writeFile(join(worktree, "intent", ".git"), "gitdir: /history/gits/intent/worktrees/x\n");
    // A dependency tree is never walked into: a package there carrying its own `.git` is not the checkout's.
    await mkdir(join(worktree, "node_modules", "pkg"), { recursive: true });
    await writeFile(join(worktree, "node_modules", "pkg", ".git"), "");
    const placed = await isolation.planFor(worktree, ["support/docs/"]);
    expect(placed.fence?.folders).toEqual(["support/docs"]);
    expect(placed.fence?.sessions).toBe(sessionsDir(HISTORY_ROOT, basename(worktree)));
    expect(placed.fence?.gitPointers).toEqual(["", "intent"]);
    // Neither inside the fence nor on the way to it: covered in the sandbox, whatever put them there.
    expect(placed.fence?.hidden).toEqual(["intent", "node_modules"]);
    expect((await isolation.planFor(worktree, undefined)).fence).toBeUndefined();
});

// A checkout that failed to narrow, or kept untracked work in a folder its area has since dropped, holds more than the
// fence; the walk finds it by the fence alone, going down only the paths that lead to the fence's folders.
test("whatever a fenced checkout holds outside its fence is listed for covering, however it got there", async () => {
    const worktree = await mkdtemp(join(tmpdir(), "fenced-wt-"));
    tempDirs.push(worktree);
    for (const dir of ["support/web/src", "support/billing", "finance/q3", `${STATE_DIR}/config`, "refs/sdk", "refs/private"]) {
        await mkdir(join(worktree, dir), { recursive: true });
    }
    await writeFile(join(worktree, "README.md"), "kept by cone mode");
    await writeFile(join(worktree, "finance", "q3", "numbers.csv"), "left behind");
    expect(await hiddenIn(worktree, ["support/web", "refs/sdk"])).toEqual([".intentic", "finance", "refs/private", "support/billing"]);
    // A fence holding the whole workspace covers nothing.
    expect(await hiddenIn(worktree, [""])).toEqual([]);
});

test("a fenced checkout gets the main tree's mirrors only where it has the parent directory", async () => {
    const main = await mkdtemp(join(tmpdir(), "fenced-main-"));
    const worktree = await mkdtemp(join(tmpdir(), "fenced-wt-"));
    tempDirs.push(main, worktree);
    for (const dir of ["node_modules", "support/web/dist", "finance/app/dist"]) {
        await mkdir(join(main, dir), { recursive: true });
    }
    // The sparse checkout holds `support/web` and not `finance`: finance's build output must not come back as a mirror.
    await carry(worktree, ["support/web"]);
    const scoped = createTurnIsolation({ root: main, historyRoot: HISTORY_ROOT, logger: unstubbed<Logger>("logger", { warn: () => {} }) });
    expect((await scoped.planFor(worktree, ["support/web"])).mirrors).toEqual(["node_modules", "support/web/dist"]);
});

// The main checkout keeps the installs and builds of a package since removed: git deletes the tracked files and leaves
// the ignored ones. Mounted into a checkout cut after the removal, each was a ghost directory the turn could neither use
// nor remove, and the mount point it left made the folder look carried to every later turn.
test("an unfenced checkout gets no mirror for a package it does not carry, nor for one an earlier mount point conjured", async () => {
    const main = await mkdtemp(join(tmpdir(), "unfenced-main-"));
    const worktree = await mkdtemp(join(tmpdir(), "unfenced-wt-"));
    tempDirs.push(main, worktree);
    for (const dir of ["node_modules", "_sandbox/kept/node_modules", "_sandbox/kept/dist", "_sandbox/removed/node_modules", "_sandbox/removed/dist", "_ext/gone/web/node_modules"]) {
        await mkdir(join(main, dir), { recursive: true });
    }
    await carry(worktree, ["_sandbox/kept"]);
    // What a turn planned before this held left behind: empty mount points, parents and all, and a symlink-form mirror.
    await mkdir(join(worktree, "_sandbox", "removed", "node_modules"), { recursive: true });
    await symlink(join(main, "_sandbox", "removed", "dist"), join(worktree, "_sandbox", "removed", "dist"));
    await mkdir(join(worktree, "_ext", "gone", "web", "node_modules"), { recursive: true });
    const unfenced = createTurnIsolation({ root: main, historyRoot: HISTORY_ROOT, logger: unstubbed<Logger>("logger", { warn: () => {} }) });
    expect((await unfenced.planFor(worktree, undefined)).mirrors).toEqual(["node_modules", "_sandbox/kept/dist", "_sandbox/kept/node_modules"]);

    // The branch brings the package back: its mirrors come back with it.
    await carry(worktree, ["_sandbox/removed"]);
    expect((await unfenced.planFor(worktree, undefined)).mirrors).toEqual([
        "node_modules",
        "_sandbox/kept/dist",
        "_sandbox/kept/node_modules",
        "_sandbox/removed/dist",
        "_sandbox/removed/node_modules",
    ]);
});

// The checkout keeps `project` on the way down to `project/support`, and `project/dist` is built from every sibling the
// fence leaves out; its dependencies are what `project/support` resolves through, so those still come in.
test("a fenced checkout gets build output only inside its fence, and dependencies on the way down to it", async () => {
    const main = await mkdtemp(join(tmpdir(), "fenced-main-"));
    const worktree = await mkdtemp(join(tmpdir(), "fenced-wt-"));
    tempDirs.push(main, worktree);
    for (const dir of ["dist", "node_modules", "project/dist", "project/node_modules", "project/support/dist", "project/secret/dist"]) {
        await mkdir(join(main, dir), { recursive: true });
    }
    await carry(worktree, ["project/support"]);
    const scoped = createTurnIsolation({ root: main, historyRoot: HISTORY_ROOT, logger: unstubbed<Logger>("logger", { warn: () => {} }) });
    expect((await scoped.planFor(worktree, ["project/support"])).mirrors).toEqual(["node_modules", "project/node_modules", "project/support/dist"]);
});

test("the reference shelf comes back into the worktree, writable, and only when the workspace has one", () => {
    const shelf = { source: `${MAIN_MOUNT}/refs`, target: `${WORKSPACE_ROOT}/refs`, type: "none", options: "bind" } satisfies MountEntry;
    // Without this, a turn comparing against a ref finds no /work/refs at all. Writable: the guidance tells the turn to
    // clone a codebase it studies into the shelf, and the clone belongs on the shared one, not in the worktree.
    expect(mountTable(plan, { ...FACTS, shelf: true })).toContainEqual(shelf);
    expect(mountTable(plan, { ...FACTS, shelf: true }).filter((entry) => entry.target === `${WORKSPACE_ROOT}/refs` && entry.options.split(",").includes("ro"))).toEqual([]);
    // Most workspaces have no shelf, and mounting one that is not there would fail the whole setup.
    expect(mountTable(plan, FACTS)).not.toContainEqual(shelf);
    // A mirror on the shelf is mounted over the main checkout's copy, which exists: nothing is made in the worktree.
    const withShelfMirror = { ...plan, mirrors: [...plan.mirrors, "refs/sdk/node_modules"] };
    expect(mountPointsOf(withShelfMirror, { shelf: true, store: false })).not.toContain(`${HISTORY_ROOT}/worktrees/abc/refs/sdk/node_modules`);
    expect(mountPointsOf(withShelfMirror, { shelf: true, store: false })).toContain(`${HISTORY_ROOT}/worktrees/abc/_apps/web/node_modules`);
});

test("a mirrored tree is a volatile overlay over the main checkout, never a writable bind onto it", () => {
    const table = mountTable(plan, FACTS);
    // pnpm hardlinks sources into node_modules; a writable bind would let a write rewrite the main checkout.
    expect(table).toContainEqual({
        source: "intentic-modules",
        target: `${WORKSPACE_ROOT}/node_modules`,
        type: "overlay",
        options: `lowerdir=${MAIN_MOUNT}/node_modules,upperdir=/history/overlays/abc/node_modules/upper,workdir=/history/overlays/abc/node_modules/work,volatile`,
    });
    // One overlay layer per package path; a nested tree must not share or nest inside the root's layer.
    expect(table).toContainEqual({
        source: "intentic-modules",
        target: `${WORKSPACE_ROOT}/_apps/web/node_modules`,
        type: "overlay",
        options: `lowerdir=${MAIN_MOUNT}/_apps/web/node_modules,upperdir=/history/overlays/abc/_apps%2Fweb%2Fnode_modules/upper,workdir=/history/overlays/abc/_apps%2Fweb%2Fnode_modules/work,volatile`,
    });
    // No leftover bind: a single one would reopen the whole hole.
    expect(table.filter((entry) => entry.source === `${MAIN_MOUNT}/node_modules`)).toEqual([]);
    // Build output uses the same mechanism, or cross-package imports fail to resolve at collection.
    expect(targetsOf(table)).toContain(`${WORKSPACE_ROOT}/_apps/web/dist`);
    // A kernel without volatile overlays mounts them as before.
    expect(mountTable(plan, { ...FACTS, volatile: false }).filter((entry) => entry.options.endsWith(",volatile"))).toEqual([]);
    // The mount points are the worktree's own dirs, made before the holder starts.
    expect(mountPointsOf(plan, FACTS)).toContain(`${HISTORY_ROOT}/worktrees/abc/node_modules`);
});

test("a path that would corrupt the overlay option string is refused rather than mounted wrong", () => {
    // The kernel splits overlay options on `,`/`:`; either character in a path would mount the wrong thing silently.
    expect(() => mountTable({ ...plan, overlays: "/history/overlays/a,b" }, FACTS)).toThrow(/cannot contain/);
});

test("the mount table spells whitespace and backslashes the way fstab reads them back", () => {
    const fstab = fstabOf([{ source: "/a b", target: "/c\td\\e", type: "none", options: "bind" }]);
    expect(fstab).toBe("/a\\040b /c\\011d\\134e none bind 0 0\n");
});

test("the namespace is made private, mounted, announced ready, and only then inhabited", () => {
    const lines = isolationScript(FSTAB).split("\n");
    // Private first, or an isolated turn would rewrite the daemon's own /work; one `mount -a` whose progress readiness
    // reads; `exec`, so the sleep is the pid nsenter targets and not a shell waiting on it.
    expect(lines.slice(0, 3)).toEqual(["set -e", "mount --make-rprivate /", `mount -a --fstab ${shellQuote(FSTAB)} -v`]);
    expect(lines.filter((line) => line.startsWith("mount "))).toHaveLength(2);
    expect(lines.slice(-2)).toEqual([`echo ${ANCHOR_READY}`, "exec sleep infinity"]);
});

// `--wd` resolves before setns and lands on the daemon's own /work, unreachable inside the namespace (this killed Codex
// at startup); `--wdns` resolves after, so /work means the worktree.
test("entrants join the anchor's namespace by pid and start at the workspace root AS THE NAMESPACE SEES IT", () => {
    const { command, args } = nsenterArgv(4321, WORKSPACE_ROOT, "/usr/bin/claude", ["--flag", "value"]);
    expect(command).toBe("nsenter");
    expect(args).toEqual([
        "--mount=/proc/4321/ns/mnt",
        "--wdns=/work",
        "--",
        "env",
        "-u",
        "PWD",
        "-u",
        "OLDPWD",
        "/usr/bin/claude",
        "--flag",
        "value",
    ]);
    expect(args).not.toContain(`--wd=${WORKSPACE_ROOT}`);
});

test("the shell-string form quotes its working dir so a path with a space cannot split the command", () => {
    expect(nsenterPrefix(7, "/work dir")).toBe(`nsenter --mount=/proc/7/ns/mnt --wdns='/work dir' -- env -u PWD -u OLDPWD `);
});

test("a path the agent reports is translated back to the worktree for the daemon", () => {
    expect(inWorktree("/work/intentic/src/x.ts", plan)).toBe("/history/worktrees/abc/intentic/src/x.ts");
    expect(inWorktree("/work", plan)).toBe("/history/worktrees/abc");
    // Outside the root, the same file in both namespaces; a sibling whose name starts with the root's is outside it.
    for (const path of ["/root/.claude/memory/x.md", "/workspace/x", "/mnt/intentic-main/intentic/x.ts"]) {
        expect(inWorktree(path, plan)).toBe(path);
    }
    // Not isolated: the path is left untouched.
    expect(inWorktree("/work/intentic/src/x.ts", undefined)).toBe("/work/intentic/src/x.ts");
    // A repository the conversation only reads is main's own, until it has a checkout of it.
    const reading = { ...plan, siblings: new Map([["video", undefined]]) };
    expect(inWorktree("/work/video/a.ts", reading)).toBe("/work/video/a.ts");
    expect(inWorktree("/work/videos/a.ts", reading)).toBe("/history/worktrees/abc/videos/a.ts");
    expect(inWorktree("/work/video/a.ts", plan)).toBe("/history/worktrees/abc/video/a.ts");
});

// The same mapping backwards, so a daemon-side answer quoted back to the agent never names the real worktree path
// directly, which would read as an instruction to leave the namespace.
test("a path the daemon reports is translated back to the name the agent uses", () => {
    expect(fromWorktree("/history/worktrees/abc/intentic/src/x.ts", plan)).toBe("/work/intentic/src/x.ts");
    expect(fromWorktree("/history/worktrees/abc", plan)).toBe("/work");
    // Already in the agent's naming, outside the root, or not isolated: left as is.
    expect(fromWorktree("/work/intentic/src/x.ts", plan)).toBe("/work/intentic/src/x.ts");
    expect(fromWorktree("/root/.claude/memory/x.md", plan)).toBe("/root/.claude/memory/x.md");
    expect(fromWorktree("/history/worktrees/abc/intentic/src/x.ts", undefined)).toBe("/history/worktrees/abc/intentic/src/x.ts");
    // A sibling worktree sharing a name prefix is still a different conversation's tree.
    expect(fromWorktree("/history/worktrees/abcd/intentic/src/x.ts", plan)).toBe("/history/worktrees/abcd/intentic/src/x.ts");
});

test("re-bound subtrees resolve to the main tree in both namespaces and are never translated", () => {
    // Translating these would send the daemon looking in a worktree with no such file.
    expect(inWorktree("/work/.intentic/records/artifacts/attachments/a.png", plan)).toBe("/work/.intentic/records/artifacts/attachments/a.png");
    expect(inWorktree("/work/_apps/web/node_modules/vue/index.js", plan)).toBe("/work/_apps/web/node_modules/vue/index.js");
    // The staged docs tree is the untracked entry inside the tracked group, shared the same way.
    expect(inWorktree("/work/.intentic/config/docs/root/repo.json", plan)).toBe("/work/.intentic/config/docs/root/repo.json");
    // A path that only starts like a shared one is still worktree content.
    expect(inWorktree("/work/.intentic-notes/x.md", plan)).toBe("/history/worktrees/abc/.intentic-notes/x.md");
});

test("the tracked state slice is the worktree's own, so it moves with the root like any other file", () => {
    // Left untranslated, the edit reaches the live tree with no branch, no land and no author.
    expect(inWorktree("/work/.intentic/config/settings.json", plan)).toBe("/history/worktrees/abc/.intentic/config/settings.json");
    expect(inWorktree("/work/.intentic/config/approvals/post-1.json", plan)).toBe("/history/worktrees/abc/.intentic/config/approvals/post-1.json");
    expect(inWorktree("/work/.intentic/config", plan)).toBe("/history/worktrees/abc/.intentic/config");
    expect(fromWorktree("/history/worktrees/abc/.intentic/config/settings.json", plan)).toBe("/work/.intentic/config/settings.json");
});

// The given packages as a checkout holds them: tracked source only, which is why the mirrored dirs are missing.
const carry = async (worktree: string, packages: readonly string[]): Promise<void> => {
    for (const pkg of packages) {
        await mkdir(join(worktree, pkg), { recursive: true });
        await writeFile(join(worktree, pkg, "package.json"), "{}\n");
    }
};

// A worktree of `root`.
const checkout = async (): Promise<string> => {
    const worktree = await mkdtemp(join(tmpdir(), "isolation-wt-"));
    tempDirs.push(worktree);
    await carry(worktree, ["_apps/web", "_libs/ui"]);
    return worktree;
};

test("dependency and build-output dirs are discovered shallowest-first so a parent never shadows a child", async () => {
    const root = await mkdtemp(join(tmpdir(), "isolation-"));
    tempDirs.push(root);
    await mkdir(join(root, "node_modules"), { recursive: true });
    await mkdir(join(root, "_apps", "web", "node_modules"), { recursive: true });
    // Build output is untracked the same way an install is; a sibling package's import resolves through it.
    for (const dir of MIRRORED_DIRS) {
        await mkdir(join(root, "_libs", "ui", dir), { recursive: true });
    }
    // Never descended into: the walk must not plant a mount inside a dependency tree.
    await mkdir(join(root, "node_modules", "pkg", "node_modules"), { recursive: true });
    // A build cache is deliberately not mirrored: main's tsbuildinfo would wrongly claim to cover it.
    await mkdir(join(root, "_libs", "ui", ".cache"), { recursive: true });

    expect(await mirroredDirs(root, await checkout(), { intoNestedRepos: true })).toEqual([
        "node_modules",
        "_apps/web/node_modules",
        ...[...MIRRORED_DIRS].toSorted().map((dir) => `_libs/ui/${dir}`),
    ]);
});

test("a dir the checkout fills is never mirrored: a tracked build output stays the agent's own", async () => {
    const root = await mkdtemp(join(tmpdir(), "isolation-"));
    tempDirs.push(root);
    await mkdir(join(root, "_libs", "ui", "dist"), { recursive: true });
    await mkdir(join(root, "_libs", "ui", "node_modules"), { recursive: true });

    // The repo tracks this dist already; mirroring it would hide the files the branch exists to change.
    const worktree = await checkout();
    await mkdir(join(worktree, "_libs", "ui", "dist"), { recursive: true });
    await writeFile(join(worktree, "_libs", "ui", "dist", "index.js"), "the agent's own\n");

    expect(await mirroredDirs(root, worktree, { intoNestedRepos: true })).toEqual(["_libs/ui/node_modules"]);
});

// The main tree's nested repo `intent` and, when `linked`, the conversation's own checkout of it: a `.git` pointer to an
// admin dir of that repository, as `worktree add` leaves one.
const nestedRepo = async (root: string, worktree: string, linked: boolean): Promise<void> => {
    await mkdir(join(root, "node_modules"), { recursive: true });
    await mkdir(join(root, "intent", ".git", "worktrees", "c1"), { recursive: true });
    await writeFile(join(root, "intent", ".git", "worktrees", "c1", "commondir"), "../..\n");
    await mkdir(join(root, "intent", "node_modules"), { recursive: true });
    if (linked) {
        await mkdir(join(worktree, "intent"), { recursive: true });
        await writeFile(join(worktree, "intent", ".git"), `gitdir: ${join(root, "intent", ".git", "worktrees", "c1")}\n`);
    }
};

test("a nested repo's dirs belong to its own worktree, not the parent's", async () => {
    const root = await mkdtemp(join(tmpdir(), "isolation-"));
    tempDirs.push(root);
    const worktree = await checkout();
    await nestedRepo(root, worktree, true);

    // The plan spans the whole workspace; a nested worktree wants both its own dirs and the parent's.
    expect(await mirroredDirs(root, worktree, { intoNestedRepos: true })).toEqual(["node_modules", "intent/node_modules"]);
    // The symlink mirror runs per repo; including nested dirs here would plant the link inside the parent's checkout.
    expect(await mirroredDirs(root, worktree, { intoNestedRepos: false })).toEqual(["node_modules"]);
});

// A repo the conversation does not carry is a hole in its root checkout. A mount there is a directory the turn can
// neither remove nor clone over, and mounts main's installs into a clone the agent made for itself.
test("a nested repo the conversation does not carry gets no mounts in the hole its checkout leaves", async () => {
    const root = await mkdtemp(join(tmpdir(), "isolation-"));
    tempDirs.push(root);
    const hole = await checkout();
    await nestedRepo(root, hole, false);
    expect(await mirroredDirs(root, hole, { intoNestedRepos: true })).toEqual(["node_modules"]);

    // The agent's own clone in that hole is another repository, whatever its name.
    const cloned = await checkout();
    await mkdir(join(cloned, "intent", ".git"), { recursive: true });
    expect(await mirroredDirs(root, cloned, { intoNestedRepos: true })).toEqual(["node_modules"]);
});

// Verified against a real overlay: emptying a mirror root's lowerdir is safe, replacing it is fatal and unrecoverable
// in the namespace. Needs CAP_SYS_ADMIN (`overlay` below), guarded there by mirror-roots.mjs.
// One shell program, since the mount only exists inside the namespace that creates it: build the overlay, then run the
// caller's assertions.
const overlayShell = (dir: string, trailer: string): string =>
    [
        "set -e",
        `mount -t overlay probe -o ${shellQuote(`lowerdir=${dir}/lower/dist,upperdir=${dir}/upper,workdir=${dir}/work`)} ${shellQuote(`${dir}/merged`)}`,
        trailer,
    ].join("\n");

const overlayScratch = (): string | undefined => {
    if (!existsSync(HISTORY_ROOT)) {
        return undefined;
    }
    const dir = makeOwnedDir(HISTORY_ROOT, ".overlay-probe-");
    for (const part of ["lower/dist", "upper", "work", "merged"]) {
        mkdirSync(join(dir, part), { recursive: true });
    }
    // The mount is the probe: seccomp can still refuse it even with the capability present.
    const probe = spawnSync("unshare", ["--mount", "--propagation", "private", "sh", "-c", overlayShell(dir, "true")], { timeout: 10_000 });
    if (probe.status === 0) {
        return dir;
    }
    // Reclaimed here, not by `afterEach`, which only owns a scratch a test actually claimed.
    rmSync(dir, { recursive: true, force: true });
    return undefined;
};

const OVERLAY_SCRATCH = overlayScratch();
// Made as the file loads, so removed as it ends: the one test that claims it may not be among those this run was asked for.
afterAll(() => {
    if (OVERLAY_SCRATCH !== undefined) {
        rmSync(OVERLAY_SCRATCH, { recursive: true, force: true });
    }
});
// CI's verify-machine job runs these, in a privileged container with a tmpfs at /history (checks.yml).
const overlay = requires(OVERLAY_SCRATCH !== undefined, `CAP_SYS_ADMIN (an overlay mount) and the history volume at ${HISTORY_ROOT}`, {
    lane: "machine",
});
const listing = (output: string, label: string): string[] =>
    (output.split("\n").find((line) => line.startsWith(`${label}:`)) ?? "")
        .slice(label.length + 1)
        .split(" ")
        .filter(Boolean)
        .toSorted();

test.skipIf(!overlay.runs)(overlay.title("emptying a mirror root keeps the turn's view of it; replacing it empties the turn's view"), () => {
    const dir = OVERLAY_SCRATCH as string;
    tempDirs.push(dir);
    const lower = `${dir}/lower/dist`;
    const merged = `${dir}/merged`;
    const clean = join(repoRoot(import.meta.url), "_tools/scripts/build/clean-outputs.mjs");
    const result = spawnSync(
        "unshare",
        [
            "--mount",
            "--propagation",
            "private",
            "sh",
            "-c",
            overlayShell(
                dir,
                [
                    // The turn's own write, landing in its upper layer.
                    `printf turn > ${shellQuote(`${merged}/turn.js`)}`,
                    // The sanctioned way to clear a dist: the same script every build in this repo now calls.
                    `node ${shellQuote(clean)} ${shellQuote(lower)} > /dev/null`,
                    `printf main > ${shellQuote(`${lower}/main.js`)}`,
                    `echo "emptied: $(ls ${shellQuote(merged)} | tr '\\n' ' ')"`,
                    // The old way: gives the path a new inode.
                    `rm -rf ${shellQuote(lower)} && mkdir ${shellQuote(lower)} && printf main > ${shellQuote(`${lower}/main.js`)}`,
                    `echo "replaced: $(ls ${shellQuote(merged)} | tr '\\n' ' ')"`,
                    // The upper layer is untouched either way; only readdir stops naming the file.
                    `echo "stat: $(cat ${shellQuote(`${merged}/turn.js`)} 2>&1)"`,
                ].join("\n"),
            ),
        ],
        { encoding: "utf8", timeout: 30_000 },
    );
    expect(result.stderr).toBe("");
    // Emptied in place: the lower's new file and the turn's own both survive.
    expect(listing(result.stdout, "emptied")).toEqual(["main.js", "turn.js"]);
    // Replaced: nothing at all survives, not even the turn's own file. This is the outage.
    expect(listing(result.stdout, "replaced")).toEqual([]);
    // A readdir failure, not data loss: the file still opens by name, which is why TS6307 was the symptom.
    expect(result.stdout).toContain("stat: turn");
});

test.skipIf(!overlay.runs)(
    overlay.title("a prepared view mounts in one pass: reads come from main, writes land in the layer, a volatile layer mounts again within its boot"),
    async () => {
        const scratch = makeOwnedDir(HISTORY_ROOT, ".mount-view-");
        tempDirs.push(scratch);
        const main = join(scratch, "main");
        const worktree = join(scratch, "wt");
        const overlays = join(scratch, "overlays");
        mkdirSync(join(main, "node_modules", "pkg"), { recursive: true });
        writeFileSync(join(main, "node_modules", "pkg", "index.js"), "from-main");
        mkdirSync(join(main, "refs", "sdk"), { recursive: true });
        mkdirSync(worktree, { recursive: true });
        const scratchPlan: IsolationPlan = { worktree, root: main, mirrors: ["node_modules"], overlays, fence: undefined };
        const mounted = async () => {
            const view = await prepareMountView(scratchPlan);
            const trailer = [
                `echo ${ANCHOR_READY}`,
                `echo "read: $(cat ${shellQuote(`${main}/node_modules/pkg/index.js`)})"`,
                `echo "seen: $(ls ${shellQuote(`${main}/node_modules`)} | tr '\\n' ' ')"`,
                `printf turn > ${shellQuote(`${main}/node_modules/turn.js`)}`,
                `git init -q ${shellQuote(`${main}/refs/cloned`)} 2>/dev/null && echo "shelf: writable" || echo "shelf: read-only"`,
            ].join("\n");
            try {
                return spawnSync("unshare", ["--mount", "--propagation", "private", "sh", "-c", isolationScript(view.fstab, trailer)], { encoding: "utf8", timeout: 30_000 });
            } finally {
                await view.release();
            }
        };
        const first = await mounted();
        expect(first.stderr).toBe("");
        expect(first.status).toBe(0);
        const lines = first.stdout.split("\n");
        // `mount -v` reports each mount before readiness: the progress the holder's deadline counts.
        const ready = lines.indexOf(ANCHOR_READY);
        expect(lines.slice(0, ready).filter((line) => line.endsWith("successfully mounted")).length).toBeGreaterThan(3);
        expect(first.stdout).toContain("read: from-main");
        // A clone into the shelf lands on the main checkout's, the one every turn reads.
        expect(first.stdout).toContain("shelf: writable");
        expect(existsSync(join(main, "refs", "cloned", ".git", "HEAD"))).toBe(true);
        // The turn's write is the layer's, never the main checkout's.
        expect(existsSync(join(main, "node_modules", "turn.js"))).toBe(false);
        expect(existsSync(join(overlays, "node_modules", "upper", "turn.js"))).toBe(true);
        // The table is gone once the holder has read it.
        expect(existsSync(join(overlays, ".mounts")) ? readdirSync(join(overlays, ".mounts")) : []).toEqual([]);

        // Mounted again in the same boot: the kernel's volatile marker is cleared and the layer kept.
        const again = await mounted();
        expect(again.status).toBe(0);
        expect(again.stdout).toContain("turn.js");

        // A layer an earlier boot last mounted volatile may hold writes that never reached the disk: it starts empty.
        writeFileSync(join(overlays, "node_modules", "volatile-boot"), "an-earlier-boot\n");
        const rebooted = await mounted();
        expect(rebooted.status).toBe(0);
        expect(listing(rebooted.stdout, "seen")).toEqual(["pkg"]);
    },
);

// The read-only view of a repository with no checkout of its own (siblings/), in a namespace the kernel really builds:
// what it lets a turn read, what it refuses, and the checkout taking its place while the turn runs.

const anchors: IsolationAnchor[] = [];
afterEach(() => {
    for (const anchor of anchors.splice(0)) {
        anchor.dispose();
    }
});

const exec = promisify(execFile);
// What a command run in the turn's namespace answers: its output, or the words it failed with.
const inTurn = async (anchor: IsolationAnchor, command: string): Promise<string> => {
    const entry = nsenterArgv(namespaceTargetOf(anchor), anchor.cwd, "sh", ["-c", command]);
    try {
        return (await exec(entry.command, entry.args)).stdout.trim();
    } catch (error) {
        return `failed: ${(error as { stderr: string }).stderr.trim()}`;
    }
};
const COMMIT = "git -c user.name=t -c user.email=t@t commit -q";

test.skipIf(!overlay.runs)(overlay.title("a sibling reads as main has it and refuses every write, git's included, until its checkout takes its place under the running turn"), async () => {
    const base = makeOwnedDir(HISTORY_ROOT, ".lazy-siblings-");
    tempDirs.push(base);
    const logger = unstubbed<Logger>("logger", { warn: () => {} });
    const { work, historyRoot, worktrees } = await lazyWorkspace(base, (root, history) => createTurnIsolation({ root, historyRoot: history, logger }));
    for (const repo of ["alpha", "beta"]) {
        await mkdir(join(work, repo, "node_modules", "pkg"), { recursive: true });
        await writeFile(join(work, repo, "node_modules", "pkg", "index.js"), `${repo}'s install`);
    }
    const { cwd, repos } = await ensureFor(worktrees, "turn", [], ["alpha"]);
    const view = await createTurnIsolation({ root: work, historyRoot, logger }).planFor(cwd, undefined);
    const anchor = await startAnchor(view);
    anchors.push(anchor);
    const beta = join(work, "beta");
    const before = [await sh(beta, "rev-parse", "HEAD"), await sh(beta, "for-each-ref"), await readFile(join(historyRoot, "gits", "beta", "HEAD"), "utf8")];

    // Read, searched and asked of git like any folder of the workspace.
    expect(await inTurn(anchor, `cat ${beta}/file.txt && grep -rl "gamma v1" ${work}/gamma && git -C ${beta} log -1 --format=%s`)).toBe(`beta v1\n${work}/gamma/file.txt\nbeta v1`);
    // Written to in none of the ways a turn writes: a file, an index, a branch, a config, main's git dir by its own path.
    for (const write of [
        `echo x > ${beta}/file.txt`,
        `touch ${beta}/new.txt`,
        `rm ${beta}/file.txt`,
        `echo x > ${beta}/node_modules/pkg/index.js`,
        `git -C ${beta} checkout -q -b mine`,
        `cd ${beta} && ${COMMIT} --allow-empty -m mine`,
        `git -C ${beta} config user.name mine`,
        `echo x > ${historyRoot}/gits/beta/HEAD`,
    ]) {
        expect(await inTurn(anchor, write)).toMatch(/^failed: .*read-only file system/isu);
    }
    // The repository it does work in is its own, installs behind a layer of its own.
    expect(await inTurn(anchor, `cd ${work}/alpha && echo mine > file.txt && echo mine > node_modules/pkg/index.js && ${COMMIT} -am mine && git rev-parse --abbrev-ref HEAD`)).toBe("agent/turn");
    expect(await readFile(join(work, "alpha", "node_modules", "pkg", "index.js"), "utf8")).toBe("alpha's install");

    const joined = await ensureFor(worktrees, "turn", repos, ["beta"]);
    expect(joined.repos.map(({ repo }) => repo)).toEqual(["root", "alpha", "beta"]);
    expect([...(view.siblings?.keys() ?? [])]).toEqual(["delta", "epsilon", "gamma"]);
    expect(view.mirrors).toEqual(["alpha/node_modules", "beta/node_modules"]);
    expect(await inTurn(anchor, `cd ${beta} && echo mine > file.txt && cat node_modules/pkg/index.js && echo mine > node_modules/pkg/index.js && ${COMMIT} -am mine && git rev-parse --abbrev-ref HEAD`)).toBe("beta's installagent/turn");
    expect(await readFile(join(cwd, "beta", "file.txt"), "utf8")).toBe("mine\n");
    expect(await inTurn(anchor, `touch ${work}/gamma/new.txt`)).toMatch(/read-only file system/iu);

    // Main never moved: its files, installs, commit, HEAD and, but for the conversation's own, branches.
    expect(await readFile(join(beta, "file.txt"), "utf8")).toBe("beta v1\n");
    expect(await readFile(join(beta, "node_modules", "pkg", "index.js"), "utf8")).toBe("beta's install");
    await sh(beta, "worktree", "remove", "--force", join(cwd, "beta"));
    await sh(beta, "branch", "-q", "-D", "agent/turn");
    expect([await sh(beta, "rev-parse", "HEAD"), await sh(beta, "for-each-ref"), await readFile(join(historyRoot, "gits", "beta", "HEAD"), "utf8")]).toEqual(before);
    expect(await sh(beta, "status", "--porcelain")).toBe("");
});

test.skipIf(!overlay.runs)(overlay.title("a repository checked out between the plan and the namespace is the turn's own once it runs"), async () => {
    const base = makeOwnedDir(HISTORY_ROOT, ".lazy-siblings-");
    tempDirs.push(base);
    const logger = unstubbed<Logger>("logger", { warn: () => {} });
    const { work, historyRoot, worktrees } = await lazyWorkspace(base, (root, history) => createTurnIsolation({ root, historyRoot: history, logger }));
    const { cwd, repos } = await ensureFor(worktrees, "turn", [], ["alpha"]);
    const view = await createTurnIsolation({ root: work, historyRoot, logger }).planFor(cwd, undefined);
    await ensureFor(worktrees, "turn", repos, ["beta"]);
    const anchor = await startAnchor(view);
    anchors.push(anchor);
    expect(await inTurn(anchor, `echo mine > ${work}/beta/file.txt && cat ${work}/beta/file.txt`)).toBe("mine");
    expect(await readFile(join(work, "beta", "file.txt"), "utf8")).toBe("beta v1\n");
});
