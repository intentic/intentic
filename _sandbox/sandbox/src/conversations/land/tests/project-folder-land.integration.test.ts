import { join } from "node:path";
import type { Rule } from "@intentic/sandbox-contract/schemas/settings";
import { gitInit } from "@intentic/base/git";
import { unstubbed } from "@intentic/testing";
import { contextNoteFor } from "../../../agent/context/conversation-context.js";
import type { Services } from "../../../composition.js";
import { ensureProjectRepo } from "../../../git/remote/project-repo.js";
import { commitRootBaseline, ensureRootRepo } from "../../../git/remote/root-repo.js";
import { repoGitDir, syncRootExcludes } from "../../../workspace/layout/git-layout.js";
import { workspacePaths } from "../../../workspace/workspace.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { outsideCheckout } from "../../worktrees/outside-checkout.js";
import type { AgentWorktrees } from "../../worktrees/worktrees.js";
import { landAgent } from "../land.js";
import { syncBeforeLand } from "../sync.js";
import { versionMainTree, versionProjectFolders } from "../version-landed.js";
import { logger, read, sh, tempDir, worktreesOver, write } from "./land-workspace.testing.js";

// A folder synced in from the owner's computer, end to end as a conversation meets it: the repo the daemon makes for it,
// the checkout cut from it, the folder moving under the conversation while it works, and the land. Before the folder's
// repo was born at boot it was left out of every checkout, so all of this read as nothing to land.

const PROJECT = "urzednik";
const LESSON = { "material/lesson-01.md": "# Lesson 1\n" };

interface Workspace {
    readonly work: string;
    readonly historyRoot: string;
    readonly folder: string;
    readonly worktrees: AgentWorktrees;
}

// The workspace's own repo made, then the project folder's by `birth`, over what file sync had delivered into it before
// the sandbox first booted, then the baseline: the boot's own order (bootstrap/boot-chain.ts).
const setup = async (birth: (workspace: Workspace) => Promise<unknown>): Promise<Workspace> => {
    const base = await tempDir();
    const work = join(base, "work");
    const historyRoot = join(base, "history");
    const workspace = { work, historyRoot, folder: join(work, PROJECT), worktrees: worktreesOver(work, historyRoot) };
    await write(workspace.folder, { "README.md": "# urzednik\n", "docs/plan.md": "one\ntwo\nthree\n" });
    await ensureRootRepo(workspacePaths(work), historyRoot);
    await birth(workspace);
    await commitRootBaseline(workspacePaths(work));
    return workspace;
};
const takeIn = ({ work, historyRoot }: Workspace) => ensureProjectRepo(workspacePaths(work), historyRoot, PROJECT);
// An older sandbox's boot: the folder made a repo, and what file sync had delivered never committed.
const leaveUnborn = async ({ folder, historyRoot }: Workspace): Promise<void> => {
    await gitInit(folder, repoGitDir(historyRoot, PROJECT));
    await syncRootExcludes(historyRoot, [PROJECT]);
};

const servicesOf = (worktrees: AgentWorktrees, rules: readonly Rule[] = []): Services =>
    unstubbed<Services>("services", {
        // SAFETY: versionMainTree reads `rules` alone off the settings; the rest of the document is never touched here.
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => ({ rules }) as never }),
        agentWorktrees: worktrees,
        // No land here owes a version commit, so the remainder leaves nothing out.
        agents: unstubbed<Services["agents"]>("agents", { ids: () => [] }),
        logger,
    });

// What a press of Land does before it writes (land-by-hand.ts): the folder versioned, the branch rebased onto it.
const land = async (worktrees: AgentWorktrees, repos: readonly { repo: string; base: string }[]): ReturnType<typeof landAgent> => {
    await versionProjectFolders(servicesOf(worktrees), [PROJECT]);
    const synced = await syncBeforeLand(worktrees, { id: "c1", title: "write the material", repos }, async () => undefined);
    return landAgent(worktrees, isolatedAgent([...synced]));
};

// File sync keeps writing into the folder while the conversation works. Uncommitted, those edits read as the owner's
// work in progress and a land touching the same file was refused as `workspace`, a wall nothing in the sandbox clears.
test("a synced folder is in the conversation's checkout, and its work lands merged with what file sync delivered meanwhile", async () => {
    const { folder, worktrees } = await setup(takeIn);
    const opened = await worktrees.ensure("c1", []);
    expect(opened.repos.map(({ repo }) => repo)).toEqual(["root", PROJECT]);
    const copy = worktrees.worktreeDir("c1", PROJECT);
    expect(await read(copy, "docs/plan.md")).toBe("one\ntwo\nthree\n");

    await write(copy, { ...LESSON, "docs/plan.md": "one\ntwo\nthree\nfour, from the agent\n" });
    // The owner, on their computer, edits the top of the same file and adds another.
    await write(folder, { "docs/plan.md": "zero, from the owner\none\ntwo\nthree\n", "notes.md": "kept\n" });
    const outcome = await land(worktrees, opened.repos);

    expect(outcome.landed).toBe(true);
    expect(outcome.conflicts).toBeUndefined();
    expect(await read(folder, "material/lesson-01.md")).toBe("# Lesson 1\n");
    expect(await read(folder, "docs/plan.md")).toBe("zero, from the owner\none\ntwo\nthree\nfour, from the agent\n");
    expect(await read(folder, "notes.md")).toBe("kept\n");
});

// The folder is a mirror nobody commits, so the owner's version rule is no say over it; every other repo stays their
// review boundary.
test("a turn opening commits the folder's remainder without the version rule, and leaves the workspace's own alone", async () => {
    const { work, folder, worktrees } = await setup(takeIn);
    await write(folder, { "notes.md": "synced\n" });
    await write(work, { "scratchpad.md": "the owner's own, mid-edit\n" });

    expect(await versionMainTree(servicesOf(worktrees), ["root", PROJECT])).toEqual([PROJECT]);

    expect(await sh(folder, "status", "--porcelain")).toBe("");
    expect(await sh(folder, "log", "-1", "--format=%s")).toBe(`Your ${PROJECT} folder as it stands`);
    expect(await sh(work, "status", "--porcelain")).toBe("?? scratchpad.md");
});

test("a conversation that began while the folder's repo was unborn is told so, and takes it in on its next turn", async () => {
    const workspace = await setup(leaveUnborn);
    const { work, folder, worktrees } = workspace;
    const before = await worktrees.ensure("c1", []);
    expect(before.repos.map(({ repo }) => repo)).toEqual(["root"]);
    const telling = unstubbed<Services>("services", {
        agents: unstubbed<Services["agents"]>("agents", { entry: () => undefined }),
        workspace: unstubbed<Services["workspace"]>("workspace", { root: work }),
        roles: unstubbed<Services["roles"]>("roles", {}),
        areas: unstubbed<Services["areas"]>("areas", { list: async () => [] }),
    });
    expect((await contextNoteFor(telling, "c1"))?.text).toContain(`\`${PROJECT}\` has no commit yet`);
    // What its agent wrote where the folder should have been: in no checkout, so on no branch.
    await write(join(worktrees.worktreeDir("c1", "root"), PROJECT), LESSON);

    // This sandbox's boot gives the repo its HEAD, and the conversation's next turn composes it.
    expect(await takeIn(workspace)).toBe("first commit taken");
    expect(await contextNoteFor(telling, "c1")).toBeUndefined();
    const after = await worktrees.ensure("c1", before.repos);

    expect(after.repos.map(({ repo }) => repo)).toEqual(["root", PROJECT]);
    const copy = worktrees.worktreeDir("c1", PROJECT);
    expect(await read(copy, "README.md")).toBe("# urzednik\n");
    // The files written into the hole are not lost: they stand in the folder's copy now, as the agent's own work.
    expect(await read(copy, "material/lesson-01.md")).toBe("# Lesson 1\n");
    expect((await land(worktrees, after.repos)).landed).toBe(true);
    expect(await read(folder, "material/lesson-01.md")).toBe("# Lesson 1\n");
});

// A conversation narrowed to the workspace's own repo still has the folder in its tree as a plain directory, and a turn
// can write there. The review used to read as an agent that wrote nothing; it names the folder and the count instead.
test("files written where the checkout carries no repo are named on the review, with why", async () => {
    const { worktrees } = await setup(takeIn);
    const outside = (id: string, repos: readonly { repo: string; base: string }[]) => outsideCheckout(worktrees, worktrees.mainDir("root"), id, repos);
    const narrowed = await worktrees.ensure("c1", [], undefined, undefined, []);
    expect(narrowed.repos.map(({ repo }) => repo)).toEqual(["root"]);
    await write(join(worktrees.worktreeDir("c1", "root"), PROJECT), { ...LESSON, "material/lesson-02.md": "# Lesson 2\n" });
    expect(await outside("c1", narrowed.repos)).toEqual([{ repo: PROJECT, reason: "not-carried", files: 2 }]);

    // A carried repo is never a hole, whatever its checkout holds.
    const whole = await worktrees.ensure("c2", []);
    await write(worktrees.worktreeDir("c2", PROJECT), { "new.md": "carried\n" });
    expect(await outside("c2", whole.repos)).toEqual([]);
});
