import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TranscriptRow, TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import type { SubagentSdkRecord } from "@intentic/sandbox-contract/schemas/terminal";
import { unstubbed } from "@intentic/testing";
import { type LiveRun, RUNS } from "../../../conversations/actor/conversation-holdings.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { readSubagentTranscript } from "../subagent-transcript.js";
import { noteSubagentTask, openSpawnedChild, resetSubagents } from "../subagents.js";

// One in-process subagent read as a transcript of its own: the runtime's own record of it where it keeps one, else the
// calls its delegation's card holds in the parent's live run or settled record.

const actors = memoryFleet().conversations;
beforeEach(() => resetSubagents(actors));

const grep: TranscriptTool = { id: "grep-1", name: "Grep", category: "search", status: "completed", target: "createCheckoutSession" };
const OWN: TranscriptRow[] = [
    { role: "user", text: "Find every caller of createCheckoutSession" },
    { role: "assistant", text: "Two callers.", tools: [grep] },
];
const FOUND = { sessionId: "ses-now", agentId: "a3" };
// The delegation's card as the parent keeps it: the call that started the subagent, its calls under it.
const card = (over: Partial<TranscriptTool> = {}): TranscriptTool => ({ id: "call-1", name: "Agent", category: "other", status: "completed", target: "Find every caller", children: [grep], ...over });

interface Stores {
    // The runtime's own rows, the parent's settled card, what a search of the session finds, and each waiting child's ask.
    readonly own?: TranscriptRow[];
    readonly card?: TranscriptTool;
    readonly found?: SubagentSdkRecord;
    readonly asks?: Record<string, string>;
}
// The rows read, and which of the runtime's records were asked for and whether the session was searched.
const read = async (stores: Stores, id = "call-1", conversationId = "conv-1") => {
    const asked: SubagentSdkRecord[] = [];
    let searched = false;
    const rows = await readSubagentTranscript(
        {
            conversations: actors,
            sdkMessages: async (sessionId, agentId) => {
                asked.push({ sessionId, agentId });
                return stores.own ?? [];
            },
            toolCard: async () => stores.card,
            findSdkRecord: async () => {
                searched = true;
                return stores.found;
            },
            childAsk: (child) => stores.asks?.[child],
        },
        conversationId,
        id,
    );
    return { rows, asked, searched };
};
const started = (subagentsDir?: string): void => {
    noteSubagentTask(
        { conversationId: "conv-1", conversations: actors, subagentsDir },
        { subtype: "task_started", task_id: "task-1", tool_use_id: "call-1", description: "Find every caller", subagent_type: "Explore" },
    );
};
const FROM_CARD: TranscriptRow[] = [
    { role: "user", text: "Find every caller" },
    { role: "assistant", text: "", tools: [grep] },
];

test("a Claude subagent is read from the runtime's own record, paired on the spot, else from its card", async () => {
    // A Claude session's subagents directory, `<session>/subagents`, with this child's meta file in it.
    const dir = join(await mkdtemp(join(tmpdir(), "subagent-transcript-")), "ses-parent", "subagents");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "agent-a1b2.meta.json"), JSON.stringify({ toolUseId: "call-1", agentType: "Explore" }));
    started(dir);
    expect(await read({ own: OWN })).toEqual({ rows: OWN, asked: [{ sessionId: "ses-parent", agentId: "a1b2" }], searched: false });
    expect((await read({ card: card() })).rows).toEqual(FROM_CARD);
});

test("another runtime's subagent is read off the parent's live run before its record", async () => {
    started();
    actors.holdings(RUNS).hold("conv-1", "conv-1", unstubbed<LiveRun>("run", { rows: [{ role: "assistant", text: "", tools: [card({ status: "in_progress" })] }], expired: () => false }));
    try {
        expect(await read({ card: card({ children: [] }) })).toEqual({ rows: FROM_CARD, asked: [], searched: false });
    } finally {
        actors.holdings(RUNS).clear();
    }
    expect((await read({})).rows).toEqual([]);
});

// After a restart, or once newer endings pushed it out of the roster, nothing in memory knows where its record is.
test.each<[string, TranscriptTool | undefined, readonly SubagentSdkRecord[], boolean]>([
    ["where its card says", card({ subagent: { kind: "subagent", status: "completed", sdk: { sessionId: "ses-old", agentId: "a9" } } }), [{ sessionId: "ses-old", agentId: "a9" }], false],
    ["by a search, for a card settled before cards carried it", card({ subagent: { kind: "subagent", status: "completed" } }), [FOUND], true],
    ["by a search, for a card of a turn the daemon died under", card(), [FOUND], true],
    ["nowhere, for a call no card of this conversation has", undefined, [], false],
    ["nowhere, for a spawned subagent's card", card({ subagent: { id: "child-1", kind: "spawned", status: "completed" } }), [], false],
])("the runtime's record of one the roster let go is looked for %s", async (_where, held, asked, searched) => {
    expect(await read({ own: OWN, found: FOUND, ...(held === undefined ? {} : { card: held }) })).toMatchObject({ asked, searched, ...(asked.length > 0 ? { rows: OWN } : {}) });
});

test("a card ends on the report the parent read", async () => {
    expect((await read({ card: card({ content: [{ type: "text", text: "Two callers." }] }) })).rows.at(-1)).toMatchObject({ text: "Two callers.", tools: [grep] });
});

test("keeps another conversation off it, and answers a spawned child with its ask only while that waits for its first turn", async () => {
    started();
    openSpawnedChild({ conversationId: "conv-1", conversations: actors, subagentsDir: undefined }, { id: "child-1", description: "Write the webhook handler", provider: "codex" });
    const asks = { "child-1": "Write the webhook handler for Stripe's event." };
    for (const id of ["call-1", "child-1"]) {
        await expect(read({ asks }, id, "conv-2")).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    expect((await read({ asks }, "child-1")).rows).toEqual([{ role: "user", text: asks["child-1"] }]);
    await expect(read({}, "child-1")).rejects.toMatchObject({ code: "BAD_REQUEST" });
});
