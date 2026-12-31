import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import type { Logger } from "pino";
import { beginTurn } from "../../../../conversations/actor/conversation-actors.testing.js";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import type { IsolationAnchor } from "../../../../conversations/worktrees/isolation.js";
import { opt } from "../../../../opt.js";
import { workloadStamp } from "../../../../seams/workload-stamp.js";
import { createResourceReaper, type ReaperDeps, type ResourceReaper } from "../../../../system/boot/reaper.js";
import { type BackgroundJob, jobFinished, JOBS, keepBackgroundJob, stopBackgroundJob } from "../background-jobs.js";
import { openJobNow } from "../background-jobs.testing.js";
import { readJobEnd } from "../job-end.js";
import { jobJailOf } from "./jail.js";
import { alive, jailRuns, type JailWorld, jailWorld, until } from "./jail-world.testing.js";
import { type JailAccess, jailAccessOf } from "./jail-access.js";
import { endConversationJails, jailedJobProcesses, reviewJailedJobs } from "./jailed-jobs.js";

// The reaper's passes over a jail whose turn is over: a background job in it is on the jail's own tmux server, which the
// daemon's pane listing never names, so each pass took it for a leftover and ended it two minutes on.

const CONVERSATION = "conv-jailed-reaping";
const NEIGHBOUR = "conv-jailed-neighbour";
const PAST_GRACE_MS = 2 * 60_000 + 1_000;

let world: JailWorld;
let fleet: ReturnType<typeof memoryFleet>;
let actors: ReturnType<typeof memoryFleet>["conversations"];
let late = 0;
const realNow = Date.now;
let clock: { readonly mockRestore: () => void };
beforeEach(async () => {
    late = 0;
    clock = jest.spyOn(Date, "now").mockImplementation(() => realNow() + late);
    if (jailRuns.runs) {
        fleet = memoryFleet();
        actors = fleet.conversations;
        world = await jailWorld();
    }
});
afterEach(async () => {
    clock.mockRestore();
    if (jailRuns.runs) {
        await world.dispose();
    }
});

const jobIn = async (anchor: IsolationAnchor, command: string, conversationId = CONVERSATION, access: JailAccess = []): Promise<BackgroundJob> => {
    const seed = { conversationId, profile: {}, conversations: actors, historyRoot: world.history, ...opt("tmp", anchor.sandbox?.tmp), ...opt("jail", jobJailOf(anchor, access)) };
    const job = openJobNow(seed, { command, session: `agent-${conversationId}` });
    if (job === undefined) {
        throw new Error("the job dir could not be minted");
    }
    await world.run(anchor, job);
    return job;
};

const NO_TMUX = { server: undefined, panes: [] };

// The turn is over and nothing of the conversation runs; a pane listing that holds none of the jail's, as tmux's own does.
const reaper = (deps: Partial<ReaperDeps> = {}): ResourceReaper =>
    createResourceReaper({
        browsers: { runningOwners: () => [], idleNames: () => [], close: async () => undefined, closeLeft: async () => 0, closeFor: async () => undefined },
        ownerLive: () => false,
        // Never the conversation this suite itself may run in, whose name the jails' own processes inherit here.
        ownerKnown: (owner) => owner === CONVERSATION || owner === NEIGHBOUR,
        liveSessionNames: () => new Set(),
        panePids: async () => new Map(),
        jailedJobs: () => jailedJobProcesses(actors),
        tmux: { current: async () => NO_TMUX, activity: async () => NO_TMUX, fresh: async () => NO_TMUX },
        scan: world.scan,
        onTmuxChange: () => () => undefined,
        onOwnerStopped: () => () => undefined,
        logger: unstubbed<Logger>("logger", { info: () => {}, warn: (...said: unknown[]) => expect(said).toEqual([]) }),
        ...deps,
    });

// A first pass finds what nobody holds, the one past its grace signals it, the next kills what the signal left.
const passes = async (swept: ResourceReaper): Promise<void> => {
    await swept.sweep();
    late += PAST_GRACE_MS;
    await swept.sweep();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await swept.sweep();
};

test.skipIf(!jailRuns.runs)(jailRuns.title("a command a jailed turn left running, awaited or kept, outlives the turn"), async () => {
    const anchor = await world.jail();
    const awaited = await jobIn(anchor, "sleep 611");
    actors.holdings(JOBS).get(awaited.id)!.fate = "awaited";
    // Its child leaves the pane's process tree but not its session, as a dev server whose launcher exits does.
    const kept = await jobIn(anchor, "(sleep 612 &) ; sleep 613");
    expect(keepBackgroundJob(actors, CONVERSATION, kept.id, "the dev server")).toBe("kept");
    anchor.dispose();
    await passes(reaper());
    expect(await Promise.all(["sleep 611", "sleep 612", "sleep 613"].map(world.running))).toEqual([1, 1, 1]);
    expect([jobFinished(awaited), jobFinished(kept)]).toEqual([false, false]);
    // Still a job like any other: a stop ends it, and it alone.
    expect(await stopBackgroundJob(actors, awaited, "agent")).toBe(true);
    expect(await until(async () => (await world.running("sleep 611")) === 0, 10_000)).toBe(true);
    expect(await world.running("sleep 613")).toBe(1);
});

test.skipIf(!jailRuns.runs)(jailRuns.title("what a finished turn left in the jail beside its job is still reclaimed"), async () => {
    const anchor = await world.jail();
    const job = await jobIn(anchor, "sleep 621");
    // Another pane on the very server the job is on, and a process of no terminal.
    expect(world.inside(anchor, "tmux new-session -d -s by-hand 'exec sleep 622'; setsid -f sleep 623 >/dev/null 2>&1", workloadStamp(CONVERSATION)).code).toBe(0);
    expect(await until(async () => (await world.running("sleep 622")) === 1 && (await world.running("sleep 623")) === 1, 10_000)).toBe(true);
    await passes(reaper());
    expect(await until(async () => (await world.running("sleep 622")) === 0 && (await world.running("sleep 623")) === 0, 10_000)).toBe(true);
    expect(await world.running("sleep 621")).toBe(1);
    expect(jobFinished(job)).toBe(false);
});

test.skipIf(!jailRuns.runs)(jailRuns.title("a process dressed as a job's runner shields nothing, in its own jail or another conversation's"), async () => {
    const [mine, theirs] = [await world.jail(), await world.jail()];
    await jobIn(mine, "sleep 631");
    const other = await jobIn(theirs, "sleep 632", NEIGHBOUR);
    // A process of this jail, named exactly as the neighbour's runner is.
    const runner = join(other.dir, "runner");
    world.inside(mine, `mkdir -p ${other.dir} && printf 'sleep 633\n' > ${runner} && setsid -f bash ${runner} >/dev/null 2>&1`, workloadStamp(CONVERSATION));
    expect(await until(async () => (await world.running("sleep 633")) === 1, 10_000)).toBe(true);
    const shields = await jailedJobProcesses(actors);
    const ownerOf = new Map((await world.scan()).map((entry) => [entry.pid, entry.owner]));
    expect([...shields.panes.keys()].map((pid) => ownerOf.get(pid)).toSorted()).toEqual([CONVERSATION, NEIGHBOUR].toSorted());
    await passes(reaper());
    expect(await until(async () => (await world.running("sleep 633")) === 0, 10_000)).toBe(true);
    expect(await Promise.all(["sleep 631", "sleep 632"].map(world.running))).toEqual([1, 1]);
});

test.skipIf(!jailRuns.runs)(jailRuns.title("archiving a conversation ends its jail and every job in it, and no other conversation's"), async () => {
    const [mine, theirs] = [await world.jail(), await world.jail()];
    const kept = await jobIn(mine, "trap '' TERM; sleep 641; sleep 642");
    expect(keepBackgroundJob(actors, CONVERSATION, kept.id, "the dev server")).toBe("kept");
    const other = await jobIn(theirs, "sleep 643", NEIGHBOUR);
    let ended: Promise<void> | undefined;
    await reaper({ onForcedReap: (owner) => void (ended = endConversationJails(actors, owner)) }).reapConversation(CONVERSATION, { force: true });
    await ended;
    expect(await until(() => !alive(mine.pid), 5_000)).toBe(true);
    expect(jobFinished(kept)).toBe(true);
    expect(actors.holdings(JOBS).get(kept.id)).toBeUndefined();
    expect(alive(theirs.pid)).toBe(true);
    expect(jobFinished(other)).toBe(false);
});

test.skipIf(!jailRuns.runs)(jailRuns.title("a person's access taken back ends the jail their command was left in, and the command says why"), async () => {
    const [mine, earlier, theirs] = [await world.jail(), await world.jail(), await world.jail()];
    const person = { email: "bob@example.com", tier: "collaborator", agents: "run" } as const;
    let roster: readonly (typeof person)[] = [person];
    const members = { list: async () => roster };
    const ownerEmail = async () => "ada@example.com";
    const logger = unstubbed<Logger>("logger", { info: () => {} });
    const deps = { conversations: actors, agents: fleet.agents, members, ownerEmail, logger, principalChain: async () => ({ kind: "open" }) as const };
    const turn = { conversationId: CONVERSATION, isolated: false, prompt: "build it", profile: {}, owner: { email: person.email } };
    const access = (await jailAccessOf(deps, CONVERSATION, { people: [person.email] })) ?? [];
    const kept = await jobIn(earlier, "sleep 653", CONVERSATION, access);
    expect(keepBackgroundJob(actors, CONVERSATION, kept.id, "the dev server")).toBe("kept");
    expect(await beginTurn(actors, turn, Date.now())).toBe("begun");
    const job = await jobIn(mine, "sleep 651", CONVERSATION, access);
    const other = await jobIn(theirs, "sleep 652", NEIGHBOUR);

    await reviewJailedJobs(deps);
    expect([jobFinished(kept), jobFinished(job)]).toEqual([false, false]);
    roster = [];
    // The turn it was made for goes on as it began, as it does outside a jail; its next one is placed anew. A jail an
    // earlier turn left goes at once, however long this one runs.
    await reviewJailedJobs(deps);
    expect(await until(() => !alive(earlier.pid), 5_000)).toBe(true);
    expect([alive(mine.pid), jobFinished(job)]).toEqual([true, false]);
    await actors.send(CONVERSATION, { kind: "settle" }).settled;
    await reviewJailedJobs(deps);
    expect(await until(() => !alive(mine.pid), 5_000)).toBe(true);
    const end = await readJobEnd(job.dir);
    expect(end).toMatchObject({ status: "143", reasons: [expect.stringContaining("was narrowed since the command started")] });
    expect([alive(theirs.pid), jobFinished(other)]).toEqual([true, false]);
});
