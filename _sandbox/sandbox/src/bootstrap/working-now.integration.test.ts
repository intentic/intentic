import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import { pino } from "pino";
import { adoptBackgroundJobs } from "../agent/tools/jobs/background-adoption.js";
import { type BackgroundJob, JOB_MAX_MS, jobStatusPath, keepBackgroundJob } from "../agent/tools/jobs/background-jobs.js";
import { openJobNow } from "../agent/tools/jobs/background-jobs.testing.js";
import { armedWatcherCount, armWatcher, startWatcherRuntime } from "../agent/verification/watchers.js";
import { beginTurn } from "../conversations/actor/conversation-actors.testing.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import { quietHolds, JOB_PATIENCE_MS } from "../seams/restart/quiet-holds.js";
import { fakeTurns } from "../seams/turn-starter.testing.js";
import { memoryWatchJournal } from "../store/journals/watch-journal.js";
import { restartWork } from "./restart/quiet-now.js";
import { workingNames, workingNow } from "./working-now.js";

// A background command an agent waits on is work a restart cuts: until 2026-12-29 the restart saw only turns, so an
// automatic update ended a build that printed nothing for ten minutes, though going to sleep waited for its watch.

const logger = pino({ level: "silent" });
const root = mkdtempSync(join(tmpdir(), "working-now-"));
let fleet: ReturnType<typeof memoryFleet>;
let stop = (): void => undefined;
beforeEach(() => {
    fleet = memoryFleet();
    stop = startWatcherRuntime({
        logger,
        runCheck: async () => ({ exitCode: 1, output: "" }),
        turns: fakeTurns().turns,
        journal: memoryWatchJournal(),
        envOf: async () => ({}),
        conversationLive: () => true,
        conversations: fleet.conversations,
    });
});
afterEach(() => stop());
afterAll(() => rmSync(root, { recursive: true, force: true }));

// A conversation whose turn is over, having left this command running.
const leaving = async (conversationId: string, title: string, leave: (job: BackgroundJob) => void = () => undefined): Promise<BackgroundJob> => {
    const turn = { conversationId, isolated: false, prompt: "build it", profile: {}, title };
    expect(await beginTurn(fleet.conversations, turn, Date.now())).toBe("begun");
    const job = openJobNow({ conversationId, profile: {}, conversations: fleet.conversations, tmp: root }, { command: "pnpm build", session: `agent-${conversationId}` });
    if (job === undefined) {
        throw new Error("the job dir could not be minted");
    }
    // What bin/tmux-run writes before it opens the pane; a job without it never ran.
    writeFileSync(join(job.dir, "cmd"), "pnpm build\n");
    leave(job);
    await adoptBackgroundJobs(fleet.conversations, conversationId, logger);
    await fleet.conversations.send(conversationId, { kind: "settle" }).settled;
    return job;
};

test("a restart waits for a background command an agent waits on, by its conversation's name, until it ends", async () => {
    const job = await leaving("conv-building", "Ship the docs");
    expect(workingNow(fleet, "restart")).toEqual([{ kind: "job", name: "Ship the docs (background command)" }]);
    // The agent that asks for the restart itself has already chosen to be cut.
    expect(workingNames(fleet, "restart", "conv-building")).toEqual([]);
    writeFileSync(jobStatusPath(job), "0\n");
    expect(workingNow(fleet, "restart")).toEqual([]);
});

test("a command kept running for the person, one past its time and a watch on anything else are not waited for", async () => {
    await leaving("conv-kept", "Dev server", (job) => expect(keepBackgroundJob(fleet.conversations, "conv-kept", job.id, "the dev server")).toBe("kept"));
    const watch = { conversationId: "conv-kept", note: "the release", command: "false", cwd: root, env: {}, profile: {} };
    expect((await armWatcher(watch)).kind).toBe("armed");
    expect(armedWatcherCount()).toBe(1);
    expect(workingNow(fleet, "restart")).toEqual([]);
    const now = Date.now();
    await leaving("conv-stuck", "Stuck");
    expect(workingNow(fleet, "restart")).toHaveLength(1);
    const later = jest.spyOn(Date, "now").mockReturnValue(now + JOB_MAX_MS + 60_000);
    expect(workingNow(fleet, "restart")).toEqual([]);
    later.mockRestore();
});

test("a conversation at work is named once, whatever it runs beside its turn", async () => {
    await leaving("conv-busy", "Port the parser");
    expect(await beginTurn(fleet.conversations, { conversationId: "conv-busy", isolated: false, prompt: "go on", profile: {} }, Date.now())).toBe("begun");
    expect(workingNow(fleet, "restart")).toEqual([{ kind: "turn", name: "Port the parser" }]);
});

test("a private conversation's title is not said for its command", async () => {
    await leaving("conv-private", "The secret plan");
    const entry = fleet.agents.entry("conv-private");
    const sealed = unstubbed<typeof fleet.agents>("agents", { entry: () => entry && { ...entry, seal: { since: 1, readers: [] } } });
    expect(workingNames({ conversations: fleet.conversations, agents: sealed }, "restart")).toEqual(["conv-private (background command)"]);
});

test("an update waits for it like for an agent, and after a day of waiting no longer", async () => {
    await leaving("conv-building", "Ship the docs");
    const activity = { ...restartWork(fleet), people: [], screenApp: false, terminalAt: 0, dueAt: 0 };
    const now = Date.now();
    expect(quietHolds(activity, now - JOB_PATIENCE_MS + 1_000, now)).toEqual([{ kind: "agents", names: ["Ship the docs (background command)"] }]);
    expect(quietHolds(activity, now - JOB_PATIENCE_MS, now)).toEqual([]);
    // An agent at work is waited for however long it takes.
    expect(await beginTurn(fleet.conversations, { conversationId: "conv-turn", isolated: false, prompt: "go", profile: {}, title: "Port the parser" }, now)).toBe("begun");
    const both = { ...activity, ...restartWork(fleet) };
    expect(quietHolds(both, now, now)).toEqual([{ kind: "agents", names: ["Port the parser", "Ship the docs (background command)"] }]);
    expect(quietHolds(both, now - JOB_PATIENCE_MS, now)).toEqual([{ kind: "agents", names: ["Port the parser"] }]);
});
