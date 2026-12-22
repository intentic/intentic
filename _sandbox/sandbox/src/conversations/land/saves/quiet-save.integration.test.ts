import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { IN_MEMORY } from "@intentic/base/sqlite";
import type { Rule } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { commitRootBaseline, ensureRootRepo } from "../../../git/remote/root-repo.js";
import { createLogger } from "../../../logger.js";
import { openConversationsDb } from "../../../store/conversations-db.js";
import { createPerfTracker } from "../../../system/resources/perf.js";
import { workspacePaths } from "../../../workspace/workspace.js";
import type { FleetStore } from "../../registry/agents-registry.js";
import { fleetStoreOver, memoryFleet } from "../../registry/agents-registry.testing.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { createExpiryTracker } from "../../registry/expiry.js";
import { noIsolation } from "../../worktrees/isolation.testing.js";
import { createAgentWorktrees, type AgentWorktrees } from "../../worktrees/worktrees.js";
import { landAgent } from "../land.js";
import { createAgentOrigins } from "../origins.js";
import { saveOwnEdits } from "./quiet-save.js";
import { settlePendingVersions } from "../version-landed.js";

// One repo's quiet save over a real main tree: the owner's edits committed under a subject naming them, a repo halted
// mid-merge left alone, and a land still owed its version commit waited for, so the land keeps its own commit.

const exec = promisify(execFile);
const sh = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();
const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });
const perf = createPerfTracker(logger);

const ID = "c1";
const TITLE = "write the release notes";
const VERSION: Rule = { id: "auto-version", label: "Version lands", moment: "agent.landed", action: { kind: "builtin", name: "version-landed" }, enabled: true };

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

interface Tree {
    readonly work: string;
    readonly worktrees: AgentWorktrees;
    readonly store: FleetStore;
}

const setup = async (): Promise<Tree> => {
    const base = await mkdtemp(join(tmpdir(), "intentic-quiet-save-"));
    tempDirs.push(base);
    const work = join(base, "work");
    const historyRoot = join(base, "history");
    const workspace = workspacePaths(work);
    await ensureRootRepo(workspace, historyRoot);
    await writeFile(join(work, "README.md"), "# readme\n");
    await commitRootBaseline(workspace);
    const worktrees = createAgentWorktrees({ workspace, worktreesRoot: join(historyRoot, "worktrees"), historyRoot, isolation: noIsolation(work, historyRoot), logger, perf });
    return { work, worktrees, store: fleetStoreOver(openConversationsDb(IN_MEMORY)) };
};

// A daemon over the tree, with the services a save and a land's version commit read.
const boot = async ({ worktrees, store }: Tree): Promise<Services> => {
    const fleet = memoryFleet(store);
    await fleet.agents.init();
    return unstubbed<Services>("services", {
        agents: fleet.agents,
        events: unstubbed<Services["events"]>("events", { publish: () => undefined }),
        agentWorktrees: worktrees,
        agentOrigins: createAgentOrigins({ agents: fleet.agents, logger, expiry: createExpiryTracker() }),
        // SAFETY: the version commit reads `rules` alone off the settings; the rest of the document is never touched here.
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => ({ mode: "hands-off", rules: [VERSION] }) as never }),
        turnEngine: unstubbed<Services["turnEngine"]>("turnEngine", { roleModelIsSet: async () => false }),
        transcripts: unstubbed<Services["transcripts"]>("transcripts", { lastSaid: async () => undefined }),
        ruleFirings: unstubbed<Services["ruleFirings"]>("ruleFirings", { stamp: async () => undefined }),
        logger,
    });
};

const subjects = async (work: string): Promise<string[]> => (await sh(work, "log", "--format=%s")).split("\n");
const filesOf = async (work: string, rev: string): Promise<string> => sh(work, "show", "--name-only", "--format=", rev);

test("commits the owner's edits under a subject that names them", async () => {
    const tree = await setup();
    const services = await boot(tree);

    await writeFile(join(tree.work, "README.md"), "# readme, edited\n");
    expect(await saveOwnEdits(services, "root")).toEqual({ kind: "saved" });
    expect((await subjects(tree.work))[0]).toBe("Edit README.md");

    await mkdir(join(tree.work, "site", "blog"), { recursive: true });
    await writeFile(join(tree.work, "site", "blog", "one.md"), "one\n");
    await writeFile(join(tree.work, "site", "blog", "two.md"), "two\n");
    expect(await saveOwnEdits(services, "root")).toEqual({ kind: "saved" });
    expect((await subjects(tree.work))[0]).toBe("Add 2 files in site/blog");
    expect(await sh(tree.work, "status", "--porcelain")).toBe("");

    // Nothing left to save is no commit.
    expect(await saveOwnEdits(services, "root")).toEqual({ kind: "clean" });
});

test("leaves a repo halted mid-merge alone", async () => {
    const tree = await setup();
    const services = await boot(tree);
    const gitDir = await sh(tree.work, "rev-parse", "--absolute-git-dir");
    await writeFile(join(gitDir, "MERGE_HEAD"), `${await sh(tree.work, "rev-parse", "HEAD")}\n`);
    await writeFile(join(tree.work, "notes.md"), "mine\n");

    expect(await saveOwnEdits(services, "root")).toEqual({ kind: "operation-open", operation: "merge" });
    expect(await sh(tree.work, "status", "--porcelain")).toBe("?? notes.md");
});

test("waits for a land's version commit, then saves what is the owner's around it", async () => {
    const tree = await setup();
    // A conversation's land into the main tree, its version commit still owed.
    const opened = await tree.worktrees.ensure(ID, []);
    await writeFile(join(tree.worktrees.worktreeDir(ID, "root"), "NOTES.md"), "# notes\n");
    tree.store.agents.save([isolatedAgent(opened.repos, { id: ID, social: { title: { text: TITLE, source: "user" }, reactions: [] } })]);
    const landing = await boot(tree);
    const entry = landing.agents.entry(ID);
    if (entry?.placement.kind !== "worktree") {
        throw new Error("the conversation has no checkout");
    }
    const outcome = await landAgent(tree.worktrees, { ...entry, placement: entry.placement });
    await landing.agents.recordLanded(ID, outcome);
    await writeFile(join(tree.work, "scratch.md"), "mine\n");

    // Owed and not yet being made: the save leaves the land's paths for it.
    const services = await boot(tree);
    expect(await saveOwnEdits(services, "root")).toEqual({ kind: "saved" });
    expect((await subjects(tree.work))[0]).toBe("Add scratch.md");
    expect(await sh(tree.work, "status", "--porcelain")).toBe("?? NOTES.md");

    // Being made: the save waits for it rather than racing it.
    await writeFile(join(tree.work, "README.md"), "# readme, edited\n");
    settlePendingVersions(services);
    const held = await saveOwnEdits(services, "root");
    if (held.kind !== "land-pending") {
        throw new Error(`the save did not wait for the land's commit: ${held.kind}`);
    }
    await held.settled;
    expect(await saveOwnEdits(services, "root")).toEqual({ kind: "saved" });
    const [owner, landed] = await subjects(tree.work);
    expect(owner).toBe("Edit README.md");
    expect(landed).toBe(`Agent: ${TITLE}`);
    expect(await filesOf(tree.work, "HEAD~1")).toBe("NOTES.md");
});
