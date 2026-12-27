import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TranscriptRow, TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import type { TurnCheckpoint, TurnCheckpoints } from "../store/journals/turn-checkpoints.js";
import { agentToolChildren, type AgentTranscriptDeps, agentTranscriptPage } from "./agent-transcript.js";
import { PAGE_TEXT_CAP } from "./record/record-rows.js";
import { fileTranscriptRecord, MAX_WINDOW_BYTES } from "./transcript-record.js";

// Pins that a window's cost scales with the window, not the conversation's length, in bytes and rows, never in time.

// Byte budget a single conversation open must stay under.
const OPEN_BUDGET_BYTES = 1_000_000;

const dir = (): Promise<string> => mkdtemp(join(tmpdir(), "transcript-scale-"));

const filler = (length: number, seed: string): string => {
    const unit = `${seed} `;
    return unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
};

const call = (turn: number, index: number): TranscriptTool => ({
    id: `call_${turn}_${index}`,
    name: index % 2 === 0 ? "Read" : "Edit",
    category: index % 2 === 0 ? "read" : "edit",
    status: "completed",
    target: `_sandbox/sandbox/src/sessions/module-${index}.ts`,
    locations: [{ path: `_sandbox/sandbox/src/sessions/module-${index}.ts`, line: turn }],
    content: [{ type: "text", text: filler(1_500, `tool output for call ${turn}/${index}`) }],
});

// One turn as the record holds it: a user row, then one assistant row per prose block carrying its thinking and tool
// calls. Sized like a real working turn, not a minimal one.
const turnRows = (turn: number): TranscriptRow[] => [
    { role: "user", text: filler(180, `ask number ${turn}`), sentAt: 1_700_000_000_000 + turn * 60_000, messageId: `m-${turn}` },
    ...[0, 1, 2].map((block): TranscriptRow => ({
        role: "assistant",
        text: filler(700, `answer block ${block} of turn ${turn}`),
        thinking: filler(500, `reasoning ${block}/${turn}`),
        tools: [call(turn, block)],
        ...(block === 2 ? { usage: { costUsd: 0.03, inputTokens: 12_000, outputTokens: 900, durationMs: 21_000, numTurns: 1 } } : {}),
    })),
];

const ROWS_PER_TURN = turnRows(0).length;

// Appends one turn at a time, as turn settlement does, so the file matches what the daemon would write.
const write = async (root: string, conversationId: string, turns: number): Promise<void> => {
    const record = fileTranscriptRecord(root);
    for (let turn = 0; turn < turns; turn += 1) {
        await record.append(conversationId, turnRows(turn));
    }
};

// A record of 100 turns written once and only read after: every append is a durable write.
let long: Promise<string> | undefined;
const longRecord = (): Promise<string> =>
    (long ??= dir().then(async (root) => {
        await write(root, "c-100", 100);
        return root;
    }));

const anchorsOf = (indices: readonly number[]): TurnCheckpoints => {
    const all = new Map<number, TurnCheckpoint>(indices.map((index) => [index, { kind: "tree", snapshot: `snap-${index}` }]));
    return {
        record: () => Promise.resolve(),
        of: (_id, index) => Promise.resolve(all.get(index)),
        all: () => Promise.resolve(all),
        truncate: () => Promise.resolve(),
    };
};

describe("opening a long conversation", () => {
    // No fan-out, no oversized tool result: length alone.
    it("answers a window within one open's budget, not a conversation, and a short one whole", async () => {
        const record = fileTranscriptRecord(await longRecord());
        const deps = { record, turnCheckpoints: anchorsOf(Array.from({ length: 100 }, (_, turn) => turn * ROWS_PER_TURN)) };
        const page = await agentTranscriptPage(deps, { id: "c-100" });
        expect(page.more).toBe(true);
        expect(page.rows.length).toBeLessThan(100 * ROWS_PER_TURN);
        expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(OPEN_BUDGET_BYTES);

        const root = await dir();
        await write(root, "c-brief", 3);
        const brief = await fileTranscriptRecord(root).window("c-brief", {});
        expect(brief).toMatchObject({ from: 0, more: false });
        expect(brief.rows).toHaveLength(3 * ROWS_PER_TURN);
    });
});

describe("the transcript window", () => {
    // rewindIndex is the message's absolute position in the whole record; the rewind route, fork and turn-checkpoints
    // checkpoints all address it directly.
    it("starts at a user message, never mid-turn, its rewind indices counted from the start of the record", async () => {
        const record = fileTranscriptRecord(await longRecord());
        const deps = { record, turnCheckpoints: anchorsOf(Array.from({ length: 100 }, (_, turn) => turn * ROWS_PER_TURN)) };

        const page = await agentTranscriptPage(deps, { id: "c-100" }, { turns: 5 });

        const turns = [95, 96, 97, 98, 99].map((turn) => turn * ROWS_PER_TURN);
        expect(page).toMatchObject({ from: turns[0], more: true });
        expect(page.rows[0]?.role).toBe("user");
        const stamped = page.rows.filter((row) => row.rewindIndex !== undefined);
        expect(stamped.map((row) => [row.role, row.rewindIndex, row.checkpointId])).toEqual(turns.map((index) => ["user", index, `snap-${index}`]));
    });

    // `from` doubles as the next page's `before`.
    it("pages back through the whole record without a gap or a repeat", async () => {
        const root = await dir();
        const turns = 47;
        await write(root, "c-pages", turns);
        const record = fileTranscriptRecord(root);

        const collected: TranscriptRow[] = [];
        let before: number | undefined;
        let pages = 0;
        for (;;) {
            const page = await record.window("c-pages", { turns: 6, ...(before === undefined ? {} : { before }) });
            collected.unshift(...page.rows);
            pages += 1;
            if (!page.more) {
                expect(page.from).toBe(0);
                break;
            }
            before = page.from;
            expect(pages).toBeLessThan(20);
        }

        expect(pages).toBe(Math.ceil(turns / 6));
        expect(collected.length).toBe(turns * ROWS_PER_TURN);
        expect(collected.map((row) => row.text)).toEqual((await record.read("c-pages")).map((row) => row.text));
    });

    // Row ceiling wins over the turn boundary: the page splits inside the turn, and `more` reflects that.
    it("bounds a single fanned-out turn by rows, not just by turns", async () => {
        const root = await dir();
        const record = fileTranscriptRecord(root);
        await record.append("c-fanout", [
            { role: "user", text: "go" },
            ...Array.from({ length: 900 }, (_, index): TranscriptRow => ({ role: "assistant", text: `step ${index}`, tools: [call(0, index)] })),
        ]);

        const page = await record.window("c-fanout", { turns: 5, maxRows: 400 });

        expect(page.rows.length).toBeLessThanOrEqual(400);
        expect(page.rows[0]?.role).toBe("assistant");
        expect(page.prompt).toMatchObject({ from: 0, row: { role: "user", text: "go" } });
        expect(page.more).toBe(true);
        expect(page.from).toBeGreaterThan(0);
    });

    // Stale means a rewind or fork changed the record under the cursor; it degrades to the most recent window rather
    // than failing.
    it("clamps a stale or nonsensical cursor instead of refusing to answer", async () => {
        const root = await dir();
        await write(root, "c-stale", 10);
        const record = fileTranscriptRecord(root);
        const whole = 10 * ROWS_PER_TURN;

        const past = await record.window("c-stale", { before: whole + 5_000, turns: 3 });
        expect(past.rows.length).toBe(3 * ROWS_PER_TURN);
        expect(past.from).toBe(whole - 3 * ROWS_PER_TURN);

        const negative = await record.window("c-stale", { before: -7, turns: 3 });
        expect(negative.rows).toEqual([]);
        expect(negative.from).toBe(0);
        expect(negative.more).toBe(false);

        const fractional = await record.window("c-stale", { before: 12.7, turns: 99 });
        expect(fractional.rows.length).toBe(12);
        expect(fractional.from).toBe(0);
    });
});

const agentOf = (id: string): { id: string; provider: "claude"; harness: "claude-code" } => ({ id, provider: "claude", harness: "claude-code" });

// A turn whose weight is all in one tool result: the shape turns and rows alone do not bound, since it is few rows of
// enormous size rather than many rows.
const dumpTurn = (turn: number, bytes: number): TranscriptRow[] => [
    { role: "user", text: `ask ${turn}` },
    { role: "assistant", text: `answer ${turn}`, tools: [{ ...call(turn, 0), content: [{ type: "text", text: filler(bytes, `dump ${turn}`) }] }] },
];

// A turn whose weight is in the answer itself, which no cap touches: what the byte budget is left to bound.
const proseTurn = (turn: number, bytes: number): TranscriptRow[] => [
    { role: "user", text: `ask ${turn}` },
    { role: "assistant", text: filler(bytes, `answer ${turn}`) },
];

const delegationTurn = (calls: number): TranscriptRow[] => [
    { role: "user", text: "delegate it" },
    {
        role: "assistant",
        text: "done",
        tools: [
            {
                id: "call_agent",
                name: "Agent",
                category: "other",
                status: "completed",
                children: Array.from({ length: calls }, (_, index) => call(0, index)),
            },
        ],
    },
];

const filled = async (conversationId: string, turns: readonly TranscriptRow[][]): Promise<{ root: string; deps: AgentTranscriptDeps }> => {
    const root = await dir();
    const record = fileTranscriptRecord(root);
    for (const rows of turns) {
        await record.append(conversationId, rows);
    }
    return { root, deps: { record, turnCheckpoints: anchorsOf([]) } };
};

const servedBytes = (page: { readonly rows: readonly TranscriptRow[] }): number => Buffer.byteLength(JSON.stringify(page.rows));

// Length of the last row's first tool result, or -1 where there is none; a flat number keeps the assertion readable.
const lastToolOutput = (rows: readonly TranscriptRow[]): number => {
    const entry = rows.at(-1)?.tools?.[0]?.content?.[0];
    return entry?.type === "text" ? entry.text.length : -1;
};

describe("what a page carries of a heavy turn", () => {
    // Turns and rows measure the wrong thing: a conversation of four turns can be tens of megabytes.
    it("stops on the byte budget when the turn count would not", async () => {
        const { deps } = await filled(
            "c-prose",
            Array.from({ length: 12 }, (_, turn) => proseTurn(turn, 400_000)),
        );

        const page = await agentTranscriptPage(deps, agentOf("c-prose"));

        expect(servedBytes(page)).toBeLessThanOrEqual(MAX_WINDOW_BYTES);
        expect(page.rows.filter((row) => row.role === "user").length).toBeLessThan(12);
        expect(page.more).toBe(true);
    });

    // Withholding it would leave the chat with nothing at all, which is worse than one slow open. The budget splits the
    // turn the same way the row ceiling already does, and `more` puts the question above it one press away.
    it("serves a single row larger than the whole budget rather than nothing", async () => {
        const { deps } = await filled("c-onebig", [proseTurn(0, MAX_WINDOW_BYTES * 2)]);

        const page = await agentTranscriptPage(deps, agentOf("c-onebig"));

        expect(page.rows.length).toBe(1);
        expect(servedBytes(page)).toBeGreaterThan(MAX_WINDOW_BYTES);
        expect(page.from).toBe(1);
        expect(page.more).toBe(true);
    });

    // The budget is spent on what goes out, a tool's output capped at the 4000 characters the pane draws
    // (toolPresentation.ts TEXT_CAP). Measured against the stored line instead, a conversation of tool dumps would open on
    // two turns despite shipping a few kilobytes. The record keeps it whole, for a handoff, a share or a recall.
    it("caps a tool's output and spends the budget on the served page, the record left whole", async () => {
        const { root, deps } = await filled(
            "c-dumps",
            Array.from({ length: 20 }, (_, turn) => dumpTurn(turn, 200_000)),
        );

        const page = await agentTranscriptPage(deps, agentOf("c-dumps"));

        expect(page.rows.filter((row) => row.role === "user").length).toBe(20);
        expect(servedBytes(page)).toBeLessThan(MAX_WINDOW_BYTES);
        expect(lastToolOutput(page.rows)).toBe(PAGE_TEXT_CAP);
        expect(lastToolOutput(await fileTranscriptRecord(root).read("c-dumps"))).toBe(200_000);
    });
});

describe("a delegation's own calls", () => {
    it("are counted on the page, not carried, and come back whole on the press that opens the card", async () => {
        const { deps } = await filled("c-deleg", [delegationTurn(40)]);

        const card = (await agentTranscriptPage(deps, agentOf("c-deleg"))).rows.at(-1)?.tools?.[0];
        expect(card?.children).toBeUndefined();
        expect(card?.nested).toBe(40);

        const children = await agentToolChildren(deps, agentOf("c-deleg"), "call_agent");
        expect(children).toHaveLength(40);
        expect(children[0]?.id).toBe("call_0_0");
    });

    // A child that delegated in turn: the lookup has to descend, since only the top card is addressed by the page.
    it("reach a call nested under another delegation", async () => {
        const inner: TranscriptTool = { id: "call_inner", name: "Agent", category: "other", status: "completed", children: [call(9, 9)] };
        const { deps } = await filled("c-deep", [
            [
                { role: "user", text: "delegate deeply" },
                {
                    role: "assistant",
                    text: "done",
                    tools: [{ id: "call_outer", name: "Agent", category: "other", status: "completed", children: [inner] }],
                },
            ],
        ]);

        expect(await agentToolChildren(deps, agentOf("c-deep"), "call_inner")).toEqual([call(9, 9)]);
        expect(await agentToolChildren(deps, agentOf("c-deep"), "call_missing")).toEqual([]);
    });
});
