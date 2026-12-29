import { IN_MEMORY } from "@intentic/base/sqlite";
import { sqliteAgentsStore } from "../../conversations/registry/agents-store.js";
import { openConversationsDb } from "../conversations-db.js";
import { conversationEntry } from "../../conversations/registry/agents-store.testing.js";
import { type JournalledFire, type JournalledTurn, sqliteTurnJournal } from "./turn-journal.js";

// The journal's two tables on an in-memory database: a turn's row hangs off its conversation's, a fire's off nothing.

const registered = (...ids: string[]) => {
    const db = openConversationsDb(IN_MEMORY);
    sqliteAgentsStore(db).save(ids.map((id) => conversationEntry({ id })));
    return { db, journal: sqliteTurnJournal(db) };
};

const turn = (over: Partial<JournalledTurn> = {}): JournalledTurn => ({
    kind: "turn",
    turn: { conversationId: "c-1", prompt: "ship it" },
    startedAt: 10,
    attempts: 0,
    ...over,
});

const fire = (over: Partial<JournalledFire> = {}): JournalledFire => ({
    kind: "automation",
    automationId: "nightly",
    conversationId: "a-nightly-1",
    startedAt: 20,
    attempts: 0,
    ...over,
});

describe("sqliteTurnJournal", () => {
    it("both kinds round-trip whole, each under its own key, and clear independently", async () => {
        const { journal } = registered("c-1");
        expect(await journal.list()).toEqual([]);
        const parked = turn({
            sessionId: "sess-1",
            run: { id: "run-1", rows: [{ role: "user", text: "ship it", sentAt: 10, run: "run-1" }] },
            parked: [
                {
                    kind: "question",
                    requestId: "q-1",
                    questions: [{ question: "Which?", header: "Pick", multiSelect: false, options: [{ label: "A", description: "the first" }] }],
                },
            ],
        });
        await journal.recordTurn(parked);
        await journal.recordFire(fire({ payload: "ping", origin: { automationId: "nightly", provider: "webhook" }, title: "Nightly" }));

        expect(await journal.list()).toEqual([
            parked,
            fire({ payload: "ping", origin: { automationId: "nightly", provider: "webhook" }, title: "Nightly" }),
        ]);

        await journal.clearTurn("c-1");
        expect((await journal.list()).map((entry) => entry.kind)).toEqual(["automation"]);
        await journal.clearFire("a-nightly-1");
        expect(await journal.list()).toEqual([]);
    });

    // Threads of one team-chat automation are worked on side by side (automations/scheduler.ts), so the journal holds
    // a fire per conversation rather than one per automation, and each clears alone.
    it("holds one fire per conversation, two of one automation included, and clears each by its conversation", async () => {
        const { journal } = registered();
        const t1 = fire({ conversationId: "a-team-t1", automationId: "team", thread: "discord:team:c1/t1" });
        const t2 = fire({ conversationId: "a-team-t2", automationId: "team", thread: "discord:team:c1/t2", startedAt: 21 });
        await journal.recordFire(t1);
        await journal.recordFire(t2);
        expect(await journal.list()).toEqual([t1, t2]);
        // A re-fire's fresh entry on the same conversation replaces the spent one.
        await journal.recordFire({ ...t1, attempts: 1, startedAt: 22 });
        expect(await journal.list()).toEqual([t2, { ...t1, attempts: 1, startedAt: 22 }]);
        await journal.clearFire("a-team-t2");
        expect(await journal.list()).toEqual([{ ...t1, attempts: 1, startedAt: 22 }]);
    });

    it("a second turn on the same conversation replaces the row whole, the first one's session with it", async () => {
        const { journal } = registered("c-1");
        await journal.recordTurn(turn({ sessionId: "sess-1" }));
        await journal.recordTurn(turn({ turn: { conversationId: "c-1", prompt: "again" }, startedAt: 30, attempts: 1 }));
        expect(await journal.list()).toEqual([turn({ turn: { conversationId: "c-1", prompt: "again" }, startedAt: 30, attempts: 1 })]);
    });

    it("refuses a turn for a conversation that has no row, and files a fire whose conversation does not exist yet", async () => {
        const { journal } = registered();
        await expect(journal.recordTurn(turn())).rejects.toThrow("FOREIGN KEY constraint failed");
        await journal.recordFire(fire());
        expect(await journal.list()).toEqual([fire()]);
    });

    // The current release parked a gate's offer with its turn, and put it back after a restart.
    it("a gate's offer an older build parked is left out: its turn is one a restart cut, and what else it waited on is put back", async () => {
        const { db, journal } = registered("c-1", "c-2");
        const offer = { kind: "payment_offer", requestId: "r-pay", offer: { url: "https://api.example.com/x", amountUsd: "0.10" } };
        const plan = { kind: "plan", requestId: "r-plan", text: "1. Ship it" };
        for (const [id, parked] of [
            ["c-1", [offer]],
            ["c-2", [offer, plan]],
        ] as const) {
            await journal.recordTurn(turn({ turn: { conversationId: id, prompt: "ship it" } }));
            db.db.prepare("UPDATE turn_journal SET parked = ? WHERE conversation_id = ?").run(JSON.stringify(parked), id);
        }
        expect(await journal.list()).toEqual([turn(), turn({ turn: { conversationId: "c-2", prompt: "ship it" }, parked: [{ kind: "plan", requestId: "r-plan", text: "1. Ship it" }] })]);
    });

    it("a row this build cannot read is skipped and left, and costs no other entry its resume", async () => {
        const { db, journal } = registered("c-1", "c-2");
        db.db.prepare("INSERT INTO turn_journal(conversation_id, started_at, attempts, turn) VALUES ('c-2', 5, 0, '{}')").run();
        // An admission of a kind only a newer build knows, the same.
        db.db.prepare("INSERT INTO fire_admission(id, entry) VALUES ('f-1', ?)").run(JSON.stringify({ ...fire({ id: "f-1" }), state: "paused" }));
        await journal.recordTurn(turn());
        expect(await journal.list()).toEqual([turn()]);
        expect(db.rowsOf("c-2")["turn_journal"]).toEqual([
            { conversation_id: "c-2", started_at: 5, attempts: 0, turn: {}, session_id: null, parked: null, run: null },
        ]);
    });

    // A build that does not write the column leaves it standing under the next turn it journals; that turn is not this run.
    it("a run journalled under another start is not taken for the turn the row now holds", async () => {
        const { db, journal } = registered("c-1");
        await journal.recordTurn(turn({ run: { id: "run-1" } }));
        // What an older build's upsert leaves: every column it knows rewritten, `run` untouched.
        db.db.exec("UPDATE turn_journal SET started_at = 20 WHERE conversation_id = 'c-1'");
        expect(await journal.list()).toEqual([turn({ startedAt: 20 })]);
    });

    // Rows a later build can no longer read cost only themselves: the entry, its cards and its run's id still come back.
    // Written as the stop is pressed, so a boot that finds the row leaves the run stopped (2026-12-29).
    it("a stop comes back with the run it ended, of a turn and of a fire", async () => {
        const { journal } = registered("c-1");
        const stoppedTurn = turn({ run: { id: "run-1", stopped: true } });
        const stoppedFire = fire({ id: "fire-1", state: "running", run: { id: "run-2", stopped: true } });
        await journal.recordTurn(stoppedTurn);
        await journal.recordFire(stoppedFire);
        expect(await journal.list()).toEqual([stoppedTurn, stoppedFire]);
    });

    it("a run whose rows no longer read keeps its id, and the entry still comes back", async () => {
        const { db, journal } = registered("c-1");
        await journal.recordTurn(turn());
        db.db.prepare("UPDATE turn_journal SET run = ? WHERE conversation_id = 'c-1'").run(JSON.stringify({ id: "run-1", startedAt: 10, rows: [{ role: "robot" }] }));
        expect(await journal.list()).toEqual([turn({ run: { id: "run-1" } })]);
    });
});
