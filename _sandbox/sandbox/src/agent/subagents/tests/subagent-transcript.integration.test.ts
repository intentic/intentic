import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TranscriptRow, TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import type { SubagentSdkRecord } from "@intentic/sandbox-contract/schemas/terminal";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { startTurnRun } from "../../run/turn/turn-runs.js";
import { createDomainEvents } from "../../../seams/domain-events.js";
import type { TurnStarter } from "../../../seams/turn-starter.js";
import { readSubagentTranscript, type SubagentTranscriptDeps } from "../subagent-transcript.js";
import { noteSubagentTask, openSpawnedChild, resetSubagents, type SubagentTaskMessage, type SubagentTurn } from "../subagents.js";

// One in-process subagent read as a transcript of its own: the runtime's own record of it where it keeps one, else the
// calls its delegation's card holds in the parent's live run or settled record.

const actors = memoryFleet().conversations;

const started = (toolUseId: string): SubagentTaskMessage =>
    ({
        subtype: "task_started",
        task_id: `task-${toolUseId}`,
        tool_use_id: toolUseId,
        description: "Find every caller",
        subagent_type: "Explore",
    }) as SubagentTaskMessage;

const turn = (subagentsDir?: string, conversationId = "conv-1"): SubagentTurn => ({ conversationId, conversations: actors, subagentsDir });

const grep: TranscriptTool = { id: "grep-1", name: "Grep", category: "search", status: "completed", target: "createCheckoutSession" };

// The delegation's card as the parent's record keeps it: the call that started the subagent, its calls under it.
const delegation = (over: Partial<TranscriptTool> = {}): TranscriptTool => ({
    id: "call-1",
    name: "Agent",
    category: "other",
    status: "in_progress",
    target: "Explore: Find every caller",
    children: [grep],
    ...over,
});

// Deps whose stores answer as told, recording what they were asked; `found` is what a search of the session finds, and
// `children` what each spawned child its parent holds was asked.
const deps = (own: TranscriptRow[] = [], recorded?: TranscriptTool, found?: SubagentSdkRecord, children: Record<string, string> = {}) => {
    const asked: { sdk: [string, string][]; record: [string, string][]; search: string[] } = { sdk: [], record: [], search: [] };
    const value: SubagentTranscriptDeps = {
        conversations: actors,
        sdkMessages: async (sessionId, agentId) => {
            asked.sdk.push([sessionId, agentId]);
            return own;
        },
        toolCard: async (agent, toolId) => {
            asked.record.push([agent.id, toolId]);
            return recorded;
        },
        findSdkRecord: async (toolUseId) => {
            asked.search.push(toolUseId);
            return found;
        },
        childAsk: (id) => children[id],
    };
    return { value, asked };
};

// A Claude session's subagents directory, `<session>/subagents`, with one child's meta file in it.
const claudeDir = async (toolUseId: string, agentId: string): Promise<string> => {
    const dir = join(await mkdtemp(join(tmpdir(), "subagent-transcript-")), "ses-parent", "subagents");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `agent-${agentId}.meta.json`), JSON.stringify({ toolUseId, agentType: "Explore" }));
    return dir;
};

beforeEach(() => resetSubagents(actors));

describe("readSubagentTranscript", () => {
    it("reads a Claude subagent from the runtime's own record, pairing it on the spot", async () => {
        noteSubagentTask(turn(await claudeDir("call-1", "a1b2")), started("call-1"));
        const own: TranscriptRow[] = [
            { role: "user", text: "Find every caller of createCheckoutSession" },
            { role: "assistant", text: "Two callers.", tools: [grep] },
        ];
        const { value, asked } = deps(own);
        expect(await readSubagentTranscript(value, "conv-1", "call-1")).toEqual(own);
        // The session is the directory the subagents directory sits in.
        expect(asked.sdk).toEqual([["ses-parent", "a1b2"]]);
        expect(asked.record).toEqual([]);
    });

    it("falls back to the card's calls in the parent's record, under the ask, when the runtime kept nothing", async () => {
        noteSubagentTask(turn(await claudeDir("call-1", "a1b2")), started("call-1"));
        const { value, asked } = deps([], delegation());
        expect(await readSubagentTranscript(value, "conv-1", "call-1")).toEqual([
            { role: "user", text: "Find every caller" },
            { role: "assistant", text: "", tools: [grep] },
        ]);
        expect(asked.record).toEqual([["conv-1", "call-1"]]);
    });

    // Its own conversation: a run outlives its test (held for a while after it ends), and would answer for the others.
    it("reads another runtime's subagent off the parent's live run before its record", async () => {
        noteSubagentTask(turn(undefined, "conv-live"), started("call-1"));
        let release = (): void => {};
        const held = new Promise<void>((resolve) => {
            release = resolve;
        });
        const pump: TurnStarter["stream"] = async function* stream() {
            yield { kind: "tool_call", id: "call-1", name: "Agent", category: "other", status: "in_progress" };
            yield { kind: "tool_call", id: "grep-1", name: "Grep", category: "search", status: "completed", parentToolUseId: "call-1" };
            await held;
        };
        startTurnRun({ conversations: actors, events: createDomainEvents(() => {}) }, pump, { conversationId: "conv-live", prompt: "fan out" });
        try {
            // The pump's frames land on the run on their own clock.
            await new Promise((resolve) => setTimeout(resolve, 20));
            const { value, asked } = deps();
            const rows = await readSubagentTranscript(value, "conv-live", "call-1");
            expect(rows[0]).toEqual({ role: "user", text: "Find every caller" });
            expect(rows[1]?.tools?.map((tool) => tool.id)).toEqual(["grep-1"]);
            expect(asked.sdk).toEqual([]);
            expect(asked.record).toEqual([]);
        } finally {
            release();
        }
    });

    it("ends on the report the parent read, and asks what the card says once the roster has let the subagent go", async () => {
        const settled = delegation({
            id: "call-gone",
            status: "completed",
            content: [{ type: "text", text: "Two callers: checkout.ts and cart.ts." }],
        });
        const { value } = deps([], settled);
        expect(await readSubagentTranscript(value, "conv-1", "call-gone")).toEqual([
            { role: "user", text: "Explore: Find every caller" },
            { role: "assistant", text: "Two callers: checkout.ts and cart.ts.", tools: [grep] },
        ]);
    });

    // After a restart, or once newer endings pushed it out of the roster, nothing in memory knows where its record is.
    describe("once the roster no longer holds it", () => {
        const own: TranscriptRow[] = [
            { role: "user", text: "Find every caller of createCheckoutSession" },
            { role: "assistant", text: "Two callers.", tools: [grep] },
        ];
        const settled = (subagent?: TranscriptTool["subagent"]): TranscriptTool => {
            const card = delegation({ id: "call-gone", status: "completed" });
            if (subagent !== undefined) {
                card.subagent = subagent;
            }
            return card;
        };

        it("reads the runtime's record where the card the turn settled into says it is", async () => {
            const card = settled({ kind: "subagent", status: "completed", sdk: { sessionId: "ses-old", agentId: "a9" } });
            const { value, asked } = deps(own, card);
            expect(await readSubagentTranscript(value, "conv-1", "call-gone")).toEqual(own);
            expect(asked.sdk).toEqual([["ses-old", "a9"]]);
            expect(asked.search).toEqual([]);
        });

        it("searches the conversation's session for a card that never said, settled before cards carried it", async () => {
            const { value, asked } = deps(own, settled({ kind: "subagent", status: "completed" }), { sessionId: "ses-now", agentId: "a3" });
            expect(await readSubagentTranscript(value, "conv-1", "call-gone")).toEqual(own);
            expect(asked.search).toEqual(["call-gone"]);
            expect(asked.sdk).toEqual([["ses-now", "a3"]]);
        });

        it("searches for a card with no subagent at all, as a turn the daemon died under restores it", async () => {
            const { value, asked } = deps(own, settled(), { sessionId: "ses-now", agentId: "a3" });
            expect(await readSubagentTranscript(value, "conv-1", "call-gone")).toEqual(own);
            expect(asked.search).toEqual(["call-gone"]);
        });

        it("searches nowhere for a call no card of this conversation has, nor for a spawned subagent's card", async () => {
            const missing = deps(own, undefined, { sessionId: "ses-now", agentId: "a3" });
            expect(await readSubagentTranscript(missing.value, "conv-1", "call-gone")).toEqual([]);
            expect(missing.asked.search).toEqual([]);
            const spawned = deps(own, settled({ id: "child-1", kind: "spawned", status: "completed" }), { sessionId: "ses-now", agentId: "a3" });
            await readSubagentTranscript(spawned.value, "conv-1", "call-gone");
            expect([spawned.asked.search, spawned.asked.sdk]).toEqual([[], []]);
        });
    });

    it("is empty when nothing was recorded yet", async () => {
        noteSubagentTask(turn(), started("call-1"));
        expect(await readSubagentTranscript(deps().value, "conv-1", "call-1")).toEqual([]);
    });

    it("refuses a subagent another conversation started", async () => {
        noteSubagentTask(turn(), started("call-1"));
        await expect(readSubagentTranscript(deps().value, "conv-2", "call-1")).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("sends a spawned subagent to its own conversation's transcript", async () => {
        openSpawnedChild(turn(), { id: "child-1", description: "Write the webhook handler", provider: "codex" });
        await expect(readSubagentTranscript(deps().value, "conv-1", "child-1")).rejects.toMatchObject({ code: "BAD_REQUEST" });
    });

    // Its dashed row on the board opens here while it waits for a seat, its lane or the owner: nothing else holds its ask.
    it("answers a spawned child still waiting for its first turn with what its parent asked", async () => {
        openSpawnedChild(turn(), { id: "child-1", description: "Write the webhook handler", provider: "codex", effort: "high" });
        const ask = "Write the webhook handler for Stripe's checkout.session.completed event.";
        const { value, asked } = deps([], undefined, undefined, { "child-1": ask });
        expect(await readSubagentTranscript(value, "conv-1", "child-1")).toEqual([{ role: "user", text: ask }]);
        expect([asked.sdk, asked.record, asked.search]).toEqual([[], [], []]);
    });

    it("keeps another conversation off a waiting child's ask", async () => {
        openSpawnedChild(turn(), { id: "child-1", description: "Write the webhook handler", provider: "codex" });
        await expect(readSubagentTranscript(deps([], undefined, undefined, { "child-1": "secret" }).value, "conv-2", "child-1")).rejects.toMatchObject({
            code: "NOT_FOUND",
        });
    });
});
