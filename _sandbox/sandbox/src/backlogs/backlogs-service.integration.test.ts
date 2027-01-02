import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Backlog, BacklogPace } from "@intentic/sandbox-contract/schemas/backlogs";
import type { AgentNext } from "@intentic/sandbox-contract/schemas/agent-next";
import type { BatchEnd } from "./backlog-rules.js";
import type { Backlogs, BacklogsDeps, BatchTurn } from "./backlogs-service.js";
import { agentWho, backlogsAt, day, handed, item } from "./backlogs-slice.testing.js";

// A list worked through in batches, over its real files: what each batch is handed, what becomes of it, and when the next
// one comes. The clock and the agent are the suite's.

const LIST: Backlog = { id: "videos", title: "Videos", brief: "Watch it and note what is new.", batch: 2, order: "oldest" };
const HOUR = 60 * 60_000;
const GOING: BacklogPace = { kind: "going" };

const setup = async (over: Partial<BacklogsDeps> = {}, list: Backlog = LIST) => {
    const root = mkdtempSync(join(tmpdir(), "backlogs-"));
    const clock = { now: Date.parse("2026-12-30T10:00:00Z") };
    const seen: string[][] = [];
    const turns: BatchTurn[] = [];
    const recording = agentWho(() => backlogs, () => "done", seen);
    const make = (more: Partial<BacklogsDeps> = {}): Backlogs =>
        backlogsAt(root, {
            now: () => clock.now,
            run: async (turn) => {
                turns.push(turn);
                return recording(turn);
            },
            ...over,
            ...more,
        });
    let backlogs = make();
    await backlogs.save(list);
    // Passes until nothing more is due, as the nudge after each batch asks for in the sandbox.
    const settle = async (most = 20): Promise<void> => {
        for (let pass = 0; pass < most; pass += 1) {
            await backlogs.pass();
            await backlogs.settledBatches();
        }
    };
    const only = async () => (await backlogs.list())[0]!;
    const reboot = (more: Partial<BacklogsDeps> = {}): Backlogs => (backlogs = make(more));
    return { backlogs: () => backlogs, clock, seen, turns, settle, only, reboot };
};

test("a new list waits for its pace, then goes oldest first, batch after batch, in one chat", async () => {
    const { backlogs, seen, turns, settle, only } = await setup();
    await backlogs().add("videos", [item("c", { at: day("2026-09-01") }), item("a", { at: day("2026-07-01") }), item("b", { at: day("2026-08-01") }), item("d", { at: day("2026-10-01") })]);
    await settle(3);
    expect(seen).toEqual([]);
    await backlogs().setPace("videos", GOING);
    await settle();
    expect(seen).toEqual([["a", "b"], ["c", "d"]]);
    expect(new Set(turns.map(({ conversationId }) => conversationId)).size).toBe(1);
    expect(await only()).toMatchObject({ counts: { waiting: 0, done: 4 }, pace: GOING, batchNow: [], conversationId: turns[0]?.conversationId });
    expect(turns[0]?.prompt).toContain("Watch it and note what is new.");
    expect(turns[0]?.prompt).toContain("backlogs settle videos <item id>");
});

test("a list with no end takes what arrives later, a part batch an hour after the last", async () => {
    const { backlogs, clock, seen, settle, only } = await setup();
    await backlogs().setPace("videos", GOING);
    await backlogs().add("videos", [item("a"), item("b")]);
    await settle();
    await backlogs().add("videos", [item("c"), item("a")]);
    await settle(3);
    expect(seen).toEqual([["a", "b"]]);
    expect((await only()).nextAt).toBe(clock.now + HOUR);
    clock.now += HOUR;
    await settle();
    expect(seen).toEqual([["a", "b"], ["c"]]);
});

test("a pace runs until its number of batches, its time, its month, or nothing is left", async () => {
    const months = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"].map((month) => item(month, { at: day(`${month}-15`) }));
    const until = async (pace: BacklogPace, during?: (clock: { now: number }) => void) => {
        const { backlogs, clock, seen, settle, only } = await setup({}, { ...LIST, batch: 1 });
        await backlogs().add("videos", months);
        await backlogs().setPace("videos", pace);
        for (let batch = 0; batch < 10; batch += 1) {
            await settle(1);
            during?.(clock);
        }
        return { taken: seen.flat(), pace: (await only()).pace };
    };
    const off = { kind: "off" } as const;
    expect(await until({ kind: "going", until: { kind: "batches", left: 2 } })).toEqual({ taken: ["2026-06", "2026-07"], pace: off });
    expect(await until({ kind: "going", until: { kind: "month", month: "2026-08" } })).toEqual({ taken: ["2026-06", "2026-07", "2026-08"], pace: off });
    const at = Date.parse("2026-12-30T10:25:00Z");
    expect(await until({ kind: "going", until: { kind: "time", at } }, (clock) => (clock.now += 10 * 60_000))).toEqual({ taken: ["2026-06", "2026-07", "2026-08"], pace: off });
});

test("daily is one batch at its time, late rather than lost, and never two for one day", async () => {
    const { backlogs, clock, seen, settle, only } = await setup();
    await backlogs().add("videos", ["a", "b", "c", "d", "e"].map((id, n) => item(id, { at: day("2026-07-01") + n })));
    await backlogs().setPace("videos", { kind: "daily", at: "08:40" });
    await settle(3);
    expect(seen).toEqual([]);
    const next = Date.parse("2026-12-31T08:40:00Z");
    expect((await only()).nextAt).toBe(next);
    expect(await backlogs().nextAt()).toBe(next);
    // The computer slept through two mornings.
    clock.now = Date.parse("2027-01-01T15:00:00Z");
    await settle();
    expect(seen).toEqual([["a", "b"]]);
    clock.now = Date.parse("2027-01-02T08:40:00Z");
    await settle();
    expect(seen).toEqual([["a", "b"], ["c", "d"]]);
});

test("a day with nothing waiting is over: what arrives after it waits for the next", async () => {
    const { backlogs, clock, seen, settle } = await setup();
    await backlogs().setPace("videos", { kind: "daily", at: "11:00" });
    clock.now += HOUR;
    await settle(3);
    await backlogs().add("videos", [item("a")]);
    clock.now += HOUR;
    await settle(3);
    expect(seen).toEqual([]);
    clock.now += 23 * HOUR;
    await settle(3);
    expect(seen).toEqual([["a"]]);
});

test("one source can be worked through alone, and best first where the list says so", async () => {
    const { backlogs, seen, settle, only } = await setup({}, { ...LIST, order: "top" });
    await backlogs().add("videos", [item("a", { group: "one", rank: 1 }), item("b", { group: "two", rank: 5 }), item("c", { group: "one", rank: 4 }), item("d", { group: "one", rank: 3 })]);
    await backlogs().setPace("videos", { kind: "going", until: { kind: "batches", left: 1 } }, "one");
    await settle();
    expect(seen).toEqual([["c", "d"]]);
    expect(await only()).toMatchObject({ group: "one", counts: { waiting: 1, done: 2 }, groups: [{ name: "one", waiting: 1 }, { name: "two", waiting: 1 }] });
    await backlogs().setPace("videos", { kind: "off" }, null);
    expect((await only()).counts.waiting).toBe(2);
});

test("the line answers what the next batches take first, then what the pace leaves out", async () => {
    const { backlogs } = await setup();
    await backlogs().add("videos", [item("old", { at: day("2026-07-01"), group: "x" }), item("mid", { at: day("2026-08-01"), group: "y" }), item("new", { at: day("2026-09-01"), group: "x" }), item("last", { at: day("2026-10-01"), group: "y" })]);
    const line = async () => (await backlogs().items("videos", { state: "waiting", limit: 10 }))?.items.map(({ id }) => id);
    expect(await line()).toEqual(["old", "mid", "new", "last"]);
    // An hour nobody reaches in this test, so nothing is taken while the line is read.
    await backlogs().setPace("videos", { kind: "daily", at: "08:40" }, "y");
    expect(await line()).toEqual(["mid", "last", "old", "new"]);
});

test("what a batch leaves unrecorded comes back once, then is asked about; two batches that recorded nothing stop it", async () => {
    const { backlogs, clock, seen, settle, only } = await setup({ run: async (turn) => agentWho(() => backlogs(), () => undefined, seen)(turn) });
    await backlogs().add("videos", [item("a"), item("b"), item("c")]);
    await backlogs().setPace("videos", GOING);
    await settle(3);
    expect(seen).toEqual([["a", "b"]]);
    clock.now += 5 * 60_000;
    await settle(3);
    expect(seen).toEqual([["a", "b"], ["a", "b"]]);
    expect(await only()).toMatchObject({ pace: { kind: "off" }, counts: { ask: 2, waiting: 1 }, trouble: expect.stringContaining("without recording") });
});

test("a person's yes to a question starts a batch of its own, whatever the pace, and a no settles it", async () => {
    const answers = new Map<string, "ask" | "done">([
        ["a", "ask"],
        ["b", "ask"],
    ]);
    const { backlogs, turns, settle, only } = await setup({
        run: async (turn) => {
            turns.push(turn);
            return agentWho(() => backlogs(), (id) => answers.get(id) ?? "done")(turn);
        },
    });
    await backlogs().add("videos", [item("a"), item("b"), item("c", { at: day("2026-08-01") })]);
    await backlogs().setPace("videos", { kind: "going", until: { kind: "batches", left: 1 } });
    await settle();
    expect((await only()).counts).toMatchObject({ ask: 2, waiting: 1 });
    answers.set("a", "done");
    await backlogs().answer("videos", ["a"], true);
    await backlogs().answer("videos", ["b"], false);
    await settle();
    expect(turns.map(handed)).toEqual([["a", "b"], ["a"]]);
    expect(turns[1]?.prompt).toContain("said yes");
    expect((await only()).counts).toEqual({ waiting: 1, working: 0, done: 1, nothing: 1, ask: 0 });
});

test("a batch that failed is tried once more; one a person stopped puts its items back and ends the run", async () => {
    let end: BatchEnd = { kind: "failed", detail: "No model can serve this." };
    const { backlogs, clock, turns, settle, only } = await setup({
        run: async (turn) => {
            turns.push(turn);
            return end;
        },
    });
    await backlogs().add("videos", [item("a"), item("b")]);
    await backlogs().setPace("videos", GOING);
    await settle(3);
    expect(turns).toHaveLength(1);
    expect(await only()).toMatchObject({ pace: GOING, trouble: "No model can serve this.", nextAt: clock.now + 5 * 60_000 });
    clock.now += 5 * 60_000;
    await settle(3);
    expect(turns).toHaveLength(2);
    expect(await only()).toMatchObject({ pace: { kind: "off" }, counts: { waiting: 2, ask: 0 }, trouble: "No model can serve this." });

    end = { kind: "stopped" };
    await backlogs().setPace("videos", GOING);
    await settle(3);
    expect(turns).toHaveLength(3);
    const stopped = await only();
    expect(stopped).toMatchObject({ pace: { kind: "off" }, counts: { waiting: 2 } });
    expect(stopped.trouble).toBeUndefined();
});

test("switched off, the batch in progress is finished and no other starts", async () => {
    const gate = Promise.withResolvers<void>();
    const { backlogs, turns, settle, only } = await setup({
        run: async (turn) => {
            turns.push(turn);
            expect(turn.goesOn()).toBe(true);
            await gate.promise;
            expect(turn.goesOn()).toBe(false);
            expect(turn.signal.aborted).toBe(true);
            return agentWho(() => backlogs(), () => "nothing")(turn);
        },
    });
    await backlogs().add("videos", ["a", "b", "c", "d"].map((id) => item(id)));
    await backlogs().setPace("videos", GOING);
    await backlogs().pass();
    expect((await only()).batchNow.map(({ id }) => id)).toEqual(["a", "b"]);
    await backlogs().setPace("videos", { kind: "off" });
    gate.resolve();
    await settle(3);
    expect(turns).toHaveLength(1);
    expect(await only()).toMatchObject({ pace: { kind: "off" }, counts: { waiting: 2, nothing: 2 }, batchNow: [] });
});

test("a batch waits while somebody talks in its chat, and opens another once that chat was filed away", async () => {
    let busy = false;
    let filed = false;
    const { backlogs, turns, settle } = await setup({ busy: () => busy, open: () => !filed });
    await backlogs().add("videos", ["a", "b", "c", "d", "e", "f"].map((id) => item(id)));
    await backlogs().setPace("videos", { kind: "going", until: { kind: "batches", left: 3 } });
    await settle(1);
    busy = true;
    await settle(3);
    expect(turns).toHaveLength(1);
    busy = false;
    await settle(1);
    filed = true;
    await settle(1);
    const chats = turns.map(({ conversationId }) => conversationId);
    expect(chats[1]).toBe(chats[0]!);
    expect(chats[2]).not.toBe(chats[0]!);
});

test("a batch a restart cut goes on with what it had not recorded, and stands down where a restart resumes nothing", async () => {
    const never = new Promise<BatchEnd>(() => {});
    const first = await setup({
        run: async (turn) => {
            await first.backlogs().settle("videos", { items: ["a"], state: "done", note: "Noted." });
            void turn;
            return never;
        },
    });
    await first.backlogs().add("videos", [item("a"), item("b")]);
    await first.backlogs().setPace("videos", GOING);
    await first.backlogs().pass();
    const later = first.reboot({ run: async (turn) => agentWho(() => first.backlogs(), () => "nothing", first.seen)(turn) });
    expect(await later.cut()).toEqual(["videos"]);
    await later.recover("videos", true, "");
    await later.settledBatches();
    expect(first.seen).toEqual([["b"]]);
    expect(await first.only()).toMatchObject({ counts: { done: 1, nothing: 1 }, batchNow: [] });

    const held = await setup({ run: () => never });
    await held.backlogs().add("videos", [item("a")]);
    await held.backlogs().setPace("videos", GOING);
    await held.backlogs().pass();
    const next = held.reboot();
    await next.recover("videos", false, "Resuming after a restart is off.");
    expect(await held.only()).toMatchObject({ pace: { kind: "off" }, counts: { waiting: 1 }, trouble: "Resuming after a restart is off." });
});

test("a list arrives with what was settled elsewhere, months and sources counted; a removed one is gone whole", async () => {
    const { backlogs, only } = await setup();
    expect(
        await backlogs().add("videos", [
            item("a", { state: "done", note: "Fixed in July.", group: "one" }),
            item("b", { at: day("2026-07-20"), group: "one" }),
            item("c", { at: day("2026-08-02"), group: "two" }),
        ]),
    ).toEqual({ added: 3, known: 0 });
    expect(await backlogs().add("videos", [item("a")])).toEqual({ added: 0, known: 1 });
    expect(await only()).toMatchObject({
        counts: { waiting: 2, done: 1 },
        months: [
            { month: "2026-07", waiting: 1, settled: 1 },
            { month: "2026-08", waiting: 1, settled: 0 },
        ],
    });
    expect(await backlogs().items("videos", { state: "done", limit: 10 })).toMatchObject({ total: 1, items: [{ id: "a", note: "Fixed in July." }] });
    expect(await backlogs().settle("videos", { items: ["b", "nope"], state: "nothing" })).toEqual({ settled: ["b"], unknown: ["nope"] });
    expect(await backlogs().remove("videos")).toBe(true);
    expect(await backlogs().add("videos", [item("a")])).toBeUndefined();
    await backlogs().save(LIST);
    expect((await only()).counts.waiting).toBe(0);
});

test("a batch whose session is held for its allowance is held, not running, and windows hear the session's turn", async () => {
    const root = mkdtempSync(join(tmpdir(), "backlogs-held-"));
    const clock = { now: Date.parse("2026-12-30T10:00:00Z") };
    const session: { live: boolean; next?: AgentNext | undefined } = { live: false };
    let listener: ((conversationId: string) => void) | undefined;
    let release: (() => void) | undefined;
    let chatId = "";
    let pushes = 0;
    const backlogs = backlogsAt(root, {
        now: () => clock.now,
        busy: () => session.live,
        nextOf: () => session.next,
        observeSession: (fn) => {
            listener = fn;
            return () => {
                listener = undefined;
            };
        },
        moved: () => {
            pushes += 1;
        },
        run: async (turn) => {
            chatId = turn.conversationId;
            session.live = true;
            await new Promise<void>((resolve) => {
                release = resolve;
            });
            return { kind: "ended" };
        },
    });
    const flush = async (): Promise<void> => {
        for (let i = 0; i < 5; i += 1) {
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
    };
    backlogs.start();
    try {
        await backlogs.save(LIST);
        await backlogs.add("videos", [item("a"), item("b")]);
        await backlogs.setPace("videos", GOING);
        await backlogs.pass();
        await flush();
        expect(chatId).not.toBe("");
        const open = async () => (await backlogs.list())[0]!;
        expect((await open()).standing).toMatchObject({ kind: "running", of: 2 });

        // The turn hits its allowance wall: no run is live now, and AgentNext carries its re-run. Ledger has not changed.
        session.live = false;
        session.next = { kind: "rerun", at: clock.now + 2 * HOUR };
        const beforePush = pushes;
        listener?.(chatId);
        await flush();
        expect(pushes).toBeGreaterThan(beforePush);
        const held = await open();
        expect(held.batchNow).toHaveLength(2);
        expect(held.standing).toEqual({ kind: "held", settled: 0, of: 2, next: { kind: "rerun", at: clock.now + 2 * HOUR } });

        // A limit whose owner's answer is to wait for their press: no next by itself, still held.
        session.next = undefined;
        listener?.(chatId);
        await flush();
        expect((await open()).standing).toEqual({ kind: "held", settled: 0, of: 2 });

        // The re-run begins: back to running, and only now.
        session.live = true;
        listener?.(chatId);
        await flush();
        expect((await open()).standing).toMatchObject({ kind: "running" });

        session.live = false;
        listener?.(chatId);
        await flush();
        expect((await open()).standing.kind).toBe("held");
    } finally {
        release?.();
        await backlogs.settledBatches();
        backlogs.stop();
    }
    expect(listener).toBeUndefined();
});
