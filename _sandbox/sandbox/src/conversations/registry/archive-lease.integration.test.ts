import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultGit } from "@intentic/base/git";
import { IN_MEMORY } from "@intentic/base/sqlite";
import { ensureRootRepo } from "../../git/remote/root-repo.js";
import { createLogger } from "../../logger.js";
import { openConversationsDb } from "../../store/conversations-db.js";
import { createPerfTracker } from "../../system/resources/perf.js";
import { workspacePaths } from "../../workspace/workspace.js";
import { beginTurn } from "../actor/conversation-actors.testing.js";
import { claimRun, freeRun, type LiveRun } from "../actor/conversation-holdings.js";
import type { BeginTurn } from "../actor/conversation-decide.js";
import { noPresences } from "../land/tests/landed-presence.testing.js";
import { noIsolation } from "../worktrees/isolation.testing.js";
import { createAgentWorktrees } from "../worktrees/worktrees.js";
import { createFleet } from "./agents-registry.js";
import { fleetStoreOver } from "./agents-registry.testing.js";
import { archiveAgents, sweepAgedAgents } from "./archive.js";
import { archiveOnPress } from "./archive-press.js";

// An archive against the turns that start while it runs, on the real fleet and real checkouts: whichever takes the
// conversation first keeps it, so no checkout goes from under a turn and no turn opens in one on its way out.

const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });
const noStandings = { of: () => "idle" as const, causesOf: () => [], refresh: async () => false, forget: () => {} };
const DAY = 24 * 60 * 60 * 1000;
const NOW = 10 * DAY;

const turn = (conversationId: string, startedBy?: string): BeginTurn => ({
    conversationId,
    isolated: true,
    prompt: "Fix the login bug",
    profile: { agent: "claude", harness: "native" },
    ...(startedBy === undefined ? {} : { startedBy }),
});

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

// Conversations that each ran one turn long ago, in checkouts of their own over a workspace in a temporary folder.
const fleetOf = async (...ids: readonly string[]) => {
    const base = await mkdtemp(join(tmpdir(), "intentic-archive-lease-"));
    tempDirs.push(base);
    const root = join(base, "work");
    const historyRoot = join(base, "history");
    await mkdir(root, { recursive: true });
    const workspace = workspacePaths(root);
    await ensureRootRepo(workspace, historyRoot);
    await writeFile(join(root, "notes.md"), "notes\n");
    await defaultGit(root, ["add", "-A"]);
    await defaultGit(root, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "baseline"]);
    const agentWorktrees = createAgentWorktrees({
        workspace,
        worktreesRoot: join(historyRoot, "worktrees"),
        historyRoot,
        isolation: noIsolation(root, historyRoot),
        logger,
        perf: createPerfTracker(logger),
    });
    const { agents, conversations } = createFleet(fleetStoreOver(openConversationsDb(IN_MEMORY)), noStandings, noPresences());
    await agents.init();
    for (const id of ids) {
        await beginTurn(conversations, turn(id), 1_000);
        const { repos } = await agentWorktrees.ensure(id, []);
        await agents.recordWorktree(id, repos);
        await conversations.send(id, { kind: "settle" }, 2_000).settled;
    }
    // Holds every retire at the repository's lock, as a land going on there does, until it is let go.
    const landing = Promise.withResolvers<void>();
    const busyRepo = (): (() => void) => {
        void agentWorktrees.withRepoLock("root", () => landing.promise);
        return landing.resolve;
    };
    const standing = (id: string): boolean => existsSync(join(agentWorktrees.conversationDir(id), "notes.md"));
    return { agents, conversations, deps: { agents, conversations, agentWorktrees, logger }, busyRepo, standing };
};

const FIVE = ["c1", "c2", "c3", "c4", "c5"] as const;

describe("an archive and the turns that start while it runs", () => {
    it("leaves the checkout of a conversation that took a turn after the aged sweep made its list", async () => {
        const { agents, conversations, deps, busyRepo, standing } = await fleetOf(...FIVE);
        const letGo = busyRepo();

        // Four at a time: the fifth waits while the first four wait for the repository.
        const sweeping = sweepAgedAgents(deps, NOW, 3 * DAY);
        expect(await beginTurn(conversations, turn("c5"), NOW)).toBe("begun");
        letGo();

        expect((await sweeping).toSorted()).toEqual(["c1", "c2", "c3", "c4"]);
        expect(standing("c5")).toBe(true);
        expect(agents.entry("c5")?.archivedAt).toBeUndefined();
        expect(FIVE.slice(0, 4).filter(standing)).toEqual([]);
    });

    it("leaves one whose turn came and went meanwhile, since it is not due any more", async () => {
        const { agents, conversations, deps, busyRepo, standing } = await fleetOf(...FIVE);
        const letGo = busyRepo();

        const sweeping = sweepAgedAgents(deps, NOW, 3 * DAY);
        await beginTurn(conversations, turn("c5"), NOW);
        await conversations.send("c5", { kind: "settle" }, NOW).settled;
        letGo();

        expect(await sweeping).not.toContain("c5");
        expect(standing("c5")).toBe(true);
        expect(agents.entry("c5")?.archivedAt).toBeUndefined();
    });

    it("lets no turn begin between the check and the end of the archive, and any after it", async () => {
        const { agents, conversations, deps, busyRepo, standing } = await fleetOf("c1");
        const letGo = busyRepo();

        const archiving = archiveAgents(deps, ["c1"], NOW);
        expect(await beginTurn(conversations, turn("c1"), NOW)).toBe("busy");
        letGo();

        expect(await archiving).toEqual({ archived: ["c1"], failed: [] });
        expect(standing("c1")).toBe(false);
        expect(await beginTurn(conversations, turn("c1"), NOW)).toBe("archived");
        await agents.clearArchived(["c1"]);
        expect(await beginTurn(conversations, turn("c1"), NOW)).toBe("begun");
    });

    it("gives the conversation back when its checkout could not be put away", async () => {
        const { conversations, deps } = await fleetOf("c1");
        const agentWorktrees = { ...deps.agentWorktrees, retire: async () => await Promise.reject(new Error("worktree busy")) };

        expect(await archiveAgents({ ...deps, agentWorktrees }, ["c1"], NOW)).toEqual({ archived: [], failed: [{ id: "c1", reason: "worktree busy" }] });
        expect(await beginTurn(conversations, turn("c1"), NOW)).toBe("begun");
    });

    it("gives every conversation back when the archive could not be written", async () => {
        const { agents, conversations, deps } = await fleetOf("c1");
        const failing = { ...agents, setArchived: async () => await Promise.reject(new Error("disk full")) };

        await expect(archiveAgents({ ...deps, agents: failing }, ["c1"], NOW)).rejects.toThrow("disk full");
        expect(await beginTurn(conversations, turn("c1"), NOW)).toBe("begun");
    });

    it("refuses a press on one that took a turn while the others of the press went, with the reason", async () => {
        const { conversations, deps, busyRepo, standing } = await fleetOf(...FIVE);
        const letGo = busyRepo();

        const pressed = archiveOnPress(deps, FIVE, () => NOW, 60_000);
        // The press waits for no stop, so its first four are on their way within a tick.
        await new Promise((resolve) => setImmediate(resolve));
        await beginTurn(conversations, turn("c5"), NOW);
        letGo();

        const { archived, failed } = await pressed;
        expect(archived).toEqual(["c1", "c2", "c3", "c4"]);
        expect(failed).toEqual([{ id: "c5", reason: "a turn started in it meanwhile" }]);
        expect(standing("c5")).toBe(true);
    });

    it("waits out the end of a stopped turn's run before a press files it", async () => {
        const { conversations, deps, standing } = await fleetOf("c1");
        // SAFETY: the claim and the release read the run's id alone.
        const run = { id: "run-1" } as LiveRun;
        expect(claimRun(conversations, "c1", run)).toBe("claimed");
        await beginTurn(conversations, turn("c1"), NOW);
        await conversations.send("c1", { kind: "stop", ending: "stopped" }, NOW).settled;

        const pressed = archiveOnPress(deps, ["c1"], () => NOW, 60_000);
        await conversations.send("c1", { kind: "settle" }, NOW).settled;
        expect(standing("c1")).toBe(true);
        freeRun(conversations, "c1", run);

        expect(await pressed).toEqual({ archived: ["c1"], failed: [] });
        expect(standing("c1")).toBe(false);
    });

    // A parent with a child that failed before the parent last moved: the child is filed for the parent's sake alone.
    const familyOf = async (...before: readonly string[]) => {
        const fleet = await fleetOf(...before, "p");
        await beginTurn(fleet.conversations, turn("kid", "agent:p"), 1_000);
        await fleet.conversations.send("kid", { kind: "frame", frame: { kind: "error", message: "refused" } }, 1_100).settled;
        await fleet.conversations.send("kid", { kind: "settle" }, 1_200).settled;
        expect(fleet.agents.get("kid")?.status).toBe("error");
        return fleet;
    };

    it("takes a child with the aged parent it goes with", async () => {
        const { deps } = await familyOf();

        expect((await sweepAgedAgents(deps, NOW, 3 * DAY)).toSorted()).toEqual(["kid", "p"]);
    });

    it("leaves the child too when its parent was used again meanwhile", async () => {
        const { conversations, deps, busyRepo } = await familyOf(...FIVE.slice(0, 4));
        const letGo = busyRepo();

        const sweeping = sweepAgedAgents(deps, NOW, 3 * DAY);
        await beginTurn(conversations, turn("p"), NOW);
        letGo();

        expect((await sweeping).toSorted()).toEqual(["c1", "c2", "c3", "c4"]);
    });
});
