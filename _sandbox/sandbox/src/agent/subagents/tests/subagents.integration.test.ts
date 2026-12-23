import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { waitForSubagents } from "../waiting/subagent-waits.js";
import { noteChildWork } from "../child-verification.js";
import { endTurnSubagents, findSubagentRecord, recordInto } from "../subagent-transcript.js";
import { closeSubagents, pair, listSubagentSessions, noteSpawnedChild, noteSubagentSpawn, noteSubagentTask, openSpawnedChild, pairLiveSubagents, resetSubagents, settleSpawnedChild, subagentHooks, subagentInParentTree, subagentEndingReported, KEEP_SETTLED, waitForSubagent, type SubagentTaskMessage, type SubagentTurn } from "../subagents.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { startTurnRun } from "../../run/turn/turn-runs.js";
import { createDomainEvents } from "../../../seams/domain-events.js";
import type { TurnStarter } from "../../../seams/turn-starter.js";
import { turnRunOf } from "../../../conversations/actor/conversation-holdings.js";
import { subagentCountsOf } from "../../../conversations/actor/subagent-roster.js";

// One fleet's actors, which hold every record the registry under test files.
const actors = memoryFleet().conversations;

const turn = (): SubagentTurn => ({
    conversationId: "conv-1",
    conversations: actors,
    subagentsDir: undefined,
});

// A `task_started` as the SDK delivers it. An override explicitly set to `undefined` means the SDK sent the task
// without that field, distinct from the override being absent.
const started = (over: { [K in keyof SubagentTaskMessage]?: SubagentTaskMessage[K] | undefined } = {}): SubagentTaskMessage =>
    ({
        subtype: "task_started",
        task_id: "task-a",
        tool_use_id: "call-1",
        description: "Locate claimIndexer",
        subagent_type: "Explore",
        ...over,
    }) as SubagentTaskMessage;

// agent_transcript_path names the .jsonl; the registry actually reads its .meta.json sibling. `handle` and `push` are the
// turn's own, for a test that follows what the hook says into its stream.
const stopped = async (
    dir: string,
    agentId: string,
    lastAssistantMessage?: string,
    handle: SubagentTurn = turn(),
    push?: (frame: AgentEvent) => void,
): Promise<void> => {
    await subagentHooks(handle, push === undefined ? undefined : recordInto(push)).SubagentStop?.[0]?.hooks[0]?.(
        {
            hook_event_name: "SubagentStop",
            agent_transcript_path: join(dir, `agent-${agentId}.jsonl`),
            agent_id: agentId,
            ...(lastAssistantMessage !== undefined ? { last_assistant_message: lastAssistantMessage } : {}),
        } as unknown as HookInput,
        "t1",
        { signal: new AbortController().signal },
    );
};

const update = (frame: AgentEvent | undefined): Extract<AgentEvent, { kind: "subagent_update" }> => {
    if (frame?.kind !== "subagent_update") {
        throw new Error(`expected a subagent_update, got ${frame?.kind ?? "nothing"}`);
    }
    return frame;
};

beforeEach(() => resetSubagents(actors));
afterEach(() => jest.useRealTimers());

describe("the SDK's own subagents", () => {
    it("opens a record from task_started and reports it as born", () => {
        const frame = noteSubagentTask(turn(), started());
        expect(frame).toEqual({
            kind: "subagent",
            id: "call-1",
            subagentKind: "subagent",
            agentType: "Explore",
            description: "Locate claimIndexer",
        });
        expect(listSubagentSessions(actors)).toMatchObject([
            { id: "call-1", kind: "subagent", conversationId: "conv-1", agentType: "Explore", status: "running" },
        ]);
    });

    // Neither field rides a task_updated patch; both must come off the spawning call instead.
    it("takes 'backgrounded' and the model from the spawning tool call, onto the frame that announces the child", () => {
        noteSubagentSpawn(actors, "call-1", { background: true, model: "sonnet" });
        expect(noteSubagentTask(turn(), started())).toMatchObject({ kind: "subagent", id: "call-1", background: true, model: "sonnet" });
        expect(listSubagentSessions(actors)).toMatchObject([{ id: "call-1", background: true, model: "sonnet" }]);
    });

    // `background: false` and `model: "inherit"` both leave the field unset, not false or "inherit".
    it("leaves an unmarked child without the flag, and a child that named no model without one", () => {
        noteSubagentSpawn(actors, "call-1", { background: false, model: "inherit" });
        expect(noteSubagentTask(turn(), started())).not.toHaveProperty("background");
        expect(listSubagentSessions(actors)[0]).not.toHaveProperty("background");
        expect(listSubagentSessions(actors)[0]).not.toHaveProperty("model");
    });

    // A meta file's model surfaces only when the spawning call named none.
    it("takes the model from the meta file for a child whose call named none", async () => {
        const dir = await mkdtemp(join(tmpdir(), "subagents-model-"));
        await writeFile(join(dir, "agent-xyz.meta.json"), JSON.stringify({ toolUseId: "call-1", model: "claude-haiku-4-5-20251001" }));
        await writeFile(join(dir, "agent-abc.meta.json"), JSON.stringify({ toolUseId: "call-2", model: "inherit" }));
        noteSubagentTask(turn(), started());
        noteSubagentTask(turn(), started({ tool_use_id: "call-2", task_id: "task-b" }));
        await stopped(dir, "xyz");
        await stopped(dir, "abc");
        const byId = new Map(listSubagentSessions(actors).map((session) => [session.id, session]));
        expect(byId.get("call-1")).toMatchObject({ model: "claude-haiku-4-5-20251001" });
        expect(byId.get("call-2")).not.toHaveProperty("model");
    });

    // pairLiveSubagents is the only source of a model for a child the daemon never saw spawned.
    it("pairs a child that is still working when the roster is read", async () => {
        const dir = await mkdtemp(join(tmpdir(), "subagents-live-"));
        noteSubagentTask({ conversationId: "conv-1", conversations: actors, subagentsDir: dir }, started());
        await writeFile(join(dir, "agent-live.meta.json"), JSON.stringify({ toolUseId: "call-1", model: "sonnet", spawnDepth: 2 }));
        await pairLiveSubagents(actors);
        expect(listSubagentSessions(actors)[0]).toMatchObject({ id: "call-1", status: "running", model: "sonnet", spawnDepth: 2 });
        // Deleted to prove the model came from the earlier cached read, not a fresh one.
        await rm(join(dir, "agent-live.meta.json"));
        await pairLiveSubagents(actors);
        expect(listSubagentSessions(actors)[0]).toMatchObject({ model: "sonnet" });
    });

    // The call names an alias or nothing; the child's own record says what was served, exactly, and at which tier.
    it("reads the exact model and the effort a child ran at off its own record, once it has replied", async () => {
        const dir = await mkdtemp(join(tmpdir(), "subagents-served-"));
        noteSubagentSpawn(actors, "call-1", { background: true, model: "opus" });
        noteSubagentTask({ conversationId: "conv-1", conversations: actors, subagentsDir: dir }, started());
        await writeFile(join(dir, "agent-live.meta.json"), JSON.stringify({ toolUseId: "call-1" }));
        const ask = JSON.stringify({ type: "user", message: { role: "user", content: "Map the reads" } });
        await writeFile(join(dir, "agent-live.jsonl"), `${ask}\n`);
        await pairLiveSubagents(actors);
        // No reply yet: the call's alias stands, and the record is asked again on the next read.
        expect(listSubagentSessions(actors)[0]).toMatchObject({ model: "opus" });
        expect(listSubagentSessions(actors)[0]).not.toHaveProperty("effort");
        const synthetic = JSON.stringify({ type: "assistant", message: { model: "<synthetic>" } });
        const reply = JSON.stringify({ type: "assistant", effort: "max", message: { model: "claude-opus-5-5", content: [] } });
        await writeFile(join(dir, "agent-live.jsonl"), `${ask}\n${synthetic}\n${reply}\n`);
        await pairLiveSubagents(actors);
        expect(listSubagentSessions(actors)[0]).toMatchObject({ model: "claude-opus-5-5", effort: "max" });
    });

    it("reads it at SubagentStop for a child no list asked about", async () => {
        const dir = await mkdtemp(join(tmpdir(), "subagents-served-stop-"));
        noteSubagentTask(turn(), started());
        await writeFile(join(dir, "agent-xyz.meta.json"), JSON.stringify({ toolUseId: "call-1" }));
        await writeFile(join(dir, "agent-xyz.jsonl"), `${JSON.stringify({ type: "assistant", effort: "low", message: { model: "claude-haiku-5" } })}\n`);
        await stopped(dir, "xyz");
        expect(listSubagentSessions(actors)[0]).toMatchObject({ model: "claude-haiku-5", effort: "low" });
    });

    it("skips a task with no tool_use id, and an ambient one", () => {
        expect(noteSubagentTask(turn(), started({ tool_use_id: undefined }))).toBeUndefined();
        expect(noteSubagentTask(turn(), started({ skip_transcript: true }))).toBeUndefined();
        expect(listSubagentSessions(actors)).toEqual([]);
    });

    it("files agent tasks only, not the shell/monitor/workflow work the same stream carries", () => {
        expect(
            noteSubagentTask(turn(), started({ subagent_type: undefined, task_type: "local_bash", description: "Run full web suite" })),
        ).toBeUndefined();
        expect(noteSubagentTask(turn(), started({ tool_use_id: "call-2", subagent_type: undefined, task_type: "monitor_ws" }))).toBeUndefined();
        expect(noteSubagentTask(turn(), started({ tool_use_id: "call-3", subagent_type: undefined, task_type: "local_workflow" }))).toBeUndefined();
        expect(noteSubagentTask(turn(), started({ tool_use_id: "call-4", subagent_type: undefined }))).toBeUndefined();
        expect(listSubagentSessions(actors)).toEqual([]);
        expect(noteSubagentTask(turn(), started({ tool_use_id: "call-5", subagent_type: undefined, task_type: "local_agent" }))).toMatchObject({
            kind: "subagent",
            id: "call-5",
        });
        expect(listSubagentSessions(actors).map((session) => session.id)).toEqual(["call-5"]);
    });

    it("folds progress onto the record and reports only what moved", () => {
        noteSubagentTask(turn(), started());
        const first = update(
            noteSubagentTask(turn(), {
                subtype: "task_progress",
                tool_use_id: "call-1",
                description: "Locate claimIndexer",
                usage: { total_tokens: 4200, tool_uses: 7 },
                last_tool_name: "Grep",
            }),
        );
        expect(first).toEqual({ kind: "subagent_update", id: "call-1", tokens: 4200, toolUses: 7, lastTool: "Grep" });
        expect(
            noteSubagentTask(turn(), {
                subtype: "task_progress",
                tool_use_id: "call-1",
                description: "Locate claimIndexer",
                usage: { total_tokens: 4200, tool_uses: 7 },
                last_tool_name: "Grep",
            }),
        ).toBeUndefined();
    });

    it("resolves task_updated through the task id, and stamps the end", () => {
        noteSubagentTask(turn(), started());
        expect(update(noteSubagentTask(turn(), { subtype: "task_updated", task_id: "task-a", patch: { status: "completed" } }))).toEqual({
            kind: "subagent_update",
            id: "call-1",
            status: "completed",
        });
        const [record] = listSubagentSessions(actors);
        expect(record?.status).toBe("completed");
        expect(record?.endedAt).toBeGreaterThan(0);
    });

    it("maps a notification's terminal status and keeps its report", () => {
        noteSubagentTask(turn(), started());
        expect(
            update(noteSubagentTask(turn(), { subtype: "task_notification", tool_use_id: "call-1", status: "stopped", summary: "cut short" })),
        ).toMatchObject({ status: "killed", summary: "cut short" });
        noteSubagentTask(turn(), started({ tool_use_id: "call-2", task_id: "task-b" }));
        expect(noteSubagentTask(turn(), { subtype: "task_updated", task_id: "task-b", patch: { status: "reticulating" } })).toBeUndefined();
        expect(listSubagentSessions(actors).find((session) => session.id === "call-2")?.status).toBe("running");
    });

});

describe("the roster", () => {
    it("counts a conversation's own children, live and total", () => {
        noteSubagentTask(turn(), started());
        noteSubagentTask(turn(), started({ tool_use_id: "call-2", task_id: "task-b" }));
        noteSubagentTask(turn(), { subtype: "task_updated", task_id: "task-b", patch: { status: "completed" } });
        noteSubagentTask({ ...turn(), conversationId: "conv-2" }, started({ tool_use_id: "call-3", task_id: "task-c" }));
        expect(subagentCountsOf(actors, "conv-1")).toEqual({ running: 1, total: 2 });
        expect(subagentCountsOf(actors, "conv-3")).toEqual({ running: 0, total: 0 });
    });

    it("lists live children first, then the most recently active", () => {
        noteSubagentTask(turn(), started({ tool_use_id: "done-1", task_id: "task-a" }));
        noteSubagentTask(turn(), { subtype: "task_updated", task_id: "task-a", patch: { status: "completed" } });
        noteSubagentTask(turn(), started({ tool_use_id: "live-1", task_id: "task-b" }));
        expect(listSubagentSessions(actors).map((session) => session.id)).toEqual(["live-1", "done-1"]);
    });

    it("counts only tree-sharing children for the rebase gate", () => {
        openSpawnedChild(turn(), { id: "sub-own-tree", description: "port it" });
        expect(subagentInParentTree(actors, "conv-1")).toBe(false);
        noteSubagentTask(turn(), started());
        expect(subagentInParentTree(actors, "conv-1")).toBe(true);
        noteSubagentTask(turn(), { subtype: "task_updated", task_id: "task-a", patch: { status: "completed" } });
        expect(subagentInParentTree(actors, "conv-1")).toBe(false);
    });

    it("kills whatever is still live when the turn ends", () => {
        noteSubagentTask(turn(), started());
        noteSubagentTask(turn(), started({ tool_use_id: "call-9", task_id: "task-b" }));
        noteSubagentTask({ ...turn(), conversationId: "conv-2" }, started({ tool_use_id: "other", task_id: "task-z" }));
        expect(closeSubagents(actors, "conv-1").map((frame) => update(frame).id)).toEqual(["call-1", "call-9"]);
        expect(
            listSubagentSessions(actors)
                .filter((session) => session.status === "running")
                .map((session) => session.id),
        ).toEqual(["other"]);
        expect(closeSubagents(actors, "conv-1")).toEqual([]);
    });

    // Kept by count, not by age, asserted from both sides: an hour-old ending is still listed while it is among the
    // newest, and it is the first to go once the bound is full; a live child never counts against the bound.
    it("keeps settled children by count rather than age, dropping the oldest ending past the bound, and every live one", () => {
        jest.useFakeTimers();
        noteSubagentTask(turn(), started());
        noteSubagentTask(turn(), started({ tool_use_id: "live-1", task_id: "task-b" }));
        noteSubagentTask(turn(), { subtype: "task_updated", task_id: "task-a", patch: { status: "completed" } });
        jest.advanceTimersByTime(60 * 60_000);
        expect(listSubagentSessions(actors).map((session) => session.id)).toEqual(["live-1", "call-1"]);
        for (let at = 0; at < KEEP_SETTLED; at += 1) {
            jest.advanceTimersByTime(1_000);
            noteSubagentTask(turn(), started({ tool_use_id: `done-${at}`, task_id: `task-${at}` }));
            noteSubagentTask(turn(), { subtype: "task_updated", task_id: `task-${at}`, patch: { status: "completed" } });
        }
        const listed = listSubagentSessions(actors).map((session) => session.id);
        expect([listed.length, listed[0], listed.includes("call-1"), listed.at(-1)]).toEqual([KEEP_SETTLED + 1, "live-1", false, "done-0"]);
    });
});

// Where the Claude runtime keeps each in-process child's own record, written onto the child's card through the turn's
// stream, so its whole run reads back after a restart or once the roster has let it go.
describe("where a child's own record is", () => {
    // A session's children directory, `<store>/projects/<project>/<session>/subagents`, as the CLI lays it out.
    const sessionDir = async (session = "ses-1"): Promise<{ store: string; dir: string }> => {
        const store = await mkdtemp(join(tmpdir(), "subagents-record-"));
        const dir = join(store, "projects", "-work", session, "subagents");
        await mkdir(dir, { recursive: true });
        return { store, dir };
    };
    const metaFor = (dir: string, agentId: string, toolUseId: string): Promise<void> =>
        writeFile(join(dir, `agent-${agentId}.meta.json`), JSON.stringify({ toolUseId, agentType: "Explore" }));
    const said = (frames: readonly AgentEvent[]): unknown[] => frames.filter((frame) => frame.kind === "subagent_update" && frame.sdk !== undefined);

    it("is said through the turn's stream the moment SubagentStop pairs the child, and only once", async () => {
        const { dir } = await sessionDir();
        const handle: SubagentTurn = { conversationId: "conv-1", conversations: actors, subagentsDir: dir };
        noteSubagentTask(handle, started());
        await metaFor(dir, "xyz", "call-1");
        const pushed: AgentEvent[] = [];
        await stopped(dir, "xyz", undefined, handle, (frame) => pushed.push(frame));
        expect(pushed).toEqual([{ kind: "subagent_update", id: "call-1", sdk: { sessionId: "ses-1", agentId: "xyz" } }]);
        expect(said(await endTurnSubagents(handle))).toEqual([]);
    });

    // A backgrounded child often outlives SubagentStop, and no list may have paired it: the turn's end does.
    it("is said for every child the turn's end pairs, ahead of closing the ones still live", async () => {
        const { dir } = await sessionDir();
        const handle: SubagentTurn = { conversationId: "conv-1", conversations: actors, subagentsDir: dir };
        noteSubagentTask(handle, started());
        await metaFor(dir, "bg1", "call-1");
        expect(await endTurnSubagents(handle)).toEqual([
            { kind: "subagent_update", id: "call-1", sdk: { sessionId: "ses-1", agentId: "bg1" } },
            expect.objectContaining({ kind: "subagent_update", id: "call-1", status: "killed" }),
        ]);
    });

    it("is said only for the children this turn started, never an earlier turn's", async () => {
        const { dir } = await sessionDir();
        const earlier: SubagentTurn = { conversationId: "conv-1", conversations: actors, subagentsDir: dir };
        noteSubagentTask(earlier, started());
        noteSubagentTask(earlier, { subtype: "task_updated", task_id: "task-a", patch: { status: "completed" } });
        await metaFor(dir, "old", "call-1");
        expect(said(await endTurnSubagents({ conversationId: "conv-1", conversations: actors, subagentsDir: dir }))).toEqual([]);
    });

    it("is found in the session's own folder by the call that started it, for a card that never said", async () => {
        const { store, dir } = await sessionDir("ses-9");
        await metaFor(dir, "a1", "call-other");
        await metaFor(dir, "a2", "call-1");
        expect(await findSubagentRecord(store, "ses-9", "call-1")).toEqual({ sessionId: "ses-9", agentId: "a2" });
        expect(await findSubagentRecord(store, "ses-9", "call-missing")).toBeUndefined();
        expect(await findSubagentRecord(store, "ses-unknown", "call-1")).toBeUndefined();
        // Never joined into a path unless it is a session id.
        expect(await findSubagentRecord(store, "../ses-9", "call-1")).toBeUndefined();
    });
});

// Children the daemon runs directly (children/children.ts), driven through the same entry points the service calls:
// filed under their parent, carrying their provider, and outliving the parent's turn.
describe("spawned children", () => {
    const birth = { id: "sub-brave-otter-a1b2", description: "Port the parser", agentType: "Cursor", provider: "cursor", model: "composer-2.5" };

    it("lists a spawned child under its parent, backgrounded, wearing its provider", () => {
        openSpawnedChild(turn(), { ...birth, spawnDepth: 1 });
        const [session] = listSubagentSessions(actors);
        expect(session).toMatchObject({
            id: "sub-brave-otter-a1b2",
            kind: "spawned",
            conversationId: "conv-1",
            agentType: "Cursor",
            provider: "cursor",
            model: "composer-2.5",
            spawnDepth: 1,
            background: true,
            status: "running",
        });
        expect(subagentCountsOf(actors, "conv-1")).toEqual({ running: 1, total: 1 });
    });

    it("reports blocked with what it waits on, and running again once answered", () => {
        openSpawnedChild(turn(), birth);
        noteSpawnedChild(actors, birth.id, { status: "blocked", summary: "Which port should the server bind?" });
        expect(listSubagentSessions(actors)[0]).toMatchObject({ status: "blocked", summary: "Which port should the server bind?" });
        noteSpawnedChild(actors, birth.id, { status: "running" });
        expect(listSubagentSessions(actors)[0]?.status).toBe("running");
    });

    it("outlives the parent's turn: close kills the SDK child and leaves the spawned one working", () => {
        noteSubagentTask(turn(), started());
        openSpawnedChild(turn(), birth);
        expect(closeSubagents(actors, "conv-1").map((frame) => update(frame).id)).toEqual(["call-1"]);
        expect(listSubagentSessions(actors).find((session) => session.id === birth.id)?.status).toBe("running");
    });

    // 2026-11-24: a start the owner never allowed read "It is failed: Waiting for the owner to allow its start".
    it("drops the line a start that never ran waited under, for what ended it", () => {
        openSpawnedChild(turn(), birth, true);
        noteSpawnedChild(actors, birth.id, { status: "pending", summary: "Waiting for the owner to allow its start, on the card in your chat.", waits: { on: "owner" } });
        settleSpawnedChild(actors, birth.id, { status: "failed", report: "", error: "The parent's turn ended before the owner answered." });
        expect(listSubagentSessions(actors)[0]).toMatchObject({ status: "failed", summary: "The parent's turn ended before the owner answered.", error: "The parent's turn ended before the owner answered." });
    });

    it("settles with the head of the child's closing text, and wakes a parked wait", async () => {
        openSpawnedChild(turn(), birth);
        const parked = waitForSubagent(actors, "conv-1", { target: birth.id, until: ["finished"], timeoutMs: 5_000 });
        settleSpawnedChild(actors, birth.id, { status: "completed", report: "The parser now handles nested arrays. Two files changed." });
        await expect(parked).resolves.toMatchObject({
            outcome: "finished",
            matched: { id: birth.id, status: "completed", summary: "The parser now handles nested arrays. Two files changed." },
        });
    });

    it("keeps a failure's error beside whatever it managed to say", () => {
        openSpawnedChild(turn(), birth);
        settleSpawnedChild(actors, birth.id, { status: "failed", report: "Got as far as the lexer.", error: "provider refused the model" });
        expect(listSubagentSessions(actors)[0]).toMatchObject({
            status: "failed",
            summary: "Got as far as the lexer.",
            error: "provider refused the model",
        });
    });

    it("reopens a settled child for a follow-up turn, and never replaces a live one", () => {
        openSpawnedChild(turn(), birth);
        settleSpawnedChild(actors, birth.id, { status: "completed", report: "first pass done" });
        openSpawnedChild(turn(), { ...birth, description: "also handle nested arrays" });
        expect(listSubagentSessions(actors)[0]).toMatchObject({ id: birth.id, status: "running", description: "also handle nested arrays" });
        openSpawnedChild(turn(), { ...birth, description: "a third ask" });
        expect(listSubagentSessions(actors)[0]).toMatchObject({ description: "also handle nested arrays" });
    });

    // An in-process subagent's frames reach the parent's transcript and its actor through the turn's own pump; a
    // spawned one's are told to both by hand, so it lands on its spawn call's card and counts on the parent's card.
    describe("reaching its parent the way an in-process one does", () => {
        // A parent turn held open through the real pump, so `turnRunOf` finds a live run to fold into.
        const liveParent = () => {
            let release = (): void => {};
            const held = new Promise<void>((resolve) => {
                release = resolve;
            });
            // eslint-disable-next-line require-yield
            const forever: TurnStarter["stream"] = async function* pump() {
                await held;
            };
            startTurnRun({ conversations: actors, events: createDomainEvents(() => {}) }, forever, { conversationId: "conv-1", prompt: "fan out" });
            return { release };
        };
        // What the parent's actor heard of this child, frame by frame.
        type Sent = ReturnType<typeof jest.spyOn<typeof actors, "send">>;
        const toldOf = (spy: Sent): AgentEvent[] =>
            spy.mock.calls.flatMap(([id, event]) => (id === "conv-1" && event.kind === "frame" ? [event.frame] : []));

        let sent: Sent;
        beforeEach(() => {
            sent = jest.spyOn(actors, "send");
        });
        afterEach(() => sent.mockRestore());

        it("lands on the card of the call that spawned it, in the parent's live transcript", () => {
            const live = liveParent();
            try {
                const run = turnRunOf(actors, "conv-1");
                run?.push({ kind: "tool_call", id: "call-9", name: "mcp__subagents__spawn", category: "other", status: "in_progress" });
                openSpawnedChild(turn(), birth);
                run?.push({ kind: "tool_call_update", id: "call-9", status: "completed", content: [{ type: "text", text: `{"ok":true,"child":"${birth.id}"}` }] });
                noteSpawnedChild(actors, birth.id, { status: "blocked", summary: "Which port?" });
                expect(run?.rows.flatMap((row) => row.tools ?? []).find((tool) => tool.id === "call-9")?.subagent).toEqual({
                    id: birth.id,
                    kind: "spawned",
                    agentType: "Cursor",
                    description: "Port the parser",
                    model: "composer-2.5",
                    provider: "cursor",
                    background: true,
                    status: "blocked",
                    summary: "Which port?",
                });
            } finally {
                live.release();
            }
        });

        it("tells the parent's card of its birth while the parent's turn runs, and of every change of standing", () => {
            const live = liveParent();
            try {
                openSpawnedChild(turn(), birth);
                noteSpawnedChild(actors, birth.id, { toolUses: 2, lastTool: "Edit" });
                noteSpawnedChild(actors, birth.id, { status: "blocked", summary: "Which port?" });
            } finally {
                live.release();
            }
            settleSpawnedChild(actors, birth.id, { status: "completed", report: "Ported." });
            expect(toldOf(sent)).toEqual([
                expect.objectContaining({ kind: "subagent", id: birth.id, subagentKind: "spawned" }),
                expect.objectContaining({ kind: "subagent_update", id: birth.id, status: "blocked" }),
                expect.objectContaining({ kind: "subagent_update", id: birth.id, status: "completed" }),
            ]);
        });

        it("counts a follow-up turn as the same subagent, not another birth", () => {
            const live = liveParent();
            try {
                openSpawnedChild(turn(), birth);
                settleSpawnedChild(actors, birth.id, { status: "completed", report: "first pass done" });
                openSpawnedChild(turn(), { ...birth, description: "also handle nested arrays" });
            } finally {
                live.release();
            }
            expect(toldOf(sent).map((frame) => `${frame.kind}:${frame.kind === "subagent_update" ? (frame.status ?? "") : ""}`)).toEqual([
                "subagent:",
                "subagent_update:completed",
                "subagent_update:running",
            ]);
        });

        // The roster forgets a settled subagent after a while; its next turn is still the same subagent.
        it("counts a follow-up as the same subagent even once the roster has let its record go", () => {
            const live = liveParent();
            try {
                openSpawnedChild(turn(), { ...birth, again: true });
            } finally {
                live.release();
            }
            expect(toldOf(sent)).toEqual([{ kind: "subagent_update", id: birth.id, status: "running" }]);
        });

        // A CI repair is opened for a parent at rest: no turn to count it into, but its card says one is running.
        it("counts nothing for a birth with no parent turn to count it into, and still redraws the card", () => {
            openSpawnedChild(turn(), birth);
            expect(toldOf(sent)).toEqual([{ kind: "subagent_update", id: birth.id, status: "running" }]);
        });
    });

    it("drops a late move from a child already settled", () => {
        openSpawnedChild(turn(), birth);
        settleSpawnedChild(actors, birth.id, { status: "completed", report: "done" });
        noteSpawnedChild(actors, birth.id, { status: "blocked", summary: "too late" });
        expect(listSubagentSessions(actors)[0]).toMatchObject({ status: "completed", summary: "done" });
    });
});

// Pins herdr's wait discipline: subscribe before the first look so nothing lands in the gap, evaluate synchronously
// inside every transition so a flicker still counts, and a timeout is an answer, not an error.
describe("waitForSubagent", () => {
    const spawn = (id: string): void => {
        openSpawnedChild(turn(), { id, description: "do the thing", provider: "claude" });
    };

    it("resolves immediately when the target already satisfies the wait", async () => {
        spawn("bash-1");
        settleSpawnedChild(actors, "bash-1", { status: "completed", report: "done" });
        const result = await waitForSubagent(actors, "conv-1", { target: "bash-1", until: ["finished"], timeoutMs: 5_000 });
        expect(result).toMatchObject({ outcome: "finished", matched: { id: "bash-1", status: "completed" } });
    });

    it("wakes when the child blocks", async () => {
        spawn("bash-1");
        const wait = waitForSubagent(actors, "conv-1", { target: "bash-1", until: ["blocked", "finished"], timeoutMs: 5_000 });
        noteSpawnedChild(actors, "bash-1", { status: "blocked" });
        expect(await wait).toMatchObject({ outcome: "blocked", matched: { id: "bash-1", status: "blocked" } });
    });

    it("a blocked flicker still wakes the waiter: the listener runs inside the transition, not after it", async () => {
        spawn("bash-1");
        const wait = waitForSubagent(actors, "conv-1", { target: "bash-1", until: ["blocked"], timeoutMs: 5_000 });
        noteSpawnedChild(actors, "bash-1", { status: "blocked" });
        noteSpawnedChild(actors, "bash-1", { status: "running" });
        expect(await wait).toMatchObject({ outcome: "blocked" });
    });

    it("with no target, the first of the conversation's children to move settles the wait: other conversations' don't", async () => {
        spawn("bash-1");
        openSpawnedChild(
            { conversationId: "conv-2", conversations: actors, subagentsDir: undefined },
            { id: "bash-other", description: "elsewhere" },
        );
        const wait = waitForSubagent(actors, "conv-1", { until: ["blocked"], timeoutMs: 5_000 });
        noteSpawnedChild(actors, "bash-other", { status: "blocked" });
        noteSpawnedChild(actors, "bash-1", { status: "blocked" });
        expect(await wait).toMatchObject({ outcome: "blocked", matched: { id: "bash-1" } });
    });

    it("a timeout answers with the target's current snapshot", async () => {
        spawn("bash-1");
        const result = await waitForSubagent(actors, "conv-1", { target: "bash-1", until: ["blocked"], timeoutMs: 20 });
        expect(result).toMatchObject({ outcome: "timeout", matched: { id: "bash-1", status: "running" } });
    });

    it("the turn's abort settles the wait", async () => {
        spawn("bash-1");
        const controller = new AbortController();
        const wait = waitForSubagent(actors, "conv-1", { target: "bash-1", until: ["blocked"], timeoutMs: 5_000, signal: controller.signal });
        controller.abort();
        expect(await wait).toMatchObject({ outcome: "aborted" });
    });

    it("a target the roster does not know answers unknown-target instead of hanging", async () => {
        const result = await waitForSubagent(actors, "conv-1", { target: "never-was", until: ["finished"], timeoutMs: 5_000 });
        expect(result).toMatchObject({ outcome: "unknown-target" });
    });

    it("answers immediately when nothing live could ever satisfy the wait", async () => {
        expect(await waitForSubagent(actors, "conv-1", { until: ["blocked"], timeoutMs: 5_000 })).toMatchObject({ outcome: "unknown-target" });
        spawn("bash-1");
        settleSpawnedChild(actors, "bash-1", { status: "completed", report: "done" });
        expect(await waitForSubagent(actors, "conv-1", { target: "bash-1", until: ["blocked"], timeoutMs: 5_000 })).toMatchObject({
            outcome: "unknown-target",
            matched: { id: "bash-1", status: "completed" },
        });
    });

    it("still waits while the child is live", async () => {
        spawn("bash-1");
        const wait = waitForSubagent(actors, "conv-1", { target: "bash-1", until: ["finished"], timeoutMs: 5_000 });
        settleSpawnedChild(actors, "bash-1", { status: "completed", report: "done" });
        expect(await wait).toMatchObject({ outcome: "finished" });
    });

    it("with no target, moves on to the next child rather than answering again with one already reported", async () => {
        spawn("fan-1");
        spawn("fan-2");
        settleSpawnedChild(actors, "fan-1", { status: "completed", report: "first" });
        expect(await waitForSubagent(actors, "conv-1", { until: ["finished"], timeoutMs: 5_000 })).toMatchObject({
            outcome: "finished",
            matched: { id: "fan-1" },
        });
        const next = waitForSubagent(actors, "conv-1", { until: ["finished"], timeoutMs: 5_000 });
        settleSpawnedChild(actors, "fan-2", { status: "completed", report: "second" });
        expect(await next).toMatchObject({ outcome: "finished", matched: { id: "fan-2" } });
        expect(await waitForSubagent(actors, "conv-1", { until: ["finished"], timeoutMs: 5_000 })).toMatchObject({ outcome: "unknown-target" });
        expect(await waitForSubagent(actors, "conv-1", { target: "fan-1", until: ["finished"], timeoutMs: 5_000 })).toMatchObject({
            outcome: "finished",
        });
    });

    it("knows a child's ending reached its parent only once a wait handed it over", async () => {
        spawn("told");
        settleSpawnedChild(actors, "told", { status: "completed", report: "done" });
        expect(subagentEndingReported(actors, "told")).toBe(false);
        await waitForSubagent(actors, "conv-1", { target: "told", until: ["finished"], timeoutMs: 5_000 });
        expect(subagentEndingReported(actors, "told")).toBe(true);
    });
});

// The one ending rule: first arrival ends a child, a later arrival may only turn a finished child into a failed one,
// and the summary is kept by source rather than by whoever spoke last.
describe("how a subagent ends", () => {
    it("keeps an SDK child's own last words over the task stream's later digest", async () => {
        const dir = await mkdtemp(join(tmpdir(), "subagents-ending-"));
        await writeFile(join(dir, "agent-xyz.meta.json"), JSON.stringify({ toolUseId: "call-1", agentType: "Explore" }));
        noteSubagentTask(turn(), started());
        await stopped(dir, "xyz", "Found it in the reducer.");
        // The SDK's exit notification lands afterwards with its own digest: the child's own words stand.
        noteSubagentTask(turn(), { subtype: "task_notification", tool_use_id: "call-1", status: "completed", summary: "ran 12 tools" });
        expect(listSubagentSessions(actors)).toMatchObject([{ id: "call-1", status: "completed", summary: "Found it in the reducer." }]);
    });

    it("stamps the verification the moment it ends, whichever road it came down", () => {
        openSpawnedChild(turn(), { id: "sub-verify-1", description: "port the parser" });
        noteChildWork(
            actors,
            { kind: "tool_call", id: "c1", name: "Edit", category: "edit", status: "completed", locations: [{ path: "src/parser.ts" }] },
            "sub-verify-1",
        );
        expect(listSubagentSessions(actors)[0]?.verification).toBeUndefined();
        settleSpawnedChild(actors, "sub-verify-1", { status: "completed", report: "Ported it." });
        expect(listSubagentSessions(actors)[0]?.verification).toEqual({ state: "unproven", paths: ["src/parser.ts"] });
    });

    it("carries the verdict on the same frame as the report, for an SDK child too", () => {
        noteSubagentTask(turn(), started({ tool_use_id: "call-v" }));
        noteChildWork(
            actors,
            { kind: "tool_call", id: "c1", name: "Write", category: "edit", status: "completed", locations: [{ path: "src/a.ts" }] },
            "call-v",
        );
        noteChildWork(
            actors,
            { kind: "tool_call", id: "c2", name: "Bash", category: "execute", status: "in_progress", target: "pnpm test" },
            "call-v",
        );
        noteChildWork(
            actors,
            { kind: "tool_call_update", id: "c2", status: "completed", content: [{ type: "text", text: "--- [exit 0, 2s]" }] },
            undefined,
        );
        const frame = update(noteSubagentTask(turn(), { subtype: "task_notification", tool_use_id: "call-v", status: "completed", summary: "done" }));
        expect(frame.verification).toEqual({ state: "verified", paths: ["src/a.ts"], check: "pnpm test" });
    });

    // The CLI names the delegating tool `Agent` and older ones `Task`; a hook bound to one name alone never fires on the
    // other, and the parent would read an unproven report as it reads a spawned subagent's, with no warning beside it.
    it("hooks the delegating call under either of its names", () => {
        expect(subagentHooks(turn()).PostToolUse?.[0]?.matcher?.split("|")).toEqual(["Agent", "Task"]);
    });

    it("appends the warning to a Task result the parent is about to read", async () => {
        noteSubagentTask(turn(), started({ tool_use_id: "call-w" }));
        noteChildWork(
            actors,
            { kind: "tool_call", id: "c1", name: "Edit", category: "edit", status: "completed", locations: [{ path: "src/a.ts" }] },
            "call-w",
        );
        const output = await subagentHooks(turn()).PostToolUse?.[0]?.hooks[0]?.(
            {
                hook_event_name: "PostToolUse",
                tool_name: "Task",
                tool_use_id: "call-w",
                tool_input: {},
                tool_response: "Done.",
            } as unknown as HookInput,
            "t1",
            { signal: new AbortController().signal },
        );
        expect((output as { hookSpecificOutput?: { additionalContext?: string } }).hookSpecificOutput?.additionalContext).toContain("UNPROVEN");
    });

    it("says nothing about a child that edited no code", async () => {
        noteSubagentTask(turn(), started({ tool_use_id: "call-q" }));
        noteChildWork(actors, { kind: "tool_call", id: "c1", name: "Grep", category: "search", status: "completed", target: "needle" }, "call-q");
        const output = await subagentHooks(turn()).PostToolUse?.[0]?.hooks[0]?.(
            {
                hook_event_name: "PostToolUse",
                tool_name: "Task",
                tool_use_id: "call-q",
                tool_input: {},
                tool_response: "Found it.",
            } as unknown as HookInput,
            "t1",
            { signal: new AbortController().signal },
        );
        expect(output).toEqual({ continue: true });
    });

    it("does not re-end a finished child, but does let a late failure through", () => {
        openSpawnedChild(turn(), { id: "sub-late-1", description: "go" });
        settleSpawnedChild(actors, "sub-late-1", { status: "completed", report: "All done." });
        expect(listSubagentSessions(actors)).toMatchObject([{ id: "sub-late-1", status: "completed" }]);
        settleSpawnedChild(actors, "sub-late-1", { status: "completed", report: "" });
        expect(listSubagentSessions(actors)).toMatchObject([{ id: "sub-late-1", status: "completed" }]);
        settleSpawnedChild(actors, "sub-late-1", { status: "failed", report: "", error: "exit 1" });
        expect(listSubagentSessions(actors)).toMatchObject([{ id: "sub-late-1", status: "failed", summary: "All done.", error: "exit 1" }]);
    });
});


test("wait resolves a Claude agentId and retains its snapshot on timeout, within its own parent only", async () => {
    const dir = await mkdtemp(join(tmpdir(), "subagent-alias-"));
    try {
        const handle = turn();
        noteSubagentTask(handle, started());
        const agentId = "a0123456789abcdef";
        await writeFile(join(dir, `agent-${agentId}.meta.json`), JSON.stringify({ toolUseId: "call-1" }));
        await pair(actors, dir, "conv-1");
        expect(await waitForSubagent(actors, "conv-1", { target: agentId, until: ["finished"], timeoutMs: 1 }))
            .toMatchObject({ outcome: "timeout", matched: { id: "call-1", status: "running" } });
        expect(await waitForSubagent(actors, "other", { target: agentId, until: ["finished"], timeoutMs: 1 }))
            .toEqual({ outcome: "unknown-target" });
        const many = waitForSubagents(actors, "conv-1", { targets: [agentId], timeoutMs: 5_000 });
        closeSubagents(actors, "conv-1");
        expect(await many).toMatchObject({ outcome: "failed", matched: { id: "call-1", status: "killed" }, agents: [{ id: "call-1", status: "killed" }] });
        expect(await waitForSubagent(actors, "conv-1", { target: agentId, until: ["finished"], timeoutMs: 1 }))
            .toMatchObject({ outcome: "finished", matched: { id: "call-1", status: "killed" } });
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
