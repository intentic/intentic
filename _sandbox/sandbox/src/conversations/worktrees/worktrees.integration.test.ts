import { execFile } from "node:child_process";
import { existsSync, lstatSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { STATE_DIR } from "@intentic/constants";
import { defaultGit, gitInit, type GitRunner, gitRunCallers, UNLABELLED_GIT_CALLER, withGitCaller } from "@intentic/base/git";
import { noIsolation } from "./isolation.testing.js";
import { ensureRootRepo } from "../../git/remote/root-repo.js";
import { repoGitDir } from "../../workspace/layout/git-layout.js";
import { createLogger } from "../../logger.js";
import { createPerfTracker } from "../../system/resources/perf.js";
import { opt } from "../../opt.js";
import { workspacePaths } from "../../workspace/workspace.js";
import { createAgentWorktrees } from "./worktrees.js";
import { settledEstimate } from "./build-outputs/build-output-estimate.js";
import { checkoutCost } from "../../system/resources/storage/checkout-cost.js";
import { agentRepoChanges } from "../land/agent-changes.js";
import { isolatedAgent } from "../registry/agents-store.testing.js";

const exec = promisify(execFile);
const sh = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();
const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });
const perf = createPerfTracker(logger);

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

// A production-shaped workspace: /work with a --separate-git-dir root repo and one nested intent role repo, real git
// dirs on the history volume that worktrees must operate over.
const setup = async (
    historySpace?: () => Promise<{ freeBytes: number; totalBytes: number }>,
    git: GitRunner = defaultGit,
): Promise<{ work: string; historyRoot: string; worktrees: ReturnType<typeof createAgentWorktrees> }> => {
    const base = await mkdtemp(join(tmpdir(), "intentic-worktrees-"));
    tempDirs.push(base);
    const work = join(base, "work");
    const historyRoot = join(base, "history");
    const workspace = workspacePaths(work);
    // The nested repo exists before the root repo is ensured, so root's derived exclude list covers /intent/.
    await mkdir(work, { recursive: true });
    const intent = join(workspace.root, "intent");
    await gitInit(intent, repoGitDir(historyRoot, "intent"));
    await writeFile(join(intent, "deploy.config.ts"), "v1\n");
    await sh(intent, "add", "-A");
    await sh(intent, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "intent v1");
    // The root repo: --separate-git-dir on /history plus the derived exclude list.
    await ensureRootRepo(workspace, historyRoot);
    await writeFile(join(work, "CLAUDE.md"), "workspace notes\n");
    await sh(work, "add", "-A");
    await sh(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "baseline");
    const worktrees = createAgentWorktrees(
        {
            workspace,
            worktreesRoot: join(historyRoot, "worktrees"),
            historyRoot,
            isolation: noIsolation(work, historyRoot),
            logger,
            perf,
            ...opt("historySpace", historySpace),
            relocateGitDirs: () => true,
        },
        git,
    );
    return { work, historyRoot, worktrees };
};

test("a scoped checkout never writes excluded trees, is priced by its cone and lands scoped work", async () => {
    const base = await mkdtemp(join(tmpdir(), "intentic-worktrees-scope-"));
    tempDirs.push(base);
    const work = join(base, "work");
    const historyRoot = join(base, "history");
    const workspace = workspacePaths(work);
    await mkdir(work, { recursive: true });
    await ensureRootRepo(workspace, historyRoot);
    await writeFile(join(work, "CLAUDE.md"), "root\n");
    await mkdir(join(work, "needed"), { recursive: true });
    await writeFile(join(work, "needed", "data.json"), "12345\n");
    await mkdir(join(work, "large"), { recursive: true });
    await writeFile(join(work, "large", "never.txt"), "a large excluded payload\n");
    await sh(work, "add", "-A");
    await sh(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "scope fixture");

    const target = join(historyRoot, "worktrees", "scoped", "large", "never.txt");
    let absentImmediatelyAfterAdd = false;
    const observingGit: GitRunner = async (cwd, args, env) => {
        const result = await defaultGit(cwd, args, env);
        if (args.includes("worktree") && args.includes("add") && cwd === work) {
            absentImmediatelyAfterAdd = !existsSync(target);
        }
        return result;
    };
    const worktrees = createAgentWorktrees({
        workspace,
        worktreesRoot: join(historyRoot, "worktrees"),
        historyRoot,
        isolation: noIsolation(work, historyRoot),
        logger,
        perf,
        relocateGitDirs: () => true,
    }, observingGit);

    const scoped = await worktrees.ensure("scoped", [], undefined, undefined, undefined, undefined, undefined, undefined, ["needed"]);
    expect(absentImmediatelyAfterAdd).toBe(true);
    expect(existsSync(join(scoped.cwd, "large", "never.txt"))).toBe(false);
    expect(existsSync(join(scoped.cwd, "needed", "data.json"))).toBe(true);
    expect(await readFile(join(scoped.cwd, "CLAUDE.md"), "utf8")).toBe("root\n");
    expect(scoped.repos.map(({ repo }) => repo)).toEqual(["root"]);

    const baseSha = (await sh(work, "rev-parse", "HEAD"));
    expect(await checkoutCost(work, baseSha, defaultGit, ["needed"])).toBe(Buffer.byteLength("root\n") + Buffer.byteLength("12345\n"));

    await writeFile(join(scoped.cwd, "needed", "data.json"), "changed\n");
    await mkdir(join(scoped.cwd, "large"), { recursive: true });
    await writeFile(join(scoped.cwd, "large", "unexpected.txt"), "explicit out-of-scope write\n");
    await worktrees.retire("scoped", scoped.repos, "scope land");
    expect(await sh(work, "show", "agent/scoped:needed/data.json")).toBe("changed");
    expect(await sh(work, "show", "agent/scoped:large/unexpected.txt")).toBe("explicit out-of-scope write");
});

// One package's installed tree; untracked by design, which a worktree checkout cannot carry.
const deps = async (repo: string, pkg: string): Promise<void> => {
    await mkdir(join(repo, pkg, "node_modules", "dep"), { recursive: true });
    await writeFile(join(repo, pkg, "node_modules", "dep", "index.js"), `dep of ${pkg === "" ? "root" : pkg}\n`);
};

// A repo with dependencies installed like a real one: ignore rule, tracked package dirs, node_modules outside git.
// `rule` is the repo's own, whatever shape it takes; pkg/b stays uninstalled for a later re-ensure.
const install = async (repo: string, rule: string): Promise<void> => {
    await writeFile(join(repo, ".gitignore"), `${rule}\n`);
    for (const pkg of ["pkg/a", "pkg/b"]) {
        await mkdir(join(repo, pkg), { recursive: true });
        await writeFile(join(repo, pkg, "package.json"), "{}\n");
    }
    await sh(repo, "add", "-A");
    await sh(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "packages");
    await deps(repo, "");
    await deps(repo, "pkg/a");
};

test("a supplied snapshot creates every repository at the same captured commits after main moves", async () => {
    const { work, worktrees } = await setup();
    const snapshot = await worktrees.snapshot();

    await writeFile(join(work, "CLAUDE.md"), "new workspace notes\n");
    await sh(work, "add", "-A");
    await sh(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "root moved");
    const intent = join(work, "intent");
    await writeFile(join(intent, "deploy.config.ts"), "v2\n");
    await sh(intent, "add", "-A");
    await sh(intent, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "intent moved");

    const conversation = await worktrees.ensure("c1", [], snapshot);

    expect(conversation.repos).toEqual(snapshot);
    expect(await readFile(join(conversation.cwd, "CLAUDE.md"), "utf8")).toBe("workspace notes\n");
    expect(await readFile(join(conversation.cwd, "intent", "deploy.config.ts"), "utf8")).toBe("v1\n");
});

test("a worktree resolves dependencies through links to the main checkout", async () => {
    const { work, worktrees } = await setup();
    await install(join(work, "intent"), "**/node_modules");

    const conversation = await worktrees.ensure("c1", []);
    const worktree = join(conversation.cwd, "intent");

    expect(lstatSync(join(worktree, "node_modules")).isSymbolicLink()).toBe(true);
    expect(await readlink(join(worktree, "node_modules"))).toBe(join(work, "intent", "node_modules"));
    expect(await readFile(join(worktree, "node_modules", "dep", "index.js"), "utf8")).toBe("dep of root\n");
    expect(await readFile(join(worktree, "pkg", "a", "node_modules", "dep", "index.js"), "utf8")).toBe("dep of pkg/a\n");
    expect(existsSync(join(worktree, "pkg", "b", "node_modules"))).toBe(false);
});

test("a package's build output is mirrored alongside its dependencies", async () => {
    const { work, worktrees } = await setup();
    const intent = join(work, "intent");
    await install(intent, "**/node_modules\n**/dist");
    await mkdir(join(intent, "pkg", "a", "dist"), { recursive: true });
    await writeFile(join(intent, "pkg", "a", "dist", "index.js"), "built\n");

    const conversation = await worktrees.ensure("c1", []);
    const worktree = join(conversation.cwd, "intent");

    expect(await readFile(join(worktree, "pkg", "a", "dist", "index.js"), "utf8")).toBe("built\n");
    expect(await sh(worktree, "status", "--porcelain")).toBe("");
});

test("a tracked build output is left as the checkout's own", async () => {
    const { work, worktrees } = await setup();
    const intent = join(work, "intent");
    await install(intent, "**/node_modules");
    await mkdir(join(intent, "pkg", "a", "dist"), { recursive: true });
    await writeFile(join(intent, "pkg", "a", "dist", "index.js"), "committed\n");
    await sh(intent, "add", "-A");
    await sh(intent, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "dist");

    const conversation = await worktrees.ensure("c1", []);
    const worktree = join(conversation.cwd, "intent");

    expect(lstatSync(join(worktree, "pkg", "a", "dist")).isSymbolicLink()).toBe(false);
    expect(await readFile(join(worktree, "pkg", "a", "dist", "index.js"), "utf8")).toBe("committed\n");
});

test("the mirror stays out of git, so retire cannot commit it onto the branch", async () => {
    const { work, worktrees } = await setup();
    await install(join(work, "intent"), "**/node_modules");
    const conversation = await worktrees.ensure("c1", []);
    expect(await sh(join(conversation.cwd, "intent"), "status", "--porcelain")).toBe("");

    // Real work beside the links, so retire has something to commit.
    await writeFile(join(conversation.cwd, "intent", "deploy.config.ts"), "agent edit\n");
    await worktrees.retire("c1", conversation.repos, "t");

    expect(await sh(join(work, "intent"), "show", "agent/c1:deploy.config.ts")).toBe("agent edit");
    expect(await sh(join(work, "intent"), "ls-tree", "-r", "--name-only", "agent/c1")).not.toContain("node_modules");
});

// `node_modules/` matches directories only, never the symlink a mirror is: the repo's own rule cannot keep one out of
// `git add -A`, and a mirror committed onto the branch blocks every land afterwards with a conflict neither side can
// clear. The exclude file git keeps beside the repo covers the symlink form, so the mirror is safe here too.
test("a repo whose ignore rule is directory-only is mirrored, and the mirror still stays out of git", async () => {
    const { work, worktrees } = await setup();
    await install(join(work, "intent"), "node_modules/");

    const conversation = await worktrees.ensure("c1", []);
    const worktree = join(conversation.cwd, "intent");

    expect(lstatSync(join(worktree, "node_modules")).isSymbolicLink()).toBe(true);
    expect(await readFile(join(worktree, "pkg", "a", "node_modules", "dep", "index.js"), "utf8")).toBe("dep of pkg/a\n");
    expect(await sh(worktree, "status", "--porcelain")).toBe("");

    await writeFile(join(worktree, "deploy.config.ts"), "agent edit\n");
    await worktrees.retire("c1", conversation.repos, "t");

    expect(await sh(join(work, "intent"), "ls-tree", "-r", "--name-only", "agent/c1")).not.toContain("node_modules");
});

// The sequence that stranded a real agent: a namespaced turn leaves an empty mount point where the mirror goes, and
// `node_modules/` DOES match that directory. Reading the ignore answer off it said "safe to link", the link replaced it
// with a symlink the same rule does not match, and the pre-turn `add -A` committed a machine-local path onto the
// branch — which no land can ever apply over the user's own node_modules, by an agent or by hand.
test("a mount point left by a namespaced turn does not make the symlink that replaces it stageable", async () => {
    const { work, historyRoot, worktrees } = await setup();
    await install(join(work, "intent"), "node_modules/");
    const namespaced = createAgentWorktrees({
        workspace: workspacePaths(work),
        worktreesRoot: join(historyRoot, "worktrees"),
        historyRoot,
        isolation: { ...noIsolation(work, historyRoot), available: async () => true },
        logger,
        perf,
    });
    const created = await namespaced.ensure("c1", []);
    const worktree = join(created.cwd, "intent");
    expect(lstatSync(join(worktree, "node_modules")).isDirectory()).toBe(true);

    // The next turn is cwd-only (Codex, ACP, Pi, Cursor): the mount point becomes a symlink.
    await worktrees.ensure("c1", created.repos);

    expect(lstatSync(join(worktree, "node_modules")).isSymbolicLink()).toBe(true);
    expect(await sh(worktree, "status", "--porcelain")).toBe("");

    await writeFile(join(worktree, "deploy.config.ts"), "agent edit\n");
    await worktrees.retire("c1", created.repos, "t");

    expect(await sh(join(work, "intent"), "ls-tree", "-r", "--name-only", "agent/c1")).not.toContain("node_modules");
});

// The exclude file holds the owner's own lines beside the mirrors'; one that exists but cannot be read is never
// replaced, and the links it would have covered are dropped instead.
test("an exclude file that cannot be read is left as it was, and the mirror it would have covered is not linked", async () => {
    const { work, historyRoot, worktrees } = await setup();
    await install(join(work, "intent"), "node_modules/");
    const exclude = join(repoGitDir(historyRoot, "intent"), "info", "exclude");
    await rm(exclude, { force: true });
    // Pointing at itself, so every read fails with ELOOP; git warns and carries on.
    await symlink(exclude, exclude);

    const conversation = await worktrees.ensure("c1", []);

    expect(lstatSync(exclude).isSymbolicLink()).toBe(true);
    expect(existsSync(join(conversation.cwd, "intent", "node_modules"))).toBe(false);
    expect(await sh(join(conversation.cwd, "intent"), "status", "--porcelain")).toBe("");
});

// The repo itself un-ignores the path, and a tracked .gitignore outranks the exclude file, so no link may stand.
test("a repo that un-ignores a mirror path is left unmirrored", async () => {
    const { work, worktrees } = await setup();
    await install(join(work, "intent"), "node_modules/\n!node_modules");

    const conversation = await worktrees.ensure("c1", []);

    expect(existsSync(join(conversation.cwd, "intent", "node_modules"))).toBe(false);
    expect(await sh(join(conversation.cwd, "intent"), "status", "--porcelain")).toBe("");
});

test("re-ensure keeps existing links and mirrors packages installed since the checkout", async () => {
    const { work, worktrees } = await setup();
    const intent = join(work, "intent");
    await install(intent, "**/node_modules");
    const created = await worktrees.ensure("c1", []);

    await deps(intent, "pkg/b");
    const restored = await worktrees.ensure("c1", created.repos);
    const worktree = join(restored.cwd, "intent");

    expect(await readFile(join(worktree, "pkg", "b", "node_modules", "dep", "index.js"), "utf8")).toBe("dep of pkg/b\n");
    expect(await readlink(join(worktree, "node_modules"))).toBe(join(intent, "node_modules"));
    expect(await sh(worktree, "status", "--porcelain")).toBe("");
});

// The mirror's form belongs to the container, not the worktree, which outlives it on /history; ensure converges the
// mirror to the container's current mode.
test("re-ensure converts pre-namespace symlinks into mount points once isolation is available", async () => {
    const { work, historyRoot, worktrees } = await setup();
    const intent = join(work, "intent");
    await install(intent, "**/node_modules");
    const created = await worktrees.ensure("c1", []);
    const worktree = join(created.cwd, "intent");
    expect(lstatSync(join(worktree, "node_modules")).isSymbolicLink()).toBe(true);

    // The container now has CAP_SYS_ADMIN: same worktree, a different isolation mode.
    const isolated = createAgentWorktrees({
        workspace: workspacePaths(work),
        worktreesRoot: join(historyRoot, "worktrees"),
        historyRoot,
        isolation: { ...noIsolation(work, historyRoot), available: async () => true },
        logger,
        perf,
    });
    await isolated.ensure("c1", created.repos);

    const entry = lstatSync(join(worktree, "node_modules"));
    expect(entry.isSymbolicLink()).toBe(false);
    expect(entry.isDirectory()).toBe(true);
    // Empty: the namespace binds the real tree onto it.
    expect(await readdir(join(worktree, "node_modules"))).toEqual([]);
    expect(lstatSync(join(worktree, "pkg", "a", "node_modules")).isDirectory()).toBe(true);
});

// The mirror's form also depends on the turn: only the Claude Code loop enters the namespace, so a Codex, ACP or Pi
// turn, cwd'd into the worktree directly, needs the symlink even when the container could build one.
test("a turn that enters no namespace gets the symlink even where the container could build one", async () => {
    const { work, historyRoot } = await setup();
    const intent = join(work, "intent");
    await install(intent, "**/node_modules");
    const capable = createAgentWorktrees({
        workspace: workspacePaths(work),
        worktreesRoot: join(historyRoot, "worktrees"),
        historyRoot,
        isolation: { ...noIsolation(work, historyRoot), available: async () => true },
        logger,
        perf,
    });

    // The turn about to run enters no namespace, so the mirror must resolve on its own.
    const created = await capable.ensure("c1", [], undefined, false);
    const worktree = join(created.cwd, "intent");
    expect(lstatSync(join(worktree, "node_modules")).isSymbolicLink()).toBe(true);
    expect(await readFile(join(worktree, "node_modules", "dep", "index.js"), "utf8")).toBe("dep of root\n");

    // The next turn is on the Claude Code loop, entering a namespace: back to a mount point.
    await capable.ensure("c1", created.repos, undefined, true);
    const entry = lstatSync(join(worktree, "node_modules"));
    expect(entry.isSymbolicLink()).toBe(false);
    expect(await readdir(join(worktree, "node_modules"))).toEqual([]);
});

test("re-ensure restores the symlink when isolation is lost, but never over a real install", async () => {
    const { work, historyRoot, worktrees } = await setup();
    const intent = join(work, "intent");
    await install(intent, "**/node_modules");
    const isolated = createAgentWorktrees({
        workspace: workspacePaths(work),
        worktreesRoot: join(historyRoot, "worktrees"),
        historyRoot,
        isolation: { ...noIsolation(work, historyRoot), available: async () => true },
        logger,
        perf,
    });
    const created = await isolated.ensure("c1", []);
    const worktree = join(created.cwd, "intent");
    // Real content inside the worktree; the flip back to a symlink must not delete it.
    await writeFile(join(worktree, "pkg", "a", "node_modules", "local.js"), "installed\n");

    await worktrees.ensure("c1", created.repos);

    expect(lstatSync(join(worktree, "node_modules")).isSymbolicLink()).toBe(true);
    expect(await readlink(join(worktree, "node_modules"))).toBe(join(intent, "node_modules"));
    expect(lstatSync(join(worktree, "pkg", "a", "node_modules")).isDirectory()).toBe(true);
    expect(await readFile(join(worktree, "pkg", "a", "node_modules", "local.js"), "utf8")).toBe("installed\n");
});

// A package the checkout never had is not mirrored: there is no directory in the worktree to attach a link to.
test("a package absent from the agent's branch is not mirrored into its worktree", async () => {
    const { work, worktrees } = await setup();
    const intent = join(work, "intent");
    await install(intent, "**/node_modules");
    const created = await worktrees.ensure("c1", []);

    await mkdir(join(intent, "pkg", "later"), { recursive: true });
    await writeFile(join(intent, "pkg", "later", "package.json"), "{}\n");
    await deps(intent, "pkg/later");

    const restored = await worktrees.ensure("c1", created.repos);
    expect(existsSync(join(restored.cwd, "intent", "pkg", "later"))).toBe(false);
});

// Links point at the owner's real dependency trees; teardown must not follow them and delete the installed packages.
test("teardown drops the links without touching the main checkout's dependencies", async () => {
    const { work, worktrees } = await setup();
    const intent = join(work, "intent");
    await install(intent, "**/node_modules");
    const conversation = await worktrees.ensure("c1", []);
    expect(existsSync(join(conversation.cwd, "intent", "node_modules"))).toBe(true);

    await worktrees.remove("c1", conversation.repos);

    expect(existsSync(conversation.cwd)).toBe(false);
    expect(await readFile(join(intent, "node_modules", "dep", "index.js"), "utf8")).toBe("dep of root\n");
    expect(await readFile(join(intent, "pkg", "a", "node_modules", "dep", "index.js"), "utf8")).toBe("dep of pkg/a\n");
});

test("ensure creates the mirrored composition with agent branches and recorded bases", async () => {
    const { work, worktrees } = await setup();
    const conversation = await worktrees.ensure("c1", []);

    expect(conversation.branch).toBe("agent/c1");
    expect(conversation.repos.map((repo) => repo.repo).toSorted()).toEqual(["intent", "root"]);
    // The checkout mirrors /work: the root worktree holds the workspace files; the nested repo mounts inside.
    expect(await readFile(join(conversation.cwd, "CLAUDE.md"), "utf8")).toBe("workspace notes\n");
    expect(await readFile(join(conversation.cwd, "intent", "deploy.config.ts"), "utf8")).toBe("v1\n");
    expect(await sh(conversation.cwd, "branch", "--show-current")).toBe("agent/c1");
    // Bases are the mains' HEAD shas at creation.
    const rootBase = conversation.repos.find((repo) => repo.repo === "root")?.base;
    expect(rootBase).toBe(await sh(work, "rev-parse", "HEAD"));
});

test("worktree edits stay isolated from the main tree", async () => {
    const { work, worktrees } = await setup();
    const conversation = await worktrees.ensure("c1", []);
    await writeFile(join(conversation.cwd, "intent", "deploy.config.ts"), "agent edit\n");
    await writeFile(join(conversation.cwd, "new-file.md"), "agent file\n");

    expect(await sh(work, "status", "--porcelain")).toBe("");
    expect(await sh(join(work, "intent"), "status", "--porcelain")).toBe("");
    expect(existsSync(join(work, "new-file.md"))).toBe(false);
    expect(await readFile(join(work, "intent", "deploy.config.ts"), "utf8")).toBe("v1\n");
});

test("ensure with a recorded composition repairs a deleted .git pointer", async () => {
    const { worktrees } = await setup();
    const created = await worktrees.ensure("c1", []);
    await rm(join(created.cwd, ".git"));

    const repaired = await worktrees.ensure("c1", created.repos);
    expect(repaired.repos).toEqual(created.repos);
    expect(await sh(repaired.cwd, "branch", "--show-current")).toBe("agent/c1");
});

// The directory is gone but main still registers it: plain `worktree add` refuses a "missing but already registered
// worktree", so the checkout only comes back through the override.
test("ensure re-attaches a deleted checkout git still registers, from its surviving branch", async () => {
    const { worktrees } = await setup();
    const created = await worktrees.ensure("c1", []);
    await writeFile(join(created.cwd, "intent", "deploy.config.ts"), "agent edit\n");
    await sh(join(created.cwd, "intent"), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-am", "agent work");
    await rm(created.cwd, { recursive: true, force: true });

    const repaired = await worktrees.ensure("c1", created.repos);
    expect(await sh(repaired.cwd, "branch", "--show-current")).toBe("agent/c1");
    expect(await sh(join(repaired.cwd, "intent"), "branch", "--show-current")).toBe("agent/c1");
    expect(await readFile(join(repaired.cwd, "intent", "deploy.config.ts"), "utf8")).toBe("agent edit\n");
});

test("ensure re-links a checkout a turn re-initialised as a standalone repo, keeping its files", async () => {
    const { work, historyRoot, worktrees } = await setup();
    const created = await worktrees.ensure("c1", []);
    await writeFile(join(created.cwd, "agent-work.md"), "unsaved\n");
    // What an agent's `rm .git && git init` at the checkout root leaves: a repository sharing nothing with main.
    await rm(join(created.cwd, ".git"));
    await exec("git", ["init", "-q", created.cwd]);

    const repaired = await worktrees.ensure("c1", created.repos);
    expect(await sh(repaired.cwd, "branch", "--show-current")).toBe("agent/c1");
    expect(await sh(repaired.cwd, "rev-parse", "--path-format=absolute", "--git-common-dir")).toBe(
        await sh(work, "rev-parse", "--path-format=absolute", "--git-common-dir"),
    );
    expect(await readFile(join(repaired.cwd, "agent-work.md"), "utf8")).toBe("unsaved\n");
    expect(await sh(repaired.cwd, "status", "--porcelain")).toBe("?? agent-work.md");
    // The standalone repository is trashed, never deleted.
    expect((await readdir(join(historyRoot, "trash"))).filter((name) => name.startsWith("root-c1-git-"))).toHaveLength(1);
});

test("relink rebuilds a pointer main already pruned, and answers the repos it could not re-link", async () => {
    const { work, worktrees } = await setup();
    const created = await worktrees.ensure("c1", []);
    await rm(join(created.cwd, "intent", ".git"));
    await sh(join(work, "intent"), "worktree", "prune");

    expect(await worktrees.relink("c1", created.repos)).toEqual([]);
    expect(await sh(join(created.cwd, "intent"), "branch", "--show-current")).toBe("agent/c1");
    expect(await sh(join(created.cwd, "intent"), "status", "--porcelain")).toBe("");

    // No branch left to stand on: nothing to re-link to, so the repo is named and its checkout left as it was.
    await rm(join(created.cwd, "intent", ".git"));
    await sh(join(work, "intent"), "worktree", "prune");
    await sh(join(work, "intent"), "branch", "-D", "agent/c1");
    expect(await worktrees.relink("c1", created.repos)).toEqual(["intent"]);
    expect(existsSync(join(created.cwd, "intent", ".git"))).toBe(false);
});

// targowisko, 2026-11-09: git in the privacy jail wrote the home conversation's record as `/work/<repo>/.git`, and the
// next relink of another conversation ran `worktree repair`, which rewrote the shared checkout into that record.
test("relinking one conversation leaves the shared checkout alone even when another's record names it", async () => {
    const { work, worktrees } = await setup();
    const shared = join(work, "intent");
    const before = await sh(shared, "rev-parse", "--abbrev-ref", "HEAD");
    const home = await worktrees.ensure("home", []);
    const other = await worktrees.ensure("other", []);
    const homeAdmin = (await readFile(join(home.cwd, "intent", ".git"), "utf8")).replace(/^gitdir:\s*/u, "").trim();
    await writeFile(join(homeAdmin, "gitdir"), `${join(shared, ".git")}\n`);
    await rm(join(other.cwd, "intent", ".git"));
    await sh(shared, "worktree", "prune");

    expect(await worktrees.relink("other", other.repos)).toEqual([]);
    expect(await sh(join(other.cwd, "intent"), "branch", "--show-current")).toBe("agent/other");
    expect(await sh(shared, "rev-parse", "--abbrev-ref", "HEAD")).toBe(before);
});

test("remove tears down worktrees and branches; prune leaves a checkout no record names", async () => {
    const { work, historyRoot, worktrees } = await setup();
    const conversation = await worktrees.ensure("c1", []);
    await worktrees.remove("c1", conversation.repos);

    expect(existsSync(conversation.cwd)).toBe(false);
    await expect(sh(work, "rev-parse", "-q", "--verify", "refs/heads/agent/c1")).rejects.toThrow();

    // Unnamed: data this store never held (another storage generation, a hand-made copy), which only its owner deletes.
    const unnamed = join(historyRoot, "worktrees", "ghost");
    await mkdir(unnamed, { recursive: true });
    await writeFile(join(unnamed, "uncommitted.md"), "work\n");
    await worktrees.prune(
        () => ["kept"],
        () => [],
    );
    expect(await readFile(join(unnamed, "uncommitted.md"), "utf8")).toBe("work\n");
});

// Retiring a checkout must cost nothing but the checkout: the branch must capture uncommitted state before the checkout
// is dropped.
test("retire commits the worktree's uncommitted state onto the branch and keeps it", async () => {
    const { work, worktrees } = await setup();
    const conversation = await worktrees.ensure("c1", []);
    await writeFile(join(conversation.cwd, "new-file.md"), "agent file\n");
    await writeFile(join(conversation.cwd, "intent", "deploy.config.ts"), "agent edit\n");

    await worktrees.retire("c1", conversation.repos, "Fix the parser");

    expect(existsSync(conversation.cwd)).toBe(false);
    expect(await sh(work, "rev-parse", "-q", "--verify", "agent/c1")).not.toBe("");
    expect(await sh(work, "show", "agent/c1:new-file.md")).toBe("agent file");
    expect(await sh(join(work, "intent"), "show", "agent/c1:deploy.config.ts")).toBe("agent edit");
    expect(await sh(work, "log", "-1", "--format=%s", "agent/c1")).toBe("Agent: Fix the parser");
    expect(await sh(work, "status", "--porcelain")).toBe("");
});

// Pass 1 commits without the repo lock and pass 2 may queue behind a land for it; a kept job or background process is
// still writing meanwhile. What lands in that window is removed by `worktree remove --force`, so it must reach the branch.
test("retire keeps work written after the first preserve, while the checkout waits for the repo lock", async () => {
    const { work, worktrees } = await setup();
    const conversation = await worktrees.ensure("c1", []);
    const intent = join(work, "intent");
    await writeFile(join(conversation.cwd, "new-file.md"), "agent file\n");
    await writeFile(join(conversation.cwd, "intent", "deploy.config.ts"), "agent edit\n");
    // A land holding both repo locks, so pass 2 queues behind it.
    let release = (): void => undefined;
    const landing = new Promise<void>((resolve) => {
        release = resolve;
    });
    const held = Promise.all(["root", "intent"].map((repo) => worktrees.withRepoLock(repo, () => landing)));

    const retiring = worktrees.retire("c1", conversation.repos, "Fix the parser");
    // Pass 1 is done once both branches carry its commit; a hang bound, not a timing.
    const preserved = async (dir: string): Promise<boolean> =>
        (await sh(dir, "log", "-1", "--format=%s", "agent/c1")) === "Agent: Fix the parser";
    for (const deadline = Date.now() + 10_000; !((await preserved(work)) && (await preserved(intent))); ) {
        expect(Date.now()).toBeLessThan(deadline);
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await writeFile(join(conversation.cwd, "late.md"), "written late\n");
    await writeFile(join(conversation.cwd, "intent", "deploy.config.ts"), "written late\n");
    release();
    await held;
    await retiring;

    expect(existsSync(conversation.cwd)).toBe(false);
    expect(await sh(work, "show", "agent/c1:new-file.md")).toBe("agent file");
    expect(await sh(work, "show", "agent/c1:late.md")).toBe("written late");
    expect(await sh(intent, "show", "agent/c1:deploy.config.ts")).toBe("written late");
});

// The git run holding a repo lock is counted under whoever took it (gitRunCallers), with the lock said once however many
// are nested: filed under the lock's own span name, it hid every taker behind one label.
test("git run under the repo lock is counted under its taker, and a nested lock does not grow the label", async () => {
    const { work, worktrees } = await setup();
    const before = gitRunCallers();
    const delta = (caller: string): number => (gitRunCallers()[caller] ?? 0) - (before[caller] ?? 0);
    await withGitCaller("http probe.land", () =>
        worktrees.withRepoLock("root", async () => {
            await defaultGit(work, ["rev-parse", "HEAD"]);
            await worktrees.withRepoLock("intent", () => defaultGit(join(work, "intent"), ["rev-parse", "HEAD"]));
        }),
    );
    await worktrees.withRepoLock("root", () => defaultGit(work, ["rev-parse", "HEAD"]));
    expect(delta("http probe.land › lock")).toBe(2);
    expect(delta(`${UNLABELLED_GIT_CALLER} › lock`)).toBe(1);
    expect(delta("git.lock.hold")).toBe(0);
});

test("a retired agent's checkout comes back from its branch, with its work", async () => {
    const { worktrees } = await setup();
    const created = await worktrees.ensure("c1", []);
    await writeFile(join(created.cwd, "new-file.md"), "agent file\n");
    await worktrees.retire("c1", created.repos, undefined);

    const restored = await worktrees.ensure("c1", created.repos);
    expect(restored.repos).toEqual(created.repos);
    expect(await sh(restored.cwd, "branch", "--show-current")).toBe("agent/c1");
    expect(await readFile(join(restored.cwd, "new-file.md"), "utf8")).toBe("agent file\n");
    expect(await readFile(join(restored.cwd, "intent", "deploy.config.ts"), "utf8")).toBe("v1\n");
});

test("a retired held child diff reads its parked branch ref without reattaching the checkout", async () => {
    const { work, worktrees } = await setup();
    const opened = await worktrees.ensure("held-child", []);
    await writeFile(join(opened.cwd, "CLAUDE.md"), "held child work\n");
    await worktrees.retire("held-child", opened.repos, "held child");
    const entry = isolatedAgent(opened.repos, { id: "held-child", landing: { conflicts: [] } });
    const root = opened.repos.find(({ repo }) => repo === "root");
    if (root === undefined) {
        throw new Error("test setup did not create the root repo");
    }
    expect(await worktrees.attached("held-child", "root")).toBe(false);
    expect(await agentRepoChanges(worktrees, entry, root, "outstanding")).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: "CLAUDE.md" })]),
    );
    expect(existsSync(worktrees.conversationDir("held-child"))).toBe(false);
    expect(await readFile(join(work, "CLAUDE.md"), "utf8")).toBe("workspace notes\n");
});

// Deleting a nested repo takes `<repo>/.git/worktrees/<name>` with it, leaving a dangling checkout where every git
// command fails; retire reclaims what it can there while preserving the repos that still exist.
test("retire reclaims a checkout whose repository was deleted from the workspace, and still preserves the rest", async () => {
    const { work, worktrees } = await setup();
    // A user-cloned repo keeps its git dir inside it, not on /history, so deleting it deletes the admin area too.
    const vendor = join(work, "vendor");
    await mkdir(vendor, { recursive: true });
    await sh(work, "init", "-q", vendor);
    await writeFile(join(vendor, "lib.ts"), "v1\n");
    await sh(vendor, "add", "-A");
    await sh(vendor, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "vendor v1");
    const conversation = await worktrees.ensure("c1", []);
    expect(conversation.repos.map(({ repo }) => repo)).toContain("vendor");
    await writeFile(join(conversation.cwd, "new-file.md"), "agent file\n");
    await writeFile(join(conversation.cwd, "vendor", "lib.ts"), "agent edit\n");
    await rm(vendor, { recursive: true, force: true });

    await worktrees.retire("c1", conversation.repos, "Fix the parser");

    expect(existsSync(conversation.cwd)).toBe(false);
    expect(await sh(work, "show", "agent/c1:new-file.md")).toBe("agent file");
});

test("retire is a no-op on a clean worktree beyond dropping the checkout", async () => {
    const { work, worktrees } = await setup();
    const conversation = await worktrees.ensure("c1", []);
    const tip = await sh(work, "rev-parse", "agent/c1");

    await worktrees.retire("c1", conversation.repos, "nothing to do");

    expect(existsSync(conversation.cwd)).toBe(false);
    expect(await sh(work, "rev-parse", "agent/c1")).toBe(tip);
});

test("retire takes the branch off refs/heads and ensure puts it back", async () => {
    const { work, worktrees } = await setup();
    const created = await worktrees.ensure("c1", []);
    await writeFile(join(created.cwd, "new-file.md"), "agent file\n");
    const tip = await sh(work, "rev-parse", "agent/c1");

    await worktrees.retire("c1", created.repos, undefined);

    expect(await sh(work, "for-each-ref", "--format=%(refname)", "refs/heads/agent/")).toBe("");
    expect(await sh(join(work, "intent"), "for-each-ref", "--format=%(refname)", "refs/heads/agent/")).toBe("");
    // The branch name in entry.branch is unchanged when parked; only its ref namespace moves.
    expect(await sh(work, "rev-parse", "refs/agent/c1")).toBe(await sh(work, "rev-parse", "agent/c1"));
    expect(await sh(work, "merge-base", "--is-ancestor", tip, "agent/c1")).toBe("");
    expect(await sh(work, "show", "agent/c1:new-file.md")).toBe("agent file");

    // Resuming needs a real branch, not a detached checkout, or the turn's commits would be lost.
    const restored = await worktrees.ensure("c1", created.repos);
    expect(await sh(restored.cwd, "branch", "--show-current")).toBe("agent/c1");
    expect(await sh(work, "for-each-ref", "--format=%(refname)", "refs/agent/")).toBe("");
    expect(await readFile(join(restored.cwd, "new-file.md"), "utf8")).toBe("agent file\n");
});

test("prune parks the branches of agents that are off the board and keeps refs no entry claims", async () => {
    const { work, worktrees } = await setup();
    const archived = await worktrees.ensure("c1", []);
    await worktrees.ensure("c2", []);
    // Simulates an archived branch left on refs/heads instead of parked to refs/agent/.
    await worktrees.retire("c1", archived.repos, undefined);
    await sh(work, "branch", "agent/c1", "refs/agent/c1");
    await sh(work, "update-ref", "-d", "refs/agent/c1");
    // A parked ref no conversation record names: commits this store never held, which only their owner drops.
    const head = await sh(work, "rev-parse", "HEAD");
    await sh(work, "update-ref", "refs/agent/ghost", head);

    await worktrees.prune(
        () => ["c1", "c2"],
        () => ["c1"],
    );

    // The sweep never touches a repo that is still checked out.
    expect(await sh(work, "for-each-ref", "--format=%(refname:short)", "refs/heads/agent/")).toBe("agent/c2");
    expect(await sh(work, "rev-parse", "-q", "--verify", "refs/agent/c1")).not.toBe("");
    expect(await sh(work, "rev-parse", "-q", "--verify", "refs/agent/ghost")).toBe(head);
});

test("remove drops a parked agent's commits, not just its branch", async () => {
    const { work, worktrees } = await setup();
    const created = await worktrees.ensure("c1", []);
    await worktrees.retire("c1", created.repos, undefined);

    // Discarding an archived agent: `branch -D` alone finds nothing and leaves the parked ref behind.
    await worktrees.remove("c1", created.repos);

    await expect(sh(work, "rev-parse", "-q", "--verify", "agent/c1")).rejects.toThrow();
    expect(await sh(join(work, "intent"), "for-each-ref", "--format=%(refname)", "refs/agent/")).toBe("");
});

test("an unborn-HEAD repo with files of its own is excluded from the composition", async () => {
    const { work, historyRoot, worktrees } = await setup();
    const unborn = join(work, "unborn-repo");
    await gitInit(unborn, repoGitDir(historyRoot, "unborn-repo"));
    await writeFile(join(unborn, "draft.txt"), "the owner's to commit\n");

    const conversation = await worktrees.ensure("c1", []);
    expect(conversation.repos.map((repo) => repo.repo)).not.toContain("unborn-repo");
    expect(existsSync(join(conversation.cwd, "unborn-repo"))).toBe(false);
    // Nothing was committed for the owner.
    await expect(sh(unborn, "rev-parse", "-q", "--verify", "HEAD")).rejects.toThrow();
});

// A clone of an empty remote: nothing in the folder but `.git`, so it is given an empty first commit to branch from
// (first-commit.ts) and joins at once, rather than waiting on the owner to commit by hand.
test("an empty unborn repo is given a first commit and joins the composition", async () => {
    const { work, historyRoot, worktrees } = await setup();
    const empty = join(work, "empty-repo");
    await gitInit(empty, repoGitDir(historyRoot, "empty-repo"));

    const conversation = await worktrees.ensure("c1", []);
    expect(conversation.repos.map((repo) => repo.repo)).toContain("empty-repo");
    expect(await sh(empty, "log", "--format=%s", "HEAD")).toBe("Start empty-repo");
    expect(await sh(empty, "ls-tree", "HEAD")).toBe("");
    expect(existsSync(join(conversation.cwd, "empty-repo"))).toBe(true);
});

// `.intentic/config` is tracked by the root repo and checked out here like any file. The untracked state-dir groups
// bind-mount in from the main tree instead (isolation.ts SHARED_STATE_PATHS), so no tracked path sits behind a bind.
test("the versioned state slice is checked out in the worktree and follows a rebase like any tracked file", async () => {
    const { work, worktrees } = await setup();
    await mkdir(join(work, STATE_DIR, "config"), { recursive: true });
    await writeFile(join(work, STATE_DIR, "config", "settings.json"), '{"model":"v1"}\n');
    // No --force: the root repo's derived exclude (ensureRootRepo) already carves this path back into `add -A`.
    await sh(work, "add", "-A");
    await sh(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "config v1");

    const conversation = await worktrees.ensure("c1", []);
    const checkedOut = join(conversation.cwd, STATE_DIR, "config", "settings.json");
    expect(await readFile(checkedOut, "utf8")).toBe('{"model":"v1"}\n');
    // `H`: an ordinary tracked entry, not skip-worktree.
    expect(await sh(conversation.cwd, "ls-files", "-v", `${STATE_DIR}/config/settings.json`)).toBe(`H ${STATE_DIR}/config/settings.json`);
    expect(await sh(conversation.cwd, "status", "--short")).toBe("");

    await writeFile(join(work, STATE_DIR, "config", "settings.json"), '{"model":"v2"}\n');
    await sh(work, "add", "-A");
    await sh(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "config v2");
    await sh(conversation.cwd, "-c", "user.name=t", "-c", "user.email=t@t", "rebase", "main");
    expect(await readFile(checkedOut, "utf8")).toBe('{"model":"v2"}\n');
    expect(await readFile(join(work, STATE_DIR, "config", "settings.json"), "utf8")).toBe('{"model":"v2"}\n');
    expect(await sh(work, "status", "--short")).toBe("");
});

// A selection is the repositories a conversation carries when its role card names them; root is always included, a
// nested repo only when named.
test("a selection creates worktrees for root and the named repositories only", async () => {
    const { worktrees } = await setup();
    const conversation = await worktrees.ensure("c1", [], undefined, undefined, []);

    expect(conversation.repos.map(({ repo }) => repo)).toEqual(["root"]);
    expect(await readFile(join(conversation.cwd, "CLAUDE.md"), "utf8")).toBe("workspace notes\n");
    expect(existsSync(join(conversation.cwd, "intent"))).toBe(false);
    // A name that matches no live repository is ignored.
    const named = await worktrees.ensure("c2", [], undefined, undefined, ["intent", "not-cloned-yet"]);
    expect(named.repos.map(({ repo }) => repo)).toEqual(["root", "intent"]);
});

test("a repo the selection names joins a recorded composition at main's head, and the record says so", async () => {
    const { work, worktrees } = await setup();
    const created = await worktrees.ensure("c1", [], undefined, undefined, []);
    const intent = join(work, "intent");
    await writeFile(join(intent, "deploy.config.ts"), "v2\n");
    await sh(intent, "add", "-A");
    await sh(intent, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "intent moved");

    const widened = await worktrees.ensure("c1", created.repos, undefined, undefined, ["intent"]);

    expect(widened.repos.map(({ repo }) => repo)).toEqual(["root", "intent"]);
    expect(widened.repos.find(({ repo }) => repo === "intent")?.base).toBe(await sh(intent, "rev-parse", "HEAD"));
    expect(await readFile(join(widened.cwd, "intent", "deploy.config.ts"), "utf8")).toBe("v2\n");
    expect(await sh(join(widened.cwd, "intent"), "branch", "--show-current")).toBe("agent/c1");
    // A selection that already matches the record is a no-op returning the record itself.
    expect(await worktrees.ensure("c1", widened.repos, undefined, undefined, ["intent"])).toMatchObject({ repos: widened.repos });
});

test("a repo the selection drops leaves with its work committed onto the branch, and comes back with it", async () => {
    const { work, worktrees } = await setup();
    const created = await worktrees.ensure("c1", []);
    await writeFile(join(created.cwd, "intent", "deploy.config.ts"), "edited by the agent\n");

    const narrowed = await worktrees.ensure("c1", created.repos, undefined, undefined, []);

    expect(narrowed.repos.map(({ repo }) => repo)).toEqual(["root"]);
    expect(existsSync(join(narrowed.cwd, "intent"))).toBe(false);
    // The dropped repo's branch is parked off refs/heads, like a retired agent's.
    const intent = join(work, "intent");
    expect(await sh(intent, "show", "agent/c1:deploy.config.ts")).toBe("edited by the agent");
    expect(await sh(intent, "for-each-ref", "--format=%(refname)", "refs/heads/agent/")).toBe("");
    expect(await readFile(join(intent, "deploy.config.ts"), "utf8")).toBe("v1\n");

    const rejoined = await worktrees.ensure("c1", narrowed.repos, undefined, undefined, ["intent"]);
    expect(rejoined.repos.map(({ repo }) => repo)).toEqual(["root", "intent"]);
    expect(await readFile(join(rejoined.cwd, "intent", "deploy.config.ts"), "utf8")).toBe("edited by the agent\n");
    expect(await sh(join(rejoined.cwd, "intent"), "branch", "--show-current")).toBe("agent/c1");
});

// A branch still on the shelf must not be built over: a fresh `-b` beside it would be what the next park shelves,
// replacing the conversation's own commits there.
test("a repo whose parked branch cannot be unparked stays out, and joins with its work once the unpark succeeds", async () => {
    const { work, historyRoot, worktrees } = await setup();
    const created = await worktrees.ensure("c1", []);
    await writeFile(join(created.cwd, "intent", "deploy.config.ts"), "edited by the agent\n");
    const narrowed = await worktrees.ensure("c1", created.repos, undefined, undefined, []);
    const intent = join(work, "intent");
    const shelved = await sh(intent, "rev-parse", "refs/agent/c1");
    // The unpark's first write, refused as a held ref lock would refuse it.
    const locked: GitRunner = async (dir, args, env) => {
        if (args[0] === "update-ref" && args[1] === "refs/heads/agent/c1") {
            throw Object.assign(new Error("cannot lock ref 'refs/heads/agent/c1'"), { code: 128 });
        }
        return defaultGit(dir, args, env);
    };
    const refusing = createAgentWorktrees(
        { workspace: workspacePaths(work), worktreesRoot: join(historyRoot, "worktrees"), historyRoot, isolation: noIsolation(work, historyRoot), logger, perf },
        locked,
    );

    const refused = await refusing.ensure("c1", narrowed.repos, undefined, undefined, ["intent"]);

    expect(refused.repos.map(({ repo }) => repo)).toEqual(["root"]);
    expect(existsSync(join(refused.cwd, "intent"))).toBe(false);
    expect(await sh(intent, "for-each-ref", "--format=%(refname)", "refs/heads/agent/")).toBe("");
    expect(await sh(intent, "rev-parse", "refs/agent/c1")).toBe(shelved);

    const rejoined = await worktrees.ensure("c1", refused.repos, undefined, undefined, ["intent"]);
    expect(rejoined.repos.map(({ repo }) => repo)).toEqual(["root", "intent"]);
    expect(await readFile(join(rejoined.cwd, "intent", "deploy.config.ts"), "utf8")).toBe("edited by the agent\n");
});

// Taken in rather than left a hole: a repo the checkout does not carry is excluded by the root, so anything a turn wrote
// at its path reached no branch, no review and no land.
test("a conversation with no selection keeps every repo it was born with and takes in one cloned since", async () => {
    const { work, worktrees } = await setup();
    const created = await worktrees.ensure("c1", []);
    const later = join(work, "later");
    await gitInit(later, repoGitDir(join(work, "..", "history"), "later"));
    await writeFile(join(later, "a.txt"), "a\n");
    await sh(later, "add", "-A");
    await sh(later, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "later");

    const again = await worktrees.ensure("c1", created.repos);

    expect(again.repos.slice(0, created.repos.length)).toEqual([...created.repos]);
    expect(again.repos.map(({ repo }) => repo)).toEqual([...created.repos.map(({ repo }) => repo), "later"]);
    expect(await readFile(join(again.cwd, "later", "a.txt"), "utf8")).toBe("a\n");
});

test("a repo still unborn stays out, and joins on the turn after its first commit", async () => {
    const { work, worktrees } = await setup();
    const created = await worktrees.ensure("c1", []);
    const later = join(work, "later");
    await gitInit(later, repoGitDir(join(work, "..", "history"), "later"));
    await writeFile(join(later, "a.txt"), "a\n");

    expect((await worktrees.ensure("c1", created.repos)).repos).toEqual(created.repos);

    await sh(later, "add", "-A");
    await sh(later, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first");
    expect((await worktrees.ensure("c1", created.repos)).repos.map(({ repo }) => repo)).toContain("later");
});

// The fence a conversation inherits from whoever started it, as the checkout itself. The file-tool hook stops a
// misread instruction, not a shell; what is not on disk cannot be read by a tool, a shell, or a script.
test("a fenced conversation's checkout holds its own folders, and the repositories it never reaches are absent", async () => {
    const { work, worktrees } = await setup();
    for (const folder of ["support", "finance"]) {
        await mkdir(join(work, folder), { recursive: true });
        await writeFile(join(work, folder, "notes.md"), `${folder} v1\n`);
    }
    await sh(work, "add", "-A");
    await sh(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "two folders");

    const fenced = await worktrees.ensure("c1", [], undefined, false, undefined, ["support"]);

    expect(await readFile(join(fenced.cwd, "support", "notes.md"), "utf8")).toBe("support v1\n");
    expect(existsSync(join(fenced.cwd, "finance"))).toBe(false);
    // The nested repo the fence never reaches leaves the composition entirely, rather than being checked out empty.
    expect(fenced.repos.map(({ repo }) => repo)).toEqual(["root"]);
    expect(existsSync(join(fenced.cwd, "intent"))).toBe(false);
    // Said back to the caller as the folders themselves, since the turn's sandbox is built from them (isolation.ts):
    // what keeps `finance` out of reach is the fence, whatever the checkout holds.
    expect(fenced.fence).toEqual(["support"]);
    expect((await worktrees.ensure("c2", [], undefined, false, undefined, undefined)).fence).toBeUndefined();
});

// The one thing a partial checkout must not do: make the rest of the tree look deleted. Everything outside the cone
// keeps its index entry, so the commit a fenced turn makes carries the whole tree with its own change on top, and a
// land out of it applies as an edit rather than as a mass deletion.
test("a commit out of a fenced checkout carries the folders it cannot see", async () => {
    const { work, worktrees } = await setup();
    for (const folder of ["support", "finance"]) {
        await mkdir(join(work, folder), { recursive: true });
        await writeFile(join(work, folder, "notes.md"), `${folder} v1\n`);
    }
    await sh(work, "add", "-A");
    await sh(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "two folders");

    const fenced = await worktrees.ensure("c1", [], undefined, false, undefined, ["support"]);
    await writeFile(join(fenced.cwd, "support", "notes.md"), "support v2\n");
    await sh(fenced.cwd, "add", "-A");
    await sh(fenced.cwd, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "fenced edit");

    const tree = await sh(fenced.cwd, "ls-tree", "-r", "--name-only", "HEAD");
    expect(tree.split("\n")).toContain("finance/notes.md");
    expect(await sh(fenced.cwd, "show", "HEAD:support/notes.md")).toBe("support v2");
    expect(await sh(fenced.cwd, "show", "HEAD:finance/notes.md")).toBe("finance v1");
});

// What `attached` is asked for is never "is there a directory here": diff, fileDiff, land and the handoff note all use
// it to decide whether the checkout's HEAD may stand in for the conversation's tip. A checkout the turn moved to a
// branch of its own answers for that branch, so it must read as retired and send those four to the ref instead.
test("attached follows the branch, not the directory: a checkout moved off agent/<id> reads as retired", async () => {
    const { worktrees } = await setup();
    const conversation = await worktrees.ensure("c1", []);
    expect(await worktrees.attached("c1", "root")).toBe(true);
    expect(await worktrees.attached("c1", "intent")).toBe(true);

    await sh(conversation.cwd, "checkout", "-q", "-b", "ci/push-me");
    expect(await worktrees.attached("c1", "root")).toBe(false);
    // Per repo, not per conversation: only the checkout that moved answers differently.
    expect(await worktrees.attached("c1", "intent")).toBe(true);

    // A detached HEAD is on no branch at all, so it is not this conversation's either.
    await sh(conversation.cwd, "checkout", "-q", "--detach");
    expect(await worktrees.attached("c1", "root")).toBe(false);

    await sh(conversation.cwd, "checkout", "-q", "agent/c1");
    expect(await worktrees.attached("c1", "root")).toBe(true);
});

// What the turn-settled invariant and the review both read. Reports where a checkout STANDS; it never moves one, since
// a turn that cut a branch of its own is doing real work and taking its checkout back would take that work's context.
test("elsewhere names the checkouts standing off their own branch, and nothing else", async () => {
    const { worktrees } = await setup();
    const conversation = await worktrees.ensure("c1", []);
    const spans = conversation.repos.map(({ repo }) => ({ repo }));
    expect(await worktrees.elsewhere("c1", spans)).toEqual([]);

    await sh(join(conversation.cwd, "intent"), "checkout", "-q", "-b", "ci/push-me");
    expect(await worktrees.elsewhere("c1", spans)).toEqual([{ repo: "intent", branch: "ci/push-me" }]);

    // On no branch at all: named without one, since there is no name to give.
    await sh(join(conversation.cwd, "intent"), "checkout", "-q", "--detach");
    expect(await worktrees.elsewhere("c1", spans)).toEqual([{ repo: "intent" }]);

    // A repo with no checkout is retired, not strayed: nothing stands anywhere, so there is nothing to report.
    await worktrees.reapRepoCheckout("c1", "intent");
    expect(await worktrees.elsewhere("c1", spans)).toEqual([]);
});

// ensure() used to state `agent/<id>` whatever the checkout was on, which is the claim every caller downstream trusts.
test("ensure reports the checkouts it found standing elsewhere, and still leaves them there", async () => {
    const { worktrees } = await setup();
    const first = await worktrees.ensure("c1", []);
    expect(first.elsewhere).toEqual([]);
    await sh(join(first.cwd, "intent"), "checkout", "-q", "-b", "ci/push-me");

    const again = await worktrees.ensure("c1", first.repos);

    expect(again.elsewhere).toEqual([{ repo: "intent", branch: "ci/push-me" }]);
    // The conversation's own ref is its identity and does not follow the checkout around.
    expect(again.branch).toBe("agent/c1");
    // Reported, not repaired: the checkout is where the turn left it.
    expect(await sh(join(first.cwd, "intent"), "symbolic-ref", "--short", "HEAD")).toBe("ci/push-me");
});

test("disk admission guards fresh, joined and retired checkouts but lets standing ones run", async () => {
    let freeBytes = 100 * 1024 ** 3;
    let reads = 0;
    const { worktrees } = await setup(async () => {
        reads += 1;
        return { freeBytes, totalBytes: 200 * 1024 ** 3 };
    });
    const first = await worktrees.ensure("c1", [], undefined, undefined, []);
    const other = await worktrees.ensure("c3", [], undefined, undefined, []);
    expect(reads).toBe(2);
    freeBytes = 3_100_000_000;
    const standing = await worktrees.ensure("c1", first.repos, undefined, undefined, []);
    expect(standing.repos).toEqual(first.repos);
    expect(reads).toBe(2);
    await expect(worktrees.ensure("c2", [])).rejects.toThrow("The sandbox's disk has 3.1 GB free");
    await expect(worktrees.ensure("sub-automated", [], undefined, undefined, [], undefined, true, null)).rejects.toThrow("The sandbox's disk has 3.1 GB free");
    await expect(worktrees.ensure("sub-automated", [], undefined, undefined, [], undefined, true, null)).rejects.toThrow("The sandbox's disk has 3.1 GB free");
    expect(existsSync(worktrees.conversationDir("c2"))).toBe(false);
    // Each conversation is told once (the next test), so the joined and retired cases are two conversations.
    await expect(worktrees.ensure("c3", other.repos, undefined, undefined, ["intent"])).rejects.toThrow(
        "too little to give this conversation its own copy",
    );
    expect(existsSync(worktrees.worktreeDir("c3", "intent"))).toBe(false);
    await worktrees.retire("c1", first.repos, undefined);
    await expect(worktrees.ensure("c1", first.repos, undefined, undefined, [])).rejects.toThrow(
        "Free space in Settings → Storage, or send again to check it out anyway.",
    );
    expect(existsSync(worktrees.conversationDir("c1"))).toBe(false);
    freeBytes = 100 * 1024 ** 3;
    expect((await worktrees.ensure("c1", first.repos, undefined, undefined, [])).repos).toEqual(first.repos);
});

test("a conversation told of the floor checks out past it on its next try, while another is still told", async () => {
    const { worktrees } = await setup(async () => ({ freeBytes: 3_100_000_000, totalBytes: 200 * 1024 ** 3 }));
    await expect(worktrees.ensure("c1", [], undefined, undefined, [])).rejects.toThrow("The sandbox's disk has 3.1 GB free");
    expect(existsSync(worktrees.conversationDir("c1"))).toBe(false);
    expect((await worktrees.ensure("c1", [], undefined, undefined, [])).cwd).toBe(worktrees.conversationDir("c1"));
    expect(existsSync(worktrees.conversationDir("c1"))).toBe(true);
    await expect(worktrees.ensure("c2", [], undefined, undefined, [])).rejects.toThrow("The sandbox's disk has 3.1 GB free");
});

test("the predicted checkout cost refuses a write even above the free-space floor", async () => {
    const git: GitRunner = async (dir, args) =>
        args[0] === "ls-tree" ? { stdout: "blob 13000000000\n", stderr: "" } : defaultGit(dir, args);
    const { worktrees } = await setup(async () => ({ freeBytes: 10_000_000_000, totalBytes: 100 * 1024 ** 3 }), git);
    await expect(worktrees.ensure("c1", [], undefined, undefined, [])).rejects.toThrow(
        "The sandbox's disk has 10 GB free, too little to give this conversation its own copy of the workspace (about 13 GB).",
    );
    expect(existsSync(worktrees.conversationDir("c1"))).toBe(false);
});

// A runner's mirror only holds the files the runner sends back. Its builds fill the runner's disk, so the build output
// a Rust checkout is priced at here is not counted against this one (2026-11-12: a turn sent to omen was refused for
// rog's disk because of rog's own main `target/`).
test("a runner's mirror is priced by its files alone, not by the builds that run on the runner", async () => {
    const { work, worktrees } = await setup(async () => ({ freeBytes: 25 * 1024 ** 3, totalBytes: 1024 ** 4 }));
    await writeFile(join(work, "Cargo.toml"), "[workspace]\n");
    await sh(work, "add", "-A");
    await sh(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "a cargo workspace");
    // 25 GiB free over a 20 GiB floor: a local checkout's unmeasured Rust build (8 GiB) does not fit, its files do.
    await expect(worktrees.ensure("local", [], undefined, undefined, [])).rejects.toThrow("too little to give this conversation its own copy");
    expect(existsSync(worktrees.conversationDir("local"))).toBe(false);
    const mirror = await worktrees.ensure("mirror", [], undefined, undefined, [], undefined, false);
    expect(existsSync(join(mirror.cwd, "Cargo.toml"))).toBe(true);
    await settledEstimate(work);
});

// A repo that joins while the daemon runs, with git's ordinary in-tree `.git` (`git init`, `git clone`): the boot pass
// that moves git dirs off /work has already run. Its checkouts must still point at /history, since inside an isolated
// turn /work is the conversation's own checkout and `/work/<repo>/.git/worktrees/...` names nothing there.
test("a repo cloned with an in-tree git dir after boot gets its git dir moved off /work before its first checkout", async () => {
    const { work, historyRoot, worktrees } = await setup();
    const created = await worktrees.ensure("c1", []);
    const later = join(work, "later");
    await mkdir(later, { recursive: true });
    await sh(later, "init", "-q", "-b", "main");
    await writeFile(join(later, "a.txt"), "a\n");
    await sh(later, "add", "-A");
    await sh(later, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "later");

    const again = await worktrees.ensure("c1", created.repos);
    const fresh = await worktrees.ensure("c2", []);

    const gitDir = repoGitDir(historyRoot, "later");
    expect(await readFile(join(later, ".git"), "utf8")).toBe(`gitdir: ${gitDir}\n`);
    for (const cwd of [again.cwd, fresh.cwd]) {
        expect(await readFile(join(cwd, "later", ".git"), "utf8")).toMatch(new RegExp(`^gitdir: ${gitDir}/worktrees/`));
        expect(await sh(join(cwd, "later"), "log", "--format=%s", "-1")).toBe("later");
    }
    expect(await sh(later, "log", "--format=%s", "-1")).toBe("later");
});

// The state the bug left behind: checkouts already made while the repo's git dir was still in-tree.
test("checkouts made while a repo's git dir was in-tree are re-pointed at /history when it moves", async () => {
    const { work, historyRoot, worktrees } = await setup();
    const later = join(work, "later");
    await mkdir(later, { recursive: true });
    await sh(later, "init", "-q", "-b", "main");
    await writeFile(join(later, "a.txt"), "a\n");
    await sh(later, "add", "-A");
    await sh(later, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "later");
    // Made the way the daemon made it before the fix: `worktree add` against the in-tree git dir.
    const stale = join(historyRoot, "worktrees", "c0", "later");
    await mkdir(join(historyRoot, "worktrees", "c0"), { recursive: true });
    await sh(later, "worktree", "add", "-q", "-b", "agent/c0", stale, "HEAD");
    expect(await readFile(join(stale, ".git"), "utf8")).toContain(join(later, ".git", "worktrees"));

    await worktrees.ensure("c1", []);

    const gitDir = repoGitDir(historyRoot, "later");
    expect(await readFile(join(stale, ".git"), "utf8")).toMatch(new RegExp(`^gitdir: ${gitDir}/worktrees/`));
    expect(await sh(stale, "rev-parse", "--abbrev-ref", "HEAD")).toBe("agent/c0");
    expect(await sh(stale, "status", "--porcelain")).toBe("");
});

// A local daemon runs over the user's own folder, whose git dirs are theirs: nothing moves, as at its boot.
test("a local daemon leaves a repo that joined after boot with its in-tree git dir", async () => {
    const { work, historyRoot } = await setup();
    const local = createAgentWorktrees({
        workspace: workspacePaths(work),
        worktreesRoot: join(historyRoot, "worktrees"),
        historyRoot,
        isolation: noIsolation(work, historyRoot),
        logger,
        perf,
        relocateGitDirs: () => false,
    });
    const later = join(work, "later");
    await mkdir(later, { recursive: true });
    await sh(later, "init", "-q", "-b", "main");
    await writeFile(join(later, "a.txt"), "a\n");
    await sh(later, "add", "-A");
    await sh(later, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "later");

    await local.ensure("c1", []);

    expect(lstatSync(join(later, ".git")).isDirectory()).toBe(true);
});

// A conversation that cloned a repository into its own checkout before the workspace had it: when the workspace clones
// it too, the repo joins the conversation over that clone instead of failing every turn on `already exists`.
test("a repo the conversation cloned for itself joins over that clone, its files carried and its history kept aside", async () => {
    const { work, historyRoot, worktrees } = await setup();
    const created = await worktrees.ensure("c1", []);
    // The turn's own clone, standing in the hole the root checkout leaves for a repo of that name.
    const own = join(created.cwd, "later");
    await mkdir(own, { recursive: true });
    await sh(own, "init", "-q", "-b", "main");
    await writeFile(join(own, "a.txt"), "the agent's edit\n");
    await writeFile(join(own, "new.txt"), "the agent's new file\n");
    await sh(own, "add", "-A");
    await sh(own, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "agent's own commit");
    const later = join(work, "later");
    await gitInit(later, repoGitDir(historyRoot, "later"));
    await writeFile(join(later, "a.txt"), "a\n");
    await sh(later, "add", "-A");
    await sh(later, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "later");

    const again = await worktrees.ensure("c1", created.repos);

    expect(again.repos.map(({ repo }) => repo)).toContain("later");
    expect(await sh(own, "rev-parse", "--abbrev-ref", "HEAD")).toBe("agent/c1");
    expect(await sh(own, "status", "--porcelain")).toBe("M a.txt\n?? new.txt");
    // The clone's own commits are not thrown away: its git dir waits in the trash.
    const kept = (await readdir(join(historyRoot, "trash"))).filter((name) => name.startsWith("later-c1-git-"));
    expect(kept).toHaveLength(1);
    expect(await sh(join(historyRoot, "trash", kept[0] ?? ""), "log", "--format=%s", "-1")).toBe("agent's own commit");
});

test("a checkout git refuses over the conversation's own clone leaves that clone exactly as it was", async () => {
    let refuse = true;
    const git: GitRunner = async (dir, args) => {
        if (refuse && args.includes("worktree") && args.includes("add") && dir.endsWith("/later")) {
            throw Object.assign(new Error("refused"), { code: 128 });
        }
        return defaultGit(dir, args);
    };
    const { work, historyRoot, worktrees } = await setup(undefined, git);
    const created = await worktrees.ensure("c1", []);
    const own = join(created.cwd, "later");
    await mkdir(own, { recursive: true });
    await sh(own, "init", "-q", "-b", "main");
    await writeFile(join(own, "a.txt"), "the agent's edit\n");
    await sh(own, "add", "-A");
    await sh(own, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "agent's own commit");
    const later = join(work, "later");
    await gitInit(later, repoGitDir(historyRoot, "later"));
    await writeFile(join(later, "a.txt"), "a\n");
    await sh(later, "add", "-A");
    await sh(later, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "later");

    await expect(worktrees.ensure("c1", created.repos)).rejects.toThrow("refused");

    expect(await sh(own, "log", "--format=%s", "-1")).toBe("agent's own commit");
    expect(await readFile(join(own, "a.txt"), "utf8")).toBe("the agent's edit\n");
    refuse = false;
    expect((await worktrees.ensure("c1", created.repos)).repos.map(({ repo }) => repo)).toContain("later");
    expect(await sh(own, "rev-parse", "--abbrev-ref", "HEAD")).toBe("agent/c1");
});
