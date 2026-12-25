import { pino } from "pino";
import { waitFor } from "@intentic/testing/bun";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { fakeTurns } from "../../../seams/turn-starter.testing.js";
import { capacityNoticer } from "../capacity-reopened.js";
import { CHILDREN, settleChild } from "../child-records.js";
import type { ChildRecord } from "../children.js";
import { noteSpawnedChild, openSpawnedChild, resetSubagents, settleSpawnedChild, waitForSubagent } from "../subagents.js";

/* 2026-10-17: the second Claude account came back while the parent sat in its wait; only a log line said so. Since
   2026-11-17 a notice names only children the news is about: five others had each cut a parent's 1800 s wait short. */

const actors = memoryFleet().conversations;
const logger = pino({ level: "silent" });
const back = { provider: "claude", account: "acct-2", label: "work@example.com", from: "spent" } as const;

beforeEach(() => {
    resetSubagents(actors);
    actors.holdings(CHILDREN).clear();
});

const noticer = (turns: ReturnType<typeof fakeTurns>) =>
    capacityNoticer({ conversations: actors, doors: { turns: turns.turns }, profileOf: () => ({ agent: "claude" }), logger, now: () => 0 });
const open = (id: string, provider = "claude", description = id): void => {
    openSpawnedChild({ conversationId: "parent-1", conversations: actors, subagentsDir: undefined }, { id, description, provider });
};
const failed = (id: string, capacity = true): void => {
    open(id);
    settleChild(actors, id, { status: "failed", report: "", error: "limit", capacity });
};

// What a parent parked on a live child hears as each account comes back, by the children each notice names.
const heardWhileWaiting = async (...accounts: readonly string[]): Promise<readonly string[][]> => {
    open("sub-busy");
    const parked = waitForSubagent(actors, "parent-1", { target: "sub-busy", until: ["finished"], timeoutMs: 5_000 });
    const turns = fakeTurns({ live: true });
    const tell = noticer(turns);
    for (const account of accounts) {
        tell({ ...back, account });
    }
    // The last one told is always heard, so nothing said is still on its way.
    await waitFor(() => expect(turns.steers.at(-1)?.text).toContain("`sub-paused`"));
    settleSpawnedChild(actors, "sub-busy", { status: "completed", report: "done" });
    await parked;
    return turns.steers.map((steer) => [...steer.text.matchAll(/`(sub-[a-z]+)`/gu)].map((match) => match[1] ?? ""));
};

const paused = (): void => {
    open("sub-paused");
    noteSpawnedChild(actors, "sub-paused", { status: "paused", summary: "Paused, not finished.", error: "limit" });
};

test("names a failed child once per ending and a paused one each time, once per account in ten minutes", async () => {
    failed("sub-limit");
    paused();
    expect(await heardWhileWaiting("acct-2", "acct-2", "acct-3")).toEqual([["sub-limit", "sub-paused"], ["sub-paused"]]);
});

test("leaves out a child that failed for another reason, and one its parent has replaced by task or by name", async () => {
    failed("sub-prep", false);
    failed("sub-old");
    open("sub-new", "claude", "sub-old");
    const spec = { prompt: "task", provider: "claude", model: "sonnet" } as const;
    // SAFETY: the chain reads only the parent, the spec and when it started.
    const kid = (fields: Partial<ChildRecord>): ChildRecord => ({ spec, startedAt: 0, ...fields }) as ChildRecord;
    actors.holdings(CHILDREN).hold("parent-1", "sub-retried", kid({}), "sub-retried");
    failed("sub-retried");
    open("sub-again", "claude", "worded anew");
    actors.holdings(CHILDREN).hold("parent-1", "sub-again", kid({ spec: { ...spec, retryOf: "sub-retried", taskId: "sub-retried" }, startedAt: Date.now() }), "sub-again");
    paused();
    expect(await heardWhileWaiting("acct-2")).toEqual([["sub-paused"]]);
});

test("tells nobody when no parent is waiting", () => {
    const turns = fakeTurns({ live: true });
    failed("sub-limit");
    noticer(turns)(back);
    expect(turns.steers).toEqual([]);
});
