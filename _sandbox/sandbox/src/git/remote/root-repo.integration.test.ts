import { mkdir, readFile, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { stampSkill } from "../../store/loaded-skills.js";
import { repoGitDir, rootExcludes } from "../../workspace/layout/git-layout.js";
import { workspacePaths } from "../../workspace/workspace.js";
import { commit, newRepo, sh, tempDir, write } from "../git.testing.js";
import { commitRootBaseline, commitWorktreeRemainder, ensureLocalRootRepo, ensureRootRepo, ROOT_BASELINE_CONFIG } from "./root-repo.js";

const head = (dir: string): Promise<string> => sh(dir, "rev-parse", "HEAD");
const status = (dir: string): Promise<string> => sh(dir, "status", "--porcelain", "-uall");
const files = (dir: string): Promise<string> => sh(dir, "ls-files");
// The paths a commit brought.
const landed = (dir: string, commitish = "HEAD"): Promise<string> => sh(dir, "show", "--format=", "--name-status", commitish);

// A workspace root holding `given`, booted once and its baseline taken.
const booted = async (given: Record<string, string> = {}) => {
    const base = await tempDir();
    const [work, historyRoot] = [join(base, "work"), join(base, "history")];
    await mkdir(work);
    await write(work, given);
    const boot = () => ensureRootRepo(workspacePaths(work), historyRoot);
    expect(await boot()).toBe(true);
    await commitRootBaseline(workspacePaths(work));
    return {
        work,
        historyRoot,
        boot,
        // A conversation's own checkout of root, and the capture of what is in it.
        copy: async () => {
            const dir = join(base, "agent-one");
            await sh(work, "worktree", "add", "-q", "-b", "agent-one", dir);
            return { dir, capture: () => commitWorktreeRemainder("root", dir, "Agent: one", work) };
        },
    };
};

// `git init` with nothing committed: no sha for a gitlink to name.
const unbornRepo = async (dir: string): Promise<void> => {
    await write(dir, { "app.ts": "v1\n" });
    await sh(dir, "init", "-q");
};

// Needs `protocol.file.allow=always`: git 2.38 blocks the local file protocol by default.
const declareSubmodule = async (work: string): Promise<void> => {
    const lib = await newRepo(join(await tempDir(), "lib"));
    await sh(work, "-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, "lib");
    await commit(work, {}, "feat: add submodule");
};

const skill = (name: string): string => `---\nname: ${name}\ndescription: A skill.\n---\nIt.\n`;
const linkSkill = async (dir: string, name: string): Promise<void> => {
    await mkdir(join(dir, ".claude", "skills"), { recursive: true });
    await symlink(`../../.agents/skills/${name}`, join(dir, ".claude", "skills", name));
};

test("the baseline commits the root's files and the config slice, and refuses every credential, ledger and nested repo beside them", async () => {
    const config = {
        [`${STATE_DIR}/config/approvals/reddit-launch.json`]: `{"kind":"post"}\n`,
        // Reads like a credential but is tracked: values live in the vault, not here.
        [`${STATE_DIR}/config/capabilities.json`]: `[{"id":"reddit-work"}]\n`,
        [`${STATE_DIR}/config/environment.d/rust.Dockerfile`]: "RUN rustup\n",
        [`${STATE_DIR}/config/settings.json`]: "{}\n",
        [`${STATE_DIR}/config/workspace-extensions/rail-demo/extension.js`]: "export const activate = () => {};\n",
    };
    const { work, historyRoot } = await booted({
        ...config,
        "notes.md": "hello\n",
        "intent/.git/HEAD": "",
        "intent/deploy.config.ts": "v1\n",
        [`${STATE_DIR}/identity/owner.json`]: "{}\n",
        [`${STATE_DIR}/secrets/auth/claude/token.json`]: "{}\n",
        [`${STATE_DIR}/local/browser/reddit-work/Cookies`]: "secret\n",
        [`${STATE_DIR}/records/approvals/wake-1.json`]: "{}\n",
        [`${STATE_DIR}/records/loops.json`]: "[]\n",
        [`${STATE_DIR}/records/sessions/claude/turn.jsonl`]: "{}\n",
    });
    expect((await files(work)).split("\n")).toEqual([...Object.keys(config), "notes.md"]);
    expect(await status(work)).toBe("");
    expect(await readFile(join(work, ".git"), "utf8")).toBe(`gitdir: ${repoGitDir(historyRoot, "root")}\n`);
    expect(await readFile(join(repoGitDir(historyRoot, "root"), "info", "exclude"), "utf8")).toBe(`${rootExcludes(["intent"]).join("\n")}\n`);
    expect(await sh(work, "config", "--get", ROOT_BASELINE_CONFIG)).toBe(await head(work));
});

test("a later boot heals a deleted .git pointer without a new baseline", async () => {
    const { work, boot } = await booted();
    const baseline = await head(work);
    await rm(join(work, ".git"));
    expect(await boot()).toBe(false);
    expect(await head(work)).toBe(baseline);
});

test("a nested repo tracked in root's index is untracked and the removal committed, the owner's staged work left staged and declared submodules kept", async () => {
    const { work, boot } = await booted({ "notes.md": "hello\n" });
    await declareSubmodule(work);
    const nested = await newRepo(join(work, "intent"));
    // A clone staged before the exclude list caught up, or an agent's forced add; then a commit of its own.
    await sh(work, "add", "-f", "-A", "--", "intent");
    await commit(work, {}, "fix: migration");
    const inner = await commit(nested, { "app.ts": "v2\n" });
    await write(work, { "notes.md": "staged edit\n" });
    await sh(work, "add", "notes.md");

    expect(await boot()).toBe(false);

    expect(await sh(work, "log", "-2", "--format=%s")).toBe("chore: untrack nested repositories\nfix: migration");
    expect(await landed(work)).toBe("D\tintent");
    expect([await files(work), await status(work)]).toEqual([".gitmodules\nlib\nnotes.md", "M  notes.md"]);
    expect(await head(nested)).toBe(inner);
});

test("a .gitmodules git cannot parse stops the convergence, and the submodule it declares stays committed", async () => {
    const { work, boot } = await booted();
    await declareSubmodule(work);
    await write(work, { ".gitmodules": '[submodule "lib"\n\tpath = lib\n' });
    await expect(boot()).rejects.toThrow("bad config line");
    expect(await sh(work, "ls-tree", "--name-only", "HEAD")).toBe(".gitmodules\nlib");
});

// Trees from before 2026-10-28: generated skills committed, a link per skill under `.claude/skills`, and the owner's own
// folders there, which the single link left as a Changes list of deletions git would not stage one by one.
test("the boot that turns .claude/skills into one link commits the move, then drops the skills the sandbox generates, once", async () => {
    const { work, boot } = await booted();
    const generated = stampSkill(skill("lsp"), "baked-tool");
    await write(work, { ".agents/skills/lsp/SKILL.md": generated, ".agents/skills/linked/SKILL.md": skill("linked"), ".claude/skills/mine/SKILL.md": skill("mine") });
    await linkSkill(work, "lsp");
    await linkSkill(work, "linked");
    await sh(work, "add", "-f", "-A", "--", ".agents", ".claude");
    await commit(work, {}, "skills");
    await write(work, { "notes.md": "staged\n" });
    await sh(work, "add", "notes.md");

    expect(await boot()).toBe(false);

    const converged = await head(work);
    expect(await sh(work, "log", "-2", "--format=%s")).toBe("chore: untrack skills the sandbox generates\nchore(skills): move .claude/skills to the single .agents/skills link");
    expect(await landed(work)).toBe("D\t.agents/skills/lsp/SKILL.md");
    expect(await landed(work, "HEAD~1")).toBe("R100\t.claude/skills/mine/SKILL.md\t.agents/skills/mine/SKILL.md\nD\t.claude/skills/linked\nD\t.claude/skills/lsp");
    expect(await status(work)).toBe("A  notes.md");
    expect(await readFile(join(work, ".claude", "skills", "lsp", "SKILL.md"), "utf8")).toBe(generated);
    expect(await readFile(join(work, ".claude", "skills", "mine", "SKILL.md"), "utf8")).toBe(skill("mine"));
    await boot();
    expect(await head(work)).toBe(converged);
});

describe("a conversation's own checkout captured", () => {
    test("commits the work, never a repo cloned or made inside it, and drops one a past turn committed", async () => {
        const { copy } = await booted();
        const { dir, capture } = await copy();
        await newRepo(join(dir, "past"));
        await sh(dir, "add", "-f", "-A", "--", "past");
        await commit(dir, {}, "a past turn");
        await newRepo(join(dir, "cloned"));
        await unbornRepo(join(dir, "unborn"));
        await write(dir, { "notes.md": "agent work\n" });
        expect(await capture()).toBe(true);
        expect(await landed(dir)).toBe("A\tnotes.md\nD\tpast");
        expect(await files(dir)).toBe("notes.md");
        expect(await sh(join(dir, "unborn"), "status", "--porcelain")).toBe("?? app.ts");
    });

    // What brought a removed connection back: its skill, carried into a running turn's worktree, was unlisted from the
    // shared exclude when the owner removed the connection, and the capture committed the copy as the agent's work.
    test("leaves out a generated skill the main tree dropped mid-turn; the owner's own skill commits", async () => {
        const { copy } = await booted();
        const { dir, capture } = await copy();
        await write(dir, { ".agents/skills/komodo-192/SKILL.md": stampSkill(skill("komodo-192"), "cli"), ".agents/skills/mine/SKILL.md": skill("mine") });
        await linkSkill(dir, "komodo-192");
        await linkSkill(dir, "mine");
        expect(await capture()).toBe(true);
        expect(await landed(dir)).toBe("A\t.agents/skills/mine/SKILL.md\nA\t.claude/skills/mine");
        expect(await status(dir)).toBe("?? .agents/skills/komodo-192/SKILL.md\n?? .claude/skills/komodo-192");
    });

    // What reached main once as `.trun/`, `.htw8/` and `.agent-htw8/`.
    test("of a root holding repositories, leaves scratch untracked", async () => {
        const { work, boot, copy } = await booted({ "docs/guide.md": "# guide\n" });
        await newRepo(join(work, "intentic"));
        await boot();
        const { dir, capture } = await copy();
        await write(dir, { ".trun/run.sh": "bun test\n", "repro-display.log": "log\n", ".task-ps.txt": "scratch\n", "docs/new.md": "# the work\n" });
        expect(await capture()).toBe(true);
        expect(await landed(dir)).toBe("A\tdocs/new.md");
        expect(await status(dir)).toBe("?? .task-ps.txt\n?? .trun/run.sh\n?? repro-display.log");
    });

    // 2026-12-21: retiring a conversation's checkout removed the nested checkout standing at a declared submodule's path,
    // then captured the root one around it, and the capture committed "the submodule was deleted" onto the branch.
    test("that lost a declared submodule's folder commits no removal of it, unless its .gitmodules entry went too", async () => {
        const { work, copy } = await booted();
        await declareSubmodule(work);
        const { dir, capture } = await copy();
        await rm(join(dir, "lib"), { recursive: true });
        expect(await capture()).toBe(false);
        await write(dir, { "notes.md": "agent work\n" });
        expect(await capture()).toBe(true);
        expect(await landed(dir)).toBe("A\tnotes.md");
        await write(dir, { ".gitmodules": undefined });
        expect(await capture()).toBe(true);
        expect(await landed(dir)).toBe("D\t.gitmodules\nD\tlib");
    });
});

// GitHub issue #69: the remainder commit took a project's embedded repository as a gitlink, and the Changes panel then
// showed a row for it that no commit could clear.
test("a nested repo's capture records only the checkouts its .gitmodules declares, never a stray or unborn one", async () => {
    const { work } = await booted();
    const app = await newRepo(join(work, "app"));
    await newRepo(join(app, "stray"));
    await unbornRepo(join(app, "unborn"));
    await newRepo(join(app, "lib"));
    await write(app, { ".gitmodules": `[submodule "lib"]\n\tpath = lib\n\turl = https://example.com/lib.git\n`, "notes.md": "mine\n" });
    expect(await commitWorktreeRemainder("app", app, "Agent: one", work)).toBe(true);
    expect(await files(app)).toBe(".gitmodules\nlib\nnotes.md\nreadme.md");
});

describe("a workspace the user owns", () => {
    test("a folder that is not a repo is made one in-tree, its state and nested repos left out of the baseline", async () => {
        const work = await tempDir();
        await write(work, { "notes.md": "hello\n", [`${STATE_DIR}/records/loops.json`]: "[]\n" });
        await newRepo(join(work, "service"));
        expect(await ensureLocalRootRepo(workspacePaths(work))).toBe(true);
        await commitRootBaseline(workspacePaths(work));
        expect(await sh(work, "rev-parse", "--git-dir")).toBe(".git");
        expect(await files(work)).toBe("notes.md");
    });

    test("an existing repo stays exactly as it stands, submodules and all, with only the state excludes appended once", async () => {
        const dir = await newRepo(await tempDir());
        await declareSubmodule(dir);
        await write(dir, { ".git/info/exclude": "# mine\n*.scratch\n" });
        const before = [await head(dir), await files(dir)];
        expect(await ensureLocalRootRepo(workspacePaths(dir))).toBe(false);
        expect(await ensureLocalRootRepo(workspacePaths(dir))).toBe(false);
        expect([await head(dir), await files(dir)]).toEqual(before);
        const excludes = await readFile(join(dir, ".git", "info", "exclude"), "utf8");
        expect(excludes).toStartWith("# mine\n*.scratch\n");
        expect(excludes.split("\n").filter((line) => line === `/${STATE_DIR}/`)).toHaveLength(1);
    });
});
