import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { STATE_DIR } from "@intentic/constants";
import { stampSkill } from "../../store/loaded-skills.js";
import { rootExcludes } from "../../workspace/layout/git-layout.js";
import { workspacePaths } from "../../workspace/workspace.js";
import { changedFiles } from "../changes/changes.js";
import { commitRootBaseline, commitWorktreeRemainder, ensureLocalRootRepo, ensureRootRepo, ROOT_BASELINE_CONFIG } from "./root-repo.js";

const exec = promisify(execFile);
const sh = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();

// Checks staged and unstaged together; which side a change lands on is not this file's concern.
const bothSides = async (dir: string): Promise<unknown[]> => {
    const { staged, unstaged } = await changedFiles(dir);
    return [...staged, ...unstaged];
};

const tempDirs: string[] = [];
const tempBase = async (): Promise<{ work: string; historyRoot: string }> => {
    const base = await mkdtemp(join(tmpdir(), "intentic-root-repo-"));
    tempDirs.push(base);
    const work = join(base, "work");
    await mkdir(work, { recursive: true });
    return { work, historyRoot: join(base, "history") };
};
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

test("provision inits /work with a separate git dir, a baseline commit, and the history exclude list", async () => {
    const { work, historyRoot } = await tempBase();
    await writeFile(join(work, "notes.md"), "hello\n");
    await mkdir(join(work, "intent", ".git"), { recursive: true });
    await writeFile(join(work, "intent", "deploy.config.ts"), "v1\n");
    await mkdir(join(work, `${STATE_DIR}`, "config"), { recursive: true });
    await mkdir(join(work, `${STATE_DIR}`, "identity"), { recursive: true });
    await writeFile(join(work, `${STATE_DIR}`, "identity", "owner.json"), "{}\n");

    expect(await ensureRootRepo(workspacePaths(work), historyRoot)).toBe(true);
    await commitRootBaseline(workspacePaths(work));

    expect(await readFile(join(work, ".git"), "utf8")).toBe(`gitdir: ${join(historyRoot, "gits", "root")}\n`);
    expect(await readFile(join(historyRoot, "gits", "root", "info", "exclude"), "utf8")).toBe(`${rootExcludes(["intent"]).join("\n")}\n`);
    expect(await sh(work, "ls-files")).toBe("notes.md");
    expect(await bothSides(work)).toEqual([]);
    expect(await sh(work, "config", "--get", ROOT_BASELINE_CONFIG)).toBe(await sh(work, "rev-parse", "HEAD"));
    expect(await sh(work, "config", "--local", "--get", "core.fileMode")).toBe("false");
});

test("the baseline commits the config slice and still refuses every credential and ledger beside it", async () => {
    const { work, historyRoot } = await tempBase();
    await mkdir(join(work, `${STATE_DIR}`, "local", "browser", "reddit-work"), { recursive: true });
    await mkdir(join(work, `${STATE_DIR}`, "secrets", "auth", "claude"), { recursive: true });
    await mkdir(join(work, `${STATE_DIR}`, "config", "environment.d"), { recursive: true });
    await mkdir(join(work, `${STATE_DIR}`, "records", "sessions", "claude"), { recursive: true });
    await mkdir(join(work, `${STATE_DIR}`, "config", "approvals"), { recursive: true });
    await mkdir(join(work, `${STATE_DIR}`, "config", "workspace-extensions", "rail-demo"), { recursive: true });
    await mkdir(join(work, `${STATE_DIR}`, "records", "approvals"), { recursive: true });
    await mkdir(join(work, `${STATE_DIR}`, "identity"), { recursive: true });
    // Config files: expected to end up tracked.
    await writeFile(join(work, `${STATE_DIR}`, "config", "roles.json"), `[{"id":"work","capabilities":["reddit-work"]}]\n`);
    await writeFile(join(work, `${STATE_DIR}`, "config", "settings.json"), "{}\n");
    await writeFile(join(work, `${STATE_DIR}`, "config", "automations.json"), "[]\n");
    await writeFile(join(work, `${STATE_DIR}`, "config", "environment.custom.Dockerfile"), "RUN echo hi\n");
    await writeFile(join(work, `${STATE_DIR}`, "config", "environment.d", "rust.Dockerfile"), "RUN rustup\n");
    // Agent-authored files: also expected to end up tracked.
    await writeFile(
        join(work, `${STATE_DIR}`, "config", "approvals", "reddit-launch.json"),
        `{"kind":"post","platform":"reddit","status":"proposed"}\n`,
    );
    await writeFile(join(work, `${STATE_DIR}`, "config", "workspace-extensions", "rail-demo", "extension.js"), "export const activate = () => {};\n");
    await writeFile(join(work, `${STATE_DIR}`, "config", "workspace-extensions", "rail-demo", "intentic-extension.json"), `{"name":"rail-demo"}\n`);
    // Consumed queue entry: expected to stay untracked.
    await writeFile(join(work, `${STATE_DIR}`, "records", "approvals", "wake-1.json"), "{}\n");
    // Capabilities: reads like a credential but is tracked (values live in the vault, not here).
    await writeFile(join(work, `${STATE_DIR}`, "config", "capabilities.json"), `[{"id":"reddit-work","kind":"browser","config":{}}]\n`);
    // Credentials and identity: expected to stay untracked.
    await writeFile(join(work, `${STATE_DIR}`, "identity", "owner.json"), "{}\n");
    await writeFile(join(work, `${STATE_DIR}`, "secrets", "auth", "claude", "token.json"), "{}\n");
    await writeFile(join(work, `${STATE_DIR}`, "local", "browser", "reddit-work", "Cookies"), "secret\n");
    // Ledgers: hold no secret but still expected to stay untracked.
    await writeFile(join(work, `${STATE_DIR}`, "records", "workflow-runs.json"), "[]\n");
    await writeFile(join(work, `${STATE_DIR}`, "records", "loops.json"), "[]\n");
    await writeFile(join(work, `${STATE_DIR}`, "records", "sessions", "claude", "turn.jsonl"), "{}\n");

    expect(await ensureRootRepo(workspacePaths(work), historyRoot)).toBe(true);
    await commitRootBaseline(workspacePaths(work));

    expect((await sh(work, "ls-files")).split("\n")).toEqual([
        ".intentic/config/approvals/reddit-launch.json",
        ".intentic/config/automations.json",
        ".intentic/config/capabilities.json",
        ".intentic/config/environment.custom.Dockerfile",
        ".intentic/config/environment.d/rust.Dockerfile",
        ".intentic/config/roles.json",
        ".intentic/config/settings.json",
        ".intentic/config/workspace-extensions/rail-demo/extension.js",
        ".intentic/config/workspace-extensions/rail-demo/intentic-extension.json",
    ]);
    expect(await bothSides(work)).toEqual([]);
});

test("daemon-owned skill files converged before the baseline read clean", async () => {
    const { work, historyRoot } = await tempBase();

    expect(await ensureRootRepo(workspacePaths(work), historyRoot)).toBe(true);
    await mkdir(join(work, ".agents", "skills", "approvals"), { recursive: true });
    await writeFile(join(work, ".agents", "skills", "approvals", "SKILL.md"), "converged\n");
    await commitRootBaseline(workspacePaths(work));

    expect(await sh(work, "ls-files")).toBe(".agents/skills/approvals/SKILL.md");
    expect(await bothSides(work)).toEqual([]);
});

// Simulates a repo dir that reached root's index (`add -f`): a clone staged before the exclude list caught up, or an
// agent's forced add.
const trackNestedRepo = async (work: string, repo: string): Promise<void> => {
    await sh(work, "add", "-f", "-A", "--", repo);
    await sh(work, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "fix: migration");
};
const nestedRepo = async (work: string, repo: string): Promise<string> => {
    const dir = join(work, repo);
    await mkdir(dir, { recursive: true });
    await sh(dir, "init", "-q", "--initial-branch=main");
    await writeFile(join(dir, "app.ts"), "v1\n");
    await sh(dir, "add", "-A");
    await sh(dir, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "one");
    return dir;
};
// `git init` with nothing committed: an embedded repo with unborn HEAD, no sha for root to gitlink from.
const unbornRepo = async (work: string, repo: string): Promise<string> => {
    const dir = join(work, repo);
    await mkdir(dir, { recursive: true });
    await sh(dir, "init", "-q", "--initial-branch=main");
    await writeFile(join(dir, "app.ts"), "v1\n");
    return dir;
};
const commitInNested = async (dir: string): Promise<string> => {
    await writeFile(join(dir, "app.ts"), "v2\n");
    await sh(dir, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-aq", "-m", "two");
    return sh(dir, "rev-parse", "HEAD");
};

test("a nested repo tracked in root's index is untracked and the removal committed", async () => {
    const { work, historyRoot } = await tempBase();
    const nested = await nestedRepo(work, "intent");
    await ensureRootRepo(workspacePaths(work), historyRoot);
    await commitRootBaseline(workspacePaths(work));
    await trackNestedRepo(work, "intent");
    const head = await commitInNested(nested);
    expect(await bothSides(work)).toMatchObject([{ path: "intent", status: "modified" }]);

    expect(await ensureRootRepo(workspacePaths(work), historyRoot)).toBe(false);

    expect(await sh(work, "ls-files")).toBe("");
    expect(await sh(work, "ls-tree", "--name-only", "HEAD")).toBe("");
    expect(await bothSides(work)).toEqual([]);
    expect(await sh(work, "log", "--format=%s")).toBe("chore: untrack nested repositories\nfix: migration\nInitialize workspace");
    expect(await sh(nested, "rev-parse", "HEAD")).toBe(head);
    expect(await readFile(join(nested, "app.ts"), "utf8")).toBe("v2\n");
});

test("untracking a nested repo leaves the user's own staged work staged, and out of the commit", async () => {
    const { work, historyRoot } = await tempBase();
    await writeFile(join(work, "notes.md"), "hello\n");
    await nestedRepo(work, "intent");
    await ensureRootRepo(workspacePaths(work), historyRoot);
    await commitRootBaseline(workspacePaths(work));
    await trackNestedRepo(work, "intent");
    await writeFile(join(work, "notes.md"), "staged edit\n");
    await sh(work, "add", "notes.md");

    await ensureRootRepo(workspacePaths(work), historyRoot);

    expect(await sh(work, "diff", "--cached", "--name-only")).toBe("notes.md");
    expect(await sh(work, "show", "--format=", "--name-status", "HEAD")).toBe("D\tintent");
});

test("skills the sandbox generated and root committed leave the index in one commit, kept on disk; the owner's stay", async () => {
    const { work, historyRoot } = await tempBase();
    await ensureRootRepo(workspacePaths(work), historyRoot);
    await commitRootBaseline(workspacePaths(work));
    const generated = stampSkill("---\nname: lsp\ndescription: Renames.\n---\nRename.\n", "baked-tool");
    for (const [name, text] of [["lsp", generated], ["mine", "---\nname: mine\ndescription: Mine.\n---\nMine.\n"]] as const) {
        await mkdir(join(work, ".agents", "skills", name), { recursive: true });
        await writeFile(join(work, ".agents", "skills", name, "SKILL.md"), text);
        await mkdir(join(work, ".claude", "skills"), { recursive: true });
        await symlink(`../../.agents/skills/${name}`, join(work, ".claude", "skills", name));
    }
    await sh(work, "add", "-f", "-A", "--", ".agents", ".claude");
    await sh(work, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "fix: skill");
    await writeFile(join(work, "notes.md"), "staged\n");
    await sh(work, "add", "notes.md");

    expect(await ensureRootRepo(workspacePaths(work), historyRoot)).toBe(false);

    // The per-skill links went first, with the move to the single link (commitClaudeSkillsMove).
    expect(await sh(work, "ls-files", "--", ".agents", ".claude")).toBe(".agents/skills/mine/SKILL.md");
    expect(await sh(work, "show", "--format=%s", "--name-status", "HEAD")).toBe("chore: untrack skills the sandbox generates\n\nD\t.agents/skills/lsp/SKILL.md");
    expect(await sh(work, "show", "--format=%s", "--name-status", "HEAD~1")).toBe(
        "chore(skills): move .claude/skills to the single .agents/skills link\n\nD\t.claude/skills/lsp\nD\t.claude/skills/mine",
    );
    expect(await sh(work, "status", "--porcelain", "-uall")).toBe("A  notes.md");
    expect(await readFile(join(work, ".claude", "skills", "lsp", "SKILL.md"), "utf8")).toBe(generated);
    // Converged: a second boot finds nothing left to untrack.
    await ensureRootRepo(workspacePaths(work), historyRoot);
    expect(await sh(work, "log", "-1", "--format=%s")).toBe("chore: untrack skills the sandbox generates");
});

// What 2026-10-28's single link left on main: links and the owner's own folders under `.claude/skills`, committed, and a
// Changes list of deletions git would not stage one by one. The boot that brings the link commits the move.
test("the boot that turns .claude/skills into one link commits the move, and leaves the owner's staging alone", async () => {
    const { work, historyRoot } = await tempBase();
    await ensureRootRepo(workspacePaths(work), historyRoot);
    await commitRootBaseline(workspacePaths(work));
    const owned = "---\nname: mine\ndescription: Mine.\n---\nMine.\n";
    await mkdir(join(work, ".agents", "skills", "linked"), { recursive: true });
    await writeFile(join(work, ".agents", "skills", "linked", "SKILL.md"), "---\nname: linked\ndescription: Linked.\n---\nLinked.\n");
    await mkdir(join(work, ".claude", "skills", "mine", "references"), { recursive: true });
    await writeFile(join(work, ".claude", "skills", "mine", "SKILL.md"), owned);
    await writeFile(join(work, ".claude", "skills", "mine", "references", "notes.md"), "notes\n");
    await symlink("../../.agents/skills/linked", join(work, ".claude", "skills", "linked"));
    await sh(work, "add", "-f", "-A", "--", ".agents", ".claude");
    await sh(work, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "skills");
    await writeFile(join(work, "notes.md"), "staged\n");
    await sh(work, "add", "notes.md");

    expect(await ensureRootRepo(workspacePaths(work), historyRoot)).toBe(false);

    expect(await sh(work, "show", "--format=%s", "--name-status", "-M", "HEAD")).toBe(
        [
            "chore(skills): move .claude/skills to the single .agents/skills link",
            "",
            "R100\t.claude/skills/mine/SKILL.md\t.agents/skills/mine/SKILL.md",
            "R100\t.claude/skills/mine/references/notes.md\t.agents/skills/mine/references/notes.md",
            "D\t.claude/skills/linked",
        ].join("\n"),
    );
    expect(await sh(work, "status", "--porcelain", "-uall")).toBe("A  notes.md");
    expect(await readFile(join(work, ".claude", "skills", "mine", "SKILL.md"), "utf8")).toBe(owned);
    // Converged: a second boot finds nothing left to commit.
    await ensureRootRepo(workspacePaths(work), historyRoot);
    expect(await sh(work, "log", "-1", "--format=%s")).toBe("chore(skills): move .claude/skills to the single .agents/skills link");
    expect(await sh(work, "status", "--porcelain", "-uall")).toBe("A  notes.md");
});

// A conversation's own checkout of root, same shape as an agent worktree.
const agentWorktree = async (work: string, branch: string): Promise<string> => {
    const dir = join(dirname(work), branch);
    await sh(work, "worktree", "add", "-q", "-b", branch, dir);
    return dir;
};

test("a conversation's root worktree stages a nested repo but never commits one", async () => {
    const { work, historyRoot } = await tempBase();
    await ensureRootRepo(workspacePaths(work), historyRoot);
    await commitRootBaseline(workspacePaths(work));
    const worktree = await agentWorktree(work, "agent-one");
    // Cloned inside the agent's own tree; the main-checkout exclude discovery never saw it.
    await nestedRepo(worktree, "intent");
    await writeFile(join(worktree, "notes.md"), "agent work\n");

    expect(await commitWorktreeRemainder("root", worktree, "Agent: one", work)).toBe(true);

    expect(await sh(worktree, "show", "--format=", "--name-status", "HEAD")).toBe("A\tnotes.md");
    expect(await sh(worktree, "ls-files")).toBe("notes.md");
    expect(await readFile(join(worktree, "intent", "app.ts"), "utf8")).toBe("v1\n");
});

// What brought a removed connection back: its skill, carried into a running turn's worktree, was unlisted from the shared
// exclude when the owner removed the connection, and the capture committed the carried copy as the agent's work.
test("a generated skill the main tree dropped mid-turn stays out of the worktree's capture; the owner's own skill commits", async () => {
    const { work, historyRoot } = await tempBase();
    await ensureRootRepo(workspacePaths(work), historyRoot);
    await commitRootBaseline(workspacePaths(work));
    const worktree = await agentWorktree(work, "agent-one");
    const generated = stampSkill("---\nname: komodo-192\ndescription: Komodo.\n---\nKomodo.\n", "cli");
    for (const [name, text] of [["komodo-192", generated], ["mine", "---\nname: mine\ndescription: Mine.\n---\nMine.\n"]] as const) {
        await mkdir(join(worktree, ".agents", "skills", name), { recursive: true });
        await writeFile(join(worktree, ".agents", "skills", name, "SKILL.md"), text);
        await mkdir(join(worktree, ".claude", "skills"), { recursive: true });
        await symlink(`../../.agents/skills/${name}`, join(worktree, ".claude", "skills", name));
    }
    await writeFile(join(worktree, "notes.md"), "agent work\n");

    expect(await commitWorktreeRemainder("root", worktree, "Agent: one", work)).toBe(true);

    expect(await sh(worktree, "show", "--format=", "--name-status", "HEAD")).toBe("A\t.agents/skills/mine/SKILL.md\nA\t.claude/skills/mine\nA\tnotes.md");
    expect(await sh(worktree, "status", "--porcelain")).toBe("?? .agents/skills/komodo-192/\n?? .claude/skills/komodo-192");
    expect(await readFile(join(worktree, ".agents", "skills", "komodo-192", "SKILL.md"), "utf8")).toBe(generated);
});

test("an unborn nested repo costs its own gitlink and nothing else: the rest of the remainder still commits", async () => {
    const { work, historyRoot } = await tempBase();
    await ensureRootRepo(workspacePaths(work), historyRoot);
    await commitRootBaseline(workspacePaths(work));
    const worktree = await agentWorktree(work, "agent-one");
    await unbornRepo(worktree, "intent");
    await writeFile(join(worktree, "notes.md"), "agent work\n");

    expect(await commitWorktreeRemainder("root", worktree, "Agent: one", work)).toBe(true);

    expect(await sh(worktree, "show", "--format=", "--name-status", "HEAD")).toBe("A\tnotes.md");
    expect(await sh(worktree, "ls-files")).toBe("notes.md");
    expect(await readFile(join(worktree, "intent", "app.ts"), "utf8")).toBe("v1\n");
    expect(await sh(join(worktree, "intent"), "status", "--porcelain")).toBe("?? app.ts");
});

test("a NESTED repo of the composition survives an unborn repo inside it too", async () => {
    const { work, historyRoot } = await tempBase();
    await ensureRootRepo(workspacePaths(work), historyRoot);
    const app = await nestedRepo(work, "app");
    await unbornRepo(app, "vendor");
    await writeFile(join(app, "feature.ts"), "v1\n");

    expect(await commitWorktreeRemainder("app", app, "Agent: one", work)).toBe(true);

    expect(await sh(app, "ls-files")).toBe("app.ts\nfeature.ts");
});

test("a nested repo a past turn committed is dropped, and the review's span comes back clean", async () => {
    const { work, historyRoot } = await tempBase();
    await ensureRootRepo(workspacePaths(work), historyRoot);
    await commitRootBaseline(workspacePaths(work));
    const worktree = await agentWorktree(work, "agent-one");
    const nested = await nestedRepo(worktree, "intent");
    await trackNestedRepo(worktree, "intent");
    await commitInNested(nested);
    expect(await sh(worktree, "diff", "--name-only", "main")).toBe("intent");

    await writeFile(join(worktree, "notes.md"), "agent work\n");
    expect(await commitWorktreeRemainder("root", worktree, "Agent: one", work)).toBe(true);

    expect(await sh(worktree, "diff", "--name-only", "main")).toBe("notes.md");
    expect(await sh(worktree, "show", "--format=", "--name-status", "HEAD")).toBe("D\tintent\nA\tnotes.md");
});

// What reached main once as `.trun/`, `.htw8/` and `.agent-htw8/`: the capture itself leaves scratch off the branch.
test("a capture of a root holding repositories leaves scratch untracked and commits only the work", async () => {
    const { work, historyRoot } = await tempBase();
    await nestedRepo(work, "intentic");
    await mkdir(join(work, "docs"), { recursive: true });
    await writeFile(join(work, "docs", "guide.md"), "# guide\n");
    await ensureRootRepo(workspacePaths(work), historyRoot);
    await commitRootBaseline(workspacePaths(work));
    const worktree = await agentWorktree(work, "agent-one");
    await mkdir(join(worktree, ".trun"), { recursive: true });
    await writeFile(join(worktree, ".trun", "final.log"), "log\n");
    await writeFile(join(worktree, ".trun", "run.sh"), "bun test\n");
    await writeFile(join(worktree, "repro-display.log"), "log\n");
    await writeFile(join(worktree, ".task-ps.txt"), "scratch\n");
    await writeFile(join(worktree, "docs", "new.md"), "# the work\n");

    expect(await commitWorktreeRemainder("root", worktree, "Agent: one", work)).toBe(true);

    expect(await sh(worktree, "show", "--format=", "--name-status", "HEAD")).toBe("A\tdocs/new.md");
    expect(await sh(worktree, "status", "--porcelain")).toBe(["?? .task-ps.txt", "?? .trun/", "?? repro-display.log"].join("\n"));
});

// GitHub issue #69: the remainder commit took a project's embedded repository as a gitlink, and the Changes panel then
// showed a row for it that no commit could clear.
test("a NESTED repo of the composition records only the checkouts its .gitmodules declares, never a stray one", async () => {
    const { work, historyRoot } = await tempBase();
    await ensureRootRepo(workspacePaths(work), historyRoot);
    const app = await nestedRepo(work, "app");
    await nestedRepo(app, "vendor");
    await nestedRepo(app, "lib");
    await writeFile(join(app, ".gitmodules"), `[submodule "lib"]\n\tpath = lib\n\turl = https://example.com/lib.git\n`);
    await writeFile(join(app, "notes.md"), "mine\n");

    expect(await commitWorktreeRemainder("app", app, "Agent: one", work)).toBe(true);

    expect(await sh(app, "ls-files")).toBe(".gitmodules\napp.ts\nlib\nnotes.md");
    expect(await sh(app, "status", "--porcelain")).toBe("?? vendor/");
});

test("re-ensure is idempotent and heals a deleted .git pointer without a new baseline", async () => {
    const { work, historyRoot } = await tempBase();
    expect(await ensureRootRepo(workspacePaths(work), historyRoot)).toBe(true);
    await commitRootBaseline(workspacePaths(work));
    const head = await sh(work, "rev-parse", "HEAD");

    await rm(join(work, ".git"));
    expect(await ensureRootRepo(workspacePaths(work), historyRoot)).toBe(false);
    expect(await sh(work, "rev-parse", "HEAD")).toBe(head);
    expect(await sh(work, "log", "--format=%s")).toBe("Initialize workspace");
});

// Needs `protocol.file.allow=always`: git 2.38 blocks the local file protocol by default.
const declareSubmodule = async (work: string, source: string, path: string): Promise<void> => {
    await sh(work, "-c", "protocol.file.allow=always", "submodule", "add", "-q", source, path);
    await sh(work, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "feat: add submodule");
};

test("a declared submodule survives the untrack convergence; a stray gitlink beside it does not", async () => {
    const { work, historyRoot } = await tempBase();
    const { work: elsewhere } = await tempBase();
    const upstream = await nestedRepo(elsewhere, "lib");
    await ensureRootRepo(workspacePaths(work), historyRoot);
    await commitRootBaseline(workspacePaths(work));
    await declareSubmodule(work, upstream, "lib");
    await nestedRepo(work, "intent");
    await trackNestedRepo(work, "intent");

    expect(await ensureRootRepo(workspacePaths(work), historyRoot)).toBe(false);

    expect(await sh(work, "ls-files")).toBe(".gitmodules\nlib");
    expect(await sh(work, "ls-tree", "--name-only", "HEAD")).toBe(".gitmodules\nlib");
});

test("a .gitmodules git cannot parse stops the convergence, and the submodule it declares stays committed", async () => {
    const { work, historyRoot } = await tempBase();
    const { work: elsewhere } = await tempBase();
    const upstream = await nestedRepo(elsewhere, "lib");
    await ensureRootRepo(workspacePaths(work), historyRoot);
    await commitRootBaseline(workspacePaths(work));
    await declareSubmodule(work, upstream, "lib");
    await writeFile(join(work, ".gitmodules"), '[submodule "lib"\n\tpath = lib\n');

    await expect(ensureRootRepo(workspacePaths(work), historyRoot)).rejects.toThrow("bad config line");

    expect(await sh(work, "ls-tree", "--name-only", "HEAD")).toBe(".gitmodules\nlib");
});

test("a conversation's root worktree commit spares declared submodules too", async () => {
    const { work, historyRoot } = await tempBase();
    const { work: elsewhere } = await tempBase();
    const upstream = await nestedRepo(elsewhere, "lib");
    await ensureRootRepo(workspacePaths(work), historyRoot);
    await commitRootBaseline(workspacePaths(work));
    await declareSubmodule(work, upstream, "lib");
    await nestedRepo(work, "stray");
    await writeFile(join(work, "notes.md"), "the turn's own work\n");

    expect(await commitWorktreeRemainder("root", work, "Agent: one", work)).toBe(true);

    const listed = await sh(work, "ls-files");
    expect(listed).toContain("lib");
    expect(listed).not.toContain("stray");
});

// 2026-12-21: retiring a conversation's checkout removed the nested checkout standing at a declared submodule's path,
// then captured the root one around it, and the capture committed "the submodule was deleted" onto the branch. A card
// whose work had landed read ready again, and the next land of it refused on the submodule's path.
test("a conversation's checkout that lost a declared submodule's folder commits no removal of it", async () => {
    const { work, historyRoot } = await tempBase();
    const { work: elsewhere } = await tempBase();
    const upstream = await nestedRepo(elsewhere, "lib");
    await ensureRootRepo(workspacePaths(work), historyRoot);
    await commitRootBaseline(workspacePaths(work));
    await declareSubmodule(work, upstream, "lib");
    const worktree = await agentWorktree(work, "agent-one");
    const pointer = await sh(worktree, "rev-parse", "HEAD:lib");
    await rm(join(worktree, "lib"), { recursive: true, force: true });

    // The folder alone: nothing of the conversation's to commit.
    expect(await commitWorktreeRemainder("root", worktree, "Agent: one", work)).toBe(false);
    await writeFile(join(worktree, "notes.md"), "agent work\n");
    expect(await commitWorktreeRemainder("root", worktree, "Agent: one", work)).toBe(true);

    expect(await sh(worktree, "show", "--format=", "--name-status", "HEAD")).toBe("A\tnotes.md");
    expect(await sh(worktree, "rev-parse", "HEAD:lib")).toBe(pointer);
});

test("a submodule a conversation took out, its .gitmodules entry with it, is committed as removed", async () => {
    const { work, historyRoot } = await tempBase();
    const { work: elsewhere } = await tempBase();
    const upstream = await nestedRepo(elsewhere, "lib");
    await ensureRootRepo(workspacePaths(work), historyRoot);
    await commitRootBaseline(workspacePaths(work));
    await declareSubmodule(work, upstream, "lib");
    const worktree = await agentWorktree(work, "agent-one");
    await rm(join(worktree, "lib"), { recursive: true, force: true });
    await rm(join(worktree, ".gitmodules"));

    expect(await commitWorktreeRemainder("root", worktree, "Agent: one", work)).toBe(true);

    expect(await sh(worktree, "show", "--format=", "--name-status", "HEAD")).toBe("D\t.gitmodules\nD\tlib");
});

// The local profile's ensure: the folder is the user's own.

test("local ensure of a folder that is not a repo inits in-tree, excludes state, and takes a baseline", async () => {
    const { work } = await tempBase();
    await writeFile(join(work, "notes.md"), "hello\n");
    await nestedRepo(work, "service");

    expect(await ensureLocalRootRepo(workspacePaths(work))).toBe(true);
    await commitRootBaseline(workspacePaths(work));

    expect(await sh(work, "rev-parse", "--git-dir")).toBe(".git");
    expect(await sh(work, "ls-files")).toBe("notes.md");
    const excludes = await readFile(join(work, ".git", "info", "exclude"), "utf8");
    expect(excludes).toContain("/service/");
    expect(excludes).toContain(`/${STATE_DIR}/`);
});

test("local ensure takes an existing repo exactly as it stands, appending only the state excludes", async () => {
    const { work } = await tempBase();
    const dir = await nestedRepo(work, "theirs");
    await writeFile(join(dir, ".git", "info", "exclude"), "# mine\n*.scratch\n");
    const head = await sh(dir, "rev-parse", "HEAD");

    expect(await ensureLocalRootRepo(workspacePaths(dir))).toBe(false);
    expect(await ensureLocalRootRepo(workspacePaths(dir))).toBe(false);

    expect(await sh(dir, "rev-parse", "HEAD")).toBe(head);
    expect(await sh(dir, "log", "--format=%s")).toBe("one");
    const excludes = await readFile(join(dir, ".git", "info", "exclude"), "utf8");
    expect(excludes).toContain("# mine\n*.scratch\n");
    expect(excludes.match(new RegExp(`/${STATE_DIR}/`, "g"))).toHaveLength(1);
});

test("local ensure never converges a pre-existing repo's gitlinks: submodules are the user's", async () => {
    const { work } = await tempBase();
    const { work: elsewhere } = await tempBase();
    const upstream = await nestedRepo(elsewhere, "lib");
    const dir = await nestedRepo(work, "theirs");
    await declareSubmodule(dir, upstream, "lib");

    expect(await ensureLocalRootRepo(workspacePaths(dir))).toBe(false);

    expect(await sh(dir, "ls-files")).toBe(".gitmodules\napp.ts\nlib");
});
