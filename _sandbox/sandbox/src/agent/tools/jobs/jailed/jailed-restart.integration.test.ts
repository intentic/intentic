import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { IN_MEMORY } from "@intentic/base/sqlite";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { pino } from "pino";
import { createPrincipalChain } from "../../../../access/principal-chain.js";
import type { Member, MembersStore } from "../../../../auth/auth.js";
import { beginTurn } from "../../../../conversations/actor/conversation-actors.testing.js";
import { fleetStoreOver, memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import type { Config } from "../../../../env.config.js";
import type { IsolationAnchor } from "../../../../conversations/worktrees/isolation.js";
import { opt } from "../../../../opt.js";
import { fakeTurns } from "../../../../seams/turn-starter.testing.js";
import { openConversationsDb } from "../../../../store/conversations-db.js";
import { memoryWatchJournal } from "../../../../store/journals/watch-journal.js";
import { sweepEarlierGenerations } from "../../../../system/boot/generation-sweep.js";
import { watchCheck } from "../../../verification/watch-check.js";
import { restoreWatchers, startWatcherRuntime } from "../../../verification/watchers.js";
import { adoptBackgroundJobs } from "../background-adoption.js";
import { type BackgroundJob, jobFinished, JOBS, keepBackgroundJob } from "../background-jobs.js";
import { openJobNow } from "../background-jobs.testing.js";
import { jailedJobsInFlight } from "../jobs-in-flight.js";
import { keptJobReceipts, reportLostKeptJobs } from "../kept-job-records.js";
import { jobJailOf } from "./jail.js";
import { jailAccessOf } from "./jail-access.js";
import { alive, jailRuns, type JailWorld, jailWorld, until } from "./jail-world.testing.js";
import { forgetJailedJob } from "./jailed-job-records.js";
import { sparedJails } from "./jailed-jobs.js";

// A daemon that stops with background commands still running in jails, and the one that starts after it: the boot's own
// sweep and recovery, held to the processes of this test's jails.

const OWNER = "ada@example.com";
const GUEST = "bob@example.com";
const CONVERSATION = "conv-jailed-restart";
const logger = pino({ level: "silent" });

let world: JailWorld;
let store: ReturnType<typeof fleetStoreOver>;
let journal: ReturnType<typeof memoryWatchJournal>;
let roster: Member[];
let stops: (() => void)[] = [];
beforeEach(async () => {
    if (jailRuns.runs) {
        world = await jailWorld();
        store = fleetStoreOver(openConversationsDb(IN_MEMORY));
        journal = memoryWatchJournal();
        roster = [{ email: GUEST, tier: "collaborator", agents: "run", areas: ["site/"] }];
    }
});
afterEach(async () => {
    for (const stop of stops) {
        stop();
    }
    stops = [];
    if (jailRuns.runs) {
        await world.dispose();
    }
});

// One daemon run over the volumes this test keeps between them, with its watch engine going.
const daemon = async () => {
    const { agents, conversations } = memoryFleet(store);
    await agents.init();
    const members = unstubbed<MembersStore>("members", { list: async () => roster });
    const ownerEmail = async () => OWNER;
    const services = {
        config: unstubbed<Config>("config", { historyRoot: world.history }),
        agents,
        conversations,
        logger,
        members,
        ownerEmail,
        watchJournal: journal,
        principalChain: createPrincipalChain({ members, ownerEmail, entry: agents.entry }),
    };
    const { turns, started } = fakeTurns();
    const stop = startWatcherRuntime({
        logger,
        runCheck: watchCheck(world.isolation, { wanted: async () => true, root: world.root, gits: world.gits }),
        turns,
        journal,
        envOf: async () => ({}),
        conversationLive: () => true,
        conversations,
    });
    stops = [stop];
    return { services, started, stop };
};
type Daemon = Awaited<ReturnType<typeof daemon>>;

const conversation = async ({ services }: Daemon, id: string, owner = OWNER): Promise<void> => {
    const turn = { conversationId: id, isolated: false, prompt: "build it", profile: {}, owner: { email: owner } };
    expect(await beginTurn(services.conversations, turn, Date.now())).toBe("begun");
    await services.conversations.send(id, { kind: "settle" }).settled;
};

const jobIn = async ({ services }: Daemon, anchor: IsolationAnchor, command: string, conversationId = CONVERSATION): Promise<BackgroundJob> => {
    const jail = jobJailOf(anchor, await jailAccessOf(services, conversationId));
    const seed = { conversationId, profile: {}, conversations: services.conversations, historyRoot: world.history, ...opt("tmp", anchor.sandbox?.tmp), ...opt("jail", jail) };
    const job = openJobNow(seed, { command, session: `agent-${conversationId}` });
    if (job === undefined) {
        throw new Error("the job dir could not be minted");
    }
    await world.run(anchor, job);
    return job;
};

// What a daemon's start does with what the last one left: `spares` is whether its sweep is told of the jails that hold a
// job, which it was not. Every process here is stamped by this very run, so the sweep is shown them as an earlier one's.
const restarted = async (before: Daemon, spares = true): Promise<Daemon> => {
    before.stop();
    const next = await daemon();
    const left = await jailedJobsInFlight.read(unstubbed("services", next.services));
    const scan = async () => (await world.scan()).map((entry) => ({ ...entry, stamps: { ...entry.stamps, generation: "an-earlier-run" } }));
    await sweepEarlierGenerations({ logger, panePids: async () => new Set(), scan, ...(spares ? { jails: (scanned) => sparedJails(world.history, scanned) } : {}) });
    await new Promise((resolve) => setTimeout(resolve, 500));
    await left.recover({ resume: true, asked: false });
    await restoreWatchers(await journal.list());
    return next;
};

test.skipIf(!jailRuns.runs)(jailRuns.title("a command running in a jail as the daemon restarts goes on, and its end wakes the conversation"), async () => {
    const before = await daemon();
    await conversation(before, CONVERSATION);
    const anchor = await world.jail();
    const job = await jobIn(before, anchor, "echo built; until [ -e go ]; do sleep 0.1; done");
    expect(await adoptBackgroundJobs(before.services.conversations, CONVERSATION, logger)).toBe(1);
    // What else the cut turn ran in there: its runtime, and a command of its own.
    world.inside(anchor, "setsid -f sleep 711 >/dev/null 2>&1");
    expect(await until(async () => (await world.running("sleep 711")) === 1, 10_000)).toBe(true);

    const after = await restarted(before);
    expect([alive(anchor.pid), jobFinished(job), await world.running("sleep 711")]).toEqual([true, false, 0]);
    expect(after.services.conversations.holdings(JOBS).get(job.id)?.fate).toBe("awaited");
    world.inside(anchor, "touch go");
    await waitFor(() => expect(after.started).toHaveLength(1), { timeout: 20_000 });
    expect(after.started[0]?.prompt).toContain("exit 0\nbuilt");
    // A jail kept for its job has nothing left to stand for, and nobody else to end it.
    expect(await until(() => !alive(anchor.pid), 10_000)).toBe(true);
});

test.skipIf(!jailRuns.runs)(jailRuns.title("a command a restart took down in its jail is written down as lost and said, not waited on"), async () => {
    const before = await daemon();
    await conversation(before, CONVERSATION);
    const anchor = await world.jail();
    const job = await jobIn(before, anchor, "echo half; sleep 721");
    const kept = await jobIn(before, anchor, "sleep 722");
    expect(keepBackgroundJob(before.services.conversations, CONVERSATION, kept.id, "the dev server")).toBe("kept");
    expect(await adoptBackgroundJobs(before.services.conversations, CONVERSATION, logger)).toBe(1);
    // The machine went with it: nothing in the jail is running as the next daemon starts.
    process.kill(anchor.pid, "SIGKILL");
    expect(await until(() => !alive(anchor.pid), 10_000)).toBe(true);
    // As a daemon from before the records left one: the watch on it names it still.
    forgetJailedJob(world.history, job.id);
    const receipts = await keptJobReceipts(world.history);
    const after = await restarted(before);
    expect(await Promise.all([job, kept].map(({ dir }) => readFile(join(dir, "status"), "utf8")))).toEqual(["lost\n", "lost\n"]);
    await waitFor(() => expect(after.started).toHaveLength(1), { timeout: 20_000 });
    expect(after.started[0]?.prompt).toContain("did not survive the restart");
    // Nobody waits on the kept one, so its loss is said where the person reads.
    const said: string[] = [];
    await reportLostKeptJobs(world.history, receipts, { append: async (entry) => void said.push(entry.content ?? "") });
    expect(said).toEqual([expect.stringContaining("did not survive the sandbox restart")]);
    expect(await readdir(join(world.history, "jailed-jobs"))).toEqual([]);
});

test.skipIf(!jailRuns.runs)(jailRuns.title("a jail with no job, or none left running, goes at a restart as every jail did"), async () => {
    const before = await daemon();
    await conversation(before, CONVERSATION);
    const [idle, done] = [await world.jail(), await world.jail()];
    world.inside(idle, "setsid -f sleep 731 >/dev/null 2>&1");
    const job = await jobIn(before, done, "true");
    world.inside(done, "setsid -f sleep 732 >/dev/null 2>&1");
    expect(await until(() => jobFinished(job), 10_000)).toBe(true);
    await restarted(before);
    expect(await until(() => !alive(idle.pid) && !alive(done.pid), 10_000)).toBe(true);
});

test.skipIf(!jailRuns.runs)(jailRuns.title("nothing a jail writes of itself keeps it over a restart"), async () => {
    const before = await daemon();
    await conversation(before, CONVERSATION);
    await conversation(before, "conv-jailed-honest");
    const [hostile, honest] = [await world.jail(), await world.jail()];
    const job = await jobIn(before, honest, "sleep 741", "conv-jailed-honest");
    // The daemon's own records, which say whose job is whose, are nowhere in it.
    expect(await readdir(join(world.history, "jailed-jobs"))).toEqual([`${job.id}.json`]);
    expect(world.inside(hostile, `ls ${world.history}/jailed-jobs ${job.dir}`).code).not.toBe(0);
    const ended = await jobIn(before, hostile, "true");
    expect(await until(() => jobFinished(ended), 10_000)).toBe(true);
    // A job file it wrote for itself, a status it took back, and a process dressed as the other conversation's runner.
    const forged = join(hostile.sandbox?.tmp ?? "", "intentic-run-job-0d9c1f7e-0000-4000-8000-000000000000");
    const file = JSON.stringify({ id: "forged", conversationId: "conv-jailed-honest", command: "x", label: "x", session: "agent-x", startedAt: Date.now(), turn: {}, adopted: true });
    world.inside(hostile, `rm -f ${join(ended.dir, "status")}; mkdir -p ${forged} ${job.dir}; echo '${file}' > ${forged}/job.json; echo x > ${forged}/cmd; printf 'sleep 742\\n' > ${forged}/runner; cp ${forged}/runner ${job.dir}/runner; for dir in ${forged} ${job.dir}; do setsid -f bash $dir/runner >/dev/null 2>&1; done`);
    expect(await until(async () => (await world.running("sleep 742")) === 2, 10_000)).toBe(true);
    const after = await restarted(before);
    expect(await until(() => !alive(hostile.pid), 10_000)).toBe(true);
    expect([alive(honest.pid), await world.running("sleep 741")]).toEqual([true, 1]);
    expect(after.services.conversations.holdings(JOBS).entries().map(([id]) => id)).toEqual([job.id]);
});

describe("a jail kept over a restart keeps what it was given then, so it ends", () => {
    const left = async (owner = OWNER) => {
        const before = await daemon();
        await conversation(before, CONVERSATION, owner);
        const anchor = await world.jail();
        const job = await jobIn(before, anchor, "sleep 751");
        expect(keepBackgroundJob(before.services.conversations, CONVERSATION, job.id, "the dev server")).toBe("kept");
        return { before, anchor, job };
    };
    const ends = async ({ before, anchor, job }: Awaited<ReturnType<typeof left>>): Promise<void> => {
        const after = await restarted(before);
        expect(await until(() => !alive(anchor.pid), 10_000)).toBe(true);
        expect(after.services.conversations.holdings(JOBS).get(job.id)?.ended ?? true).toBe(true);
        expect(await readdir(join(world.history, "jailed-jobs"))).toEqual([]);
    };

    test.skipIf(!jailRuns.runs)(jailRuns.title("not while its conversation still may reach that"), async () => {
        const { before, anchor, job } = await left(GUEST);
        await restarted(before);
        // Past the grace after which the sweep kills what its first signal left (generation-sweep.ts endProcess).
        await new Promise((resolve) => setTimeout(resolve, 3_500));
        expect([alive(anchor.pid), await world.running("sleep 751"), jobFinished(job)]).toEqual([true, 1, false]);
    });

    test.skipIf(!jailRuns.runs)(jailRuns.title("when the conversation was archived meanwhile"), async () => {
        const state = await left();
        store.agents.save(store.agents.load().map((entry) => ({ ...entry, archivedAt: Date.now() })));
        await ends(state);
    });

    test.skipIf(!jailRuns.runs)(jailRuns.title("when the conversation is gone"), async () => {
        const state = await left();
        await conversation(state.before, "conv-jailed-other");
        store.agents.remove([CONVERSATION]);
        await ends(state);
    });

    test.skipIf(!jailRuns.runs)(jailRuns.title("when the person it acts for was removed"), async () => {
        const state = await left(GUEST);
        roster = [];
        await ends(state);
    });

    test.skipIf(!jailRuns.runs)(jailRuns.title("when that person reaches fewer folders"), async () => {
        const state = await left(GUEST);
        roster = [{ email: GUEST, tier: "collaborator", agents: "run", areas: ["site/docs/"] }];
        await ends(state);
    });
});
