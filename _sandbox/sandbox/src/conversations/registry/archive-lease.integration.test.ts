import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultGit } from "@intentic/base/git";
import { IN_MEMORY } from "@intentic/base/sqlite";
import { drainBehindTurns } from "../../agent/run/turn/turn-doors.js";
import { retireIdleChildCheckouts } from "../../agent/subagents/checkouts/child-checkout-retirement.js";
import { CHILDREN } from "../../agent/subagents/child-records.js";
import { childRecordOf } from "../../agent/subagents/child-spec.js";
import { ensureRootRepo } from "../../git/remote/root-repo.js";
import { createLogger } from "../../logger.js";
import { createDomainEvents } from "../../seams/domain-events.js";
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
import { worktreeOf } from "./agents-store.js";
import { fleetStoreOver } from "./agents-registry.testing.js";
import { type AgentArchiveDeps, archiveAgents, CheckoutBusy, purgeArchived, releaseCheckout, sweepAgedAgents, sweepHeldCheckouts } from "./archive.js";
import { archiveOnPress } from "./archive-press.js";
import { deleteAgedConversations } from "./transcript-retention.js";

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

type Fleet = Awaited<ReturnType<typeof fleetOf>>;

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

// Every other way a checkout is put away while its conversation stays on the board: the reclaim of what a quiet card
// holds, the Storage card's press, and a settled child's.
const PLACES: readonly (readonly [string, (deps: Omit<AgentArchiveDeps, "conversations"> & { readonly conversations: Fleet["conversations"] }) => Promise<unknown>])[] = [
    ["the sweep of held checkouts", (deps) => sweepHeldCheckouts(deps, NOW, 3 * DAY, () => 0)],
    ["a press on Free checkout", (deps) => releaseCheckout(deps, () => 0, "c1")],
    ["the retirement of idle children", (deps) => retireIdleChildCheckouts(deps, { now: NOW, graceMs: DAY })],
];

describe.each(PLACES)("%s and the turns that start while it runs", (_name, putAway) => {
    // One child whose last turn failed long ago, that turn's run unwound or not, and what is drained from its queue since.
    const quietChild = async (unwound = true) => {
        const fleet = await fleetOf("c1");
        const { conversations } = fleet;
        // SAFETY: the claim and the release read the run's id alone.
        const run = { id: "run-1" } as LiveRun;
        expect(claimRun(conversations, "c1", run)).toBe("claimed");
        await beginTurn(conversations, turn("c1"), 3_000);
        await conversations.send("c1", { kind: "frame", frame: { kind: "error", message: "refused" } }, 3_100).settled;
        await conversations.send("c1", { kind: "settle" }, 3_200).settled;
        if (unwound) {
            freeRun(conversations, "c1", run);
        }
        conversations.holdings(CHILDREN).hold("p", "c1", childRecordOf({ prompt: "Fix the login bug", provider: "claude", model: "sonnet" }, 1), "c1");
        const drains: string[] = [];
        drainBehindTurns({ conversations, events: createDomainEvents(() => {}), turns: { drain: async (id) => void drains.push(id) } });
        return { ...fleet, drains };
    };

    it("lets no turn begin while the checkout goes, and what was said meanwhile go out after it", async () => {
        const { conversations, deps, standing, drains } = await quietChild();
        const reached = Promise.withResolvers<void>();
        const gate = Promise.withResolvers<void>();
        const retire: typeof deps.agentWorktrees.retire = async (...asked) => {
            reached.resolve();
            await gate.promise;
            await deps.agentWorktrees.retire(...asked);
        };

        const going = putAway({ ...deps, agentWorktrees: { ...deps.agentWorktrees, retire } });
        await reached.promise;
        expect(await beginTurn(conversations, turn("c1"), NOW)).toBe("busy");
        expect(drains).toEqual([]);
        gate.resolve();
        await going;

        expect(standing("c1")).toBe(false);
        expect(drains).toEqual(["c1"]);
        expect(await beginTurn(conversations, turn("c1"), NOW)).toBe("begun");
    });

    it("gives the conversation back when its checkout could not be put away", async () => {
        const { conversations, deps, drains } = await quietChild();
        const retire = async () => await Promise.reject(new Error("worktree busy"));

        // The press says so to the person; the sweeps leave it for their next pass.
        await putAway({ ...deps, agentWorktrees: { ...deps.agentWorktrees, retire } }).catch((error: unknown) => expect(error).toEqual(new Error("worktree busy")));

        expect(drains).toEqual(["c1"]);
        expect(await beginTurn(conversations, turn("c1"), NOW)).toBe("begun");
    });

    it("leaves a checkout whose last turn is still unwinding in it", async () => {
        const { deps, standing } = await quietChild(false);

        await putAway(deps).catch((error: unknown) => expect(error).toEqual(new CheckoutBusy("it is still stopping, try again once it has stopped")));

        expect(standing("c1")).toBe(true);
    });
});

// What deletes conversations for good without anybody naming the one: a press emptying the archive, and the keeping of
// transcripts running out.
const DELETIONS: readonly (readonly [string, (deps: Fleet["deps"]) => Promise<readonly string[]>])[] = [
    ["emptying the archive", (deps) => purgeArchived(deps)],
    ["the end of a transcript's keeping", async (deps) => (await deleteAgedConversations(deps, NOW, 3 * DAY)).deleted],
];

describe.each(DELETIONS)("%s and whoever reopens a conversation while it runs", (_name, remove) => {
    // Archived long ago, their checkouts gone and their branches parked.
    const filed = async (...ids: readonly string[]) => {
        const fleet = await fleetOf(...ids);
        expect((await archiveAgents(fleet.deps, ids, 5_000)).archived).toEqual([...ids]);
        // What a person's message does at its door, and their turn's first step after it.
        const reopen = async (id: string) => {
            await fleet.agents.clearArchived([id]);
            return beginTurn(fleet.conversations, turn(id), NOW);
        };
        return { ...fleet, reopen };
    };

    // The deps with every checkout removal held until `letGo`, and `reached` once `id`'s has begun.
    const removing = (deps: Fleet["deps"], id: string) => {
        const reached = Promise.withResolvers<void>();
        const gate = Promise.withResolvers<void>();
        const removal: Fleet["deps"]["agentWorktrees"]["remove"] = async (...asked) => {
            if (asked[0] === id) {
                reached.resolve();
            }
            await gate.promise;
            await deps.agentWorktrees.remove(...asked);
        };
        return { reached: reached.promise, letGo: gate.resolve, deps: { ...deps, agentWorktrees: { ...deps.agentWorktrees, remove: removal } } };
    };

    it("keeps one reopened before its turn came, its new checkout and its branch with it", async () => {
        const { agents, deps, reopen, standing } = await filed(...FIVE);
        const held = removing(deps, "c1");

        // Four at a time at most: the fifth waits.
        const going = remove(held.deps);
        await held.reached;
        expect(await reopen("c5")).toBe("begun");
        await deps.agentWorktrees.ensure("c5", worktreeOf(agents.entry("c5"))?.repos ?? []);
        held.letGo();

        expect((await going).toSorted()).toEqual(["c1", "c2", "c3", "c4"]);
        expect(standing("c5")).toBe(true);
        expect(await deps.agentWorktrees.attached("c5", "root")).toBe(true);
        expect(agents.entry("c5")?.archivedAt).toBeUndefined();
    });

    it("begins no turn in one already going, which stays filed until it is gone", async () => {
        const { agents, conversations, deps, reopen } = await filed("c1");
        const held = removing(deps, "c1");

        const going = remove(held.deps);
        await held.reached;
        expect(await reopen("c1")).toBe("archived");
        expect(agents.entry("c1")?.archivedAt).toBe(5_000);
        held.letGo();

        expect(await going).toEqual(["c1"]);
        expect(agents.entry("c1")).toBeUndefined();
        expect(conversations.traces("c1")).toEqual([]);
    });

    it("gives back one whose checkout could not be removed", async () => {
        const { deps, reopen } = await filed("c1");
        const failing = async () => await Promise.reject(new Error("worktree busy"));

        expect(await remove({ ...deps, agentWorktrees: { ...deps.agentWorktrees, remove: failing } })).toEqual([]);
        expect(await reopen("c1")).toBe("begun");
    });
});
