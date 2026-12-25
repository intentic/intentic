import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { unstubbed } from "@intentic/testing";
import { type LiveRun, RUNS } from "../../../conversations/actor/conversation-holdings.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { noteChildWork } from "../child-verification.js";
import { endTurnSubagents, findSubagentRecord, recordInto } from "../subagent-transcript.js";
import {
    closeSubagents,
    KEEP_SETTLED,
    listSubagentSessions,
    noteSpawnedChild,
    noteSubagentSpawn,
    noteSubagentTask,
    openSpawnedChild,
    pairLiveSubagents,
    resetSubagents,
    settleSpawnedChild,
    subagentHooks,
    subagentInParentTree,
    type SubagentTaskMessage,
    type SubagentTurn,
    waitForSubagent,
} from "../subagents.js";

const actors = memoryFleet().conversations;
beforeEach(() => resetSubagents(actors));
afterEach(() => jest.useRealTimers());

const turn = (subagentsDir?: string, conversationId = "conv-1"): SubagentTurn => ({ conversationId, conversations: actors, subagentsDir });

// The SDK's own messages about one task, named for its call.
const started = (id: string, over: Partial<SubagentTaskMessage> = {}, handle = turn()): AgentEvent | undefined =>
    noteSubagentTask(handle, { subtype: "task_started", task_id: `task-${id}`, tool_use_id: id, description: "Locate claimIndexer", subagent_type: "Explore", ...over });
const completed = (id: string): AgentEvent | undefined => noteSubagentTask(turn(), { subtype: "task_updated", task_id: `task-${id}`, patch: { status: "completed" } });
const edited = (child: string): void =>
    noteChildWork(actors, { kind: "tool_call", id: `edit-${child}`, name: "Edit", category: "edit", status: "completed", locations: [{ path: "src/a.ts" }] }, child);

const listed = () => listSubagentSessions(actors);
const only = () => listed()[0];

// A session's children directory, `<store>/projects/<project>/<session>/subagents`, as the CLI lays it out.
const sessionDir = async (session = "ses-1"): Promise<{ store: string; dir: string }> => {
    const store = await mkdtemp(join(tmpdir(), "subagents-record-"));
    const dir = join(store, "projects", "-work", session, "subagents");
    await mkdir(dir, { recursive: true });
    return { store, dir };
};
const metaFor = (dir: string, agentId: string, toolUseId: string, more: object = {}): Promise<void> =>
    writeFile(join(dir, `agent-${agentId}.meta.json`), JSON.stringify({ toolUseId, agentType: "Explore", ...more }));

// SAFETY: the hooks read only these fields of what the CLI sends.
const hook = async (handle: SubagentTurn, input: object, push: (frame: AgentEvent) => void = () => undefined): Promise<unknown> => {
    const hooks = subagentHooks(handle, recordInto(push));
    const event = (input as { hook_event_name: "SubagentStop" | "PostToolUse" }).hook_event_name;
    return hooks[event]?.[0]?.hooks[0]?.(input as HookInput, "t1", { signal: new AbortController().signal });
};
const stopped = (dir: string, agentId: string, said?: string, handle = turn(), push?: (frame: AgentEvent) => void): Promise<unknown> =>
    hook(handle, { hook_event_name: "SubagentStop", agent_transcript_path: join(dir, `agent-${agentId}.jsonl`), agent_id: agentId, ...(said === undefined ? {} : { last_assistant_message: said }) }, push);

describe("the SDK's own subagents", () => {
    it("are filed as their task starts, wearing the model and the backgrounding only the spawning call named", () => {
        noteSubagentSpawn(actors, "call-1", { background: true, model: "sonnet" });
        noteSubagentSpawn(actors, "call-2", { background: false, model: "inherit" });
        expect(started("call-1")).toEqual({ kind: "subagent", id: "call-1", subagentKind: "subagent", agentType: "Explore", description: "Locate claimIndexer", background: true, model: "sonnet" });
        expect(started("call-2")).not.toHaveProperty("background");
        expect(listed().find((session) => session.id === "call-2")).not.toHaveProperty("model");
    });

    it("are agent tasks only, not the shell, monitor and workflow work the same stream carries", () => {
        for (const task_type of ["local_bash", "monitor_ws", "local_workflow", undefined]) {
            expect(noteSubagentTask(turn(), { subtype: "task_started", task_id: "t", tool_use_id: "call-x", ...(task_type === undefined ? {} : { task_type }) })).toBeUndefined();
        }
        expect(noteSubagentTask(turn(), { subtype: "task_started", task_id: "t", subagent_type: "Explore" })).toBeUndefined();
        expect(started("call-ambient", { skip_transcript: true })).toBeUndefined();
        expect(noteSubagentTask(turn(), { subtype: "task_started", task_id: "t", tool_use_id: "call-5", task_type: "local_agent" })).toMatchObject({ kind: "subagent", id: "call-5" });
        expect(listed().map((session) => session.id)).toEqual(["call-5"]);
    });

    it("report only what moved, and end on the statuses the stream uses for an ending", () => {
        started("call-1");
        started("call-2");
        const progress = { subtype: "task_progress", tool_use_id: "call-1", usage: { total_tokens: 4200, tool_uses: 7 }, last_tool_name: "Grep" } as const;
        expect(noteSubagentTask(turn(), progress)).toEqual({ kind: "subagent_update", id: "call-1", tokens: 4200, toolUses: 7, lastTool: "Grep" });
        expect(noteSubagentTask(turn(), progress)).toBeUndefined();
        expect(completed("call-1")).toEqual({ kind: "subagent_update", id: "call-1", status: "completed" });
        expect(noteSubagentTask(turn(), { subtype: "task_updated", task_id: "task-call-2", patch: { status: "reticulating" } })).toBeUndefined();
        expect(noteSubagentTask(turn(), { subtype: "task_notification", tool_use_id: "call-2", status: "stopped", summary: "cut short" })).toMatchObject({ status: "killed", summary: "cut short" });
    });

    // The call names an alias or nothing; the child's own record says what was served, exactly, and at which tier.
    it("read what they run on off their own record, paired while they still work", async () => {
        const { dir } = await sessionDir();
        started("call-1", {}, turn(dir));
        await metaFor(dir, "live", "call-1", { model: "sonnet", spawnDepth: 2 });
        const line = (record: object): string => `${JSON.stringify(record)}\n`;
        const ask = line({ type: "user", message: { role: "user", content: "Map the reads" } });
        await writeFile(join(dir, "agent-live.jsonl"), ask);
        await pairLiveSubagents(actors);
        // No reply yet: the alias stands, and the record is asked again on the next read.
        expect(only()).toMatchObject({ id: "call-1", status: "running", model: "sonnet", spawnDepth: 2 });
        // A raw U+2028, which JSON leaves unescaped, once split the record in two halves.
        const reply = { type: "assistant", effort: "max", message: { model: "claude-opus-5-5", content: [{ type: "text", text: "one\u2028two" }] } };
        await writeFile(join(dir, "agent-live.jsonl"), `${ask}\r\n${line({ type: "assistant", message: { model: "<synthetic>" } })}${line(reply)}`);
        await pairLiveSubagents(actors);
        expect(only()).toMatchObject({ model: "claude-opus-5-5", effort: "max" });
    });
});

describe("the roster", () => {
    it("counts only tree-sharing children for the rebase gate, and ends those alone with their parent's turn", () => {
        openSpawnedChild(turn(), { id: "sub-own-tree", description: "port it" });
        expect(subagentInParentTree(actors, "conv-1")).toBe(false);
        started("call-1");
        started("other", {}, turn(undefined, "conv-2"));
        expect(subagentInParentTree(actors, "conv-1")).toBe(true);
        expect(closeSubagents(actors, "conv-1")).toEqual([expect.objectContaining({ id: "call-1", status: "killed" })]);
        expect(subagentInParentTree(actors, "conv-1")).toBe(false);
        expect(listed().filter((session) => session.status === "running").map((session) => session.id).toSorted()).toEqual(["other", "sub-own-tree"]);
    });

    it("keeps settled children by count rather than age, dropping the oldest ending past the bound, and every live one", () => {
        jest.useFakeTimers();
        started("call-1");
        started("live-1");
        completed("call-1");
        jest.advanceTimersByTime(60 * 60_000);
        expect(listed().map((session) => session.id)).toEqual(["live-1", "call-1"]);
        for (let at = 0; at < KEEP_SETTLED; at += 1) {
            jest.advanceTimersByTime(1_000);
            started(`done-${at}`);
            completed(`done-${at}`);
        }
        const ids = listed().map((session) => session.id);
        expect([ids.length, ids[0], ids.includes("call-1"), ids.at(-1)]).toEqual([KEEP_SETTLED + 1, "live-1", false, "done-0"]);
    });
});

// Where the Claude runtime keeps each in-process child's own record, written onto the child's card through the turn's
// stream, so its whole run reads back after a restart or once the roster has let it go.
describe("where a child's own record is", () => {
    it("is said once, as SubagentStop pairs the child or else at the turn's end, and never for an earlier turn's", async () => {
        const { dir } = await sessionDir();
        const handle = turn(dir);
        started("earlier", {}, turn(dir));
        completed("earlier");
        await metaFor(dir, "old", "earlier");
        started("call-1", {}, handle);
        started("call-bg", {}, handle);
        await metaFor(dir, "xyz", "call-1");
        await metaFor(dir, "bg1", "call-bg");
        const pushed: AgentEvent[] = [];
        await stopped(dir, "xyz", undefined, handle, (frame) => pushed.push(frame));
        expect(pushed).toEqual([{ kind: "subagent_update", id: "call-1", sdk: { sessionId: "ses-1", agentId: "xyz" } }]);
        // A backgrounded child often outlives SubagentStop, and no list may have paired it.
        const ended = await endTurnSubagents(handle);
        expect(ended.filter((frame) => "sdk" in frame)).toEqual([{ kind: "subagent_update", id: "call-bg", sdk: { sessionId: "ses-1", agentId: "bg1" } }]);
    });

    it("is found in the session's own folder by the call that started it, for a card that never said", async () => {
        const { store, dir } = await sessionDir("ses-9");
        await metaFor(dir, "a1", "call-other");
        await metaFor(dir, "a2", "call-1");
        expect(await findSubagentRecord(store, "ses-9", "call-1")).toEqual({ sessionId: "ses-9", agentId: "a2" });
        expect(await findSubagentRecord(store, "ses-unknown", "call-1")).toBeUndefined();
        // Never joined into a path unless it is a session id.
        expect(await findSubagentRecord(store, "../ses-9", "call-1")).toBeUndefined();
    });
});

// A spawned child's frames have no pump: they are told to the parent's transcript and its actor by hand.
describe("a spawned child reaching its parent", () => {
    const birth = { id: "sub-brave-otter-a1b2", description: "Port the parser", agentType: "Cursor", provider: "cursor", model: "composer-2.5" };
    const heard: string[] = [];
    beforeEach(() => {
        heard.length = 0;
        const send = actors.send.bind(actors);
        jest.spyOn(actors, "send").mockImplementation((id, event) => {
            if (id === "conv-1" && event.kind === "frame" && (event.frame.kind === "subagent" || event.frame.kind === "subagent_update")) {
                heard.push(event.frame.kind === "subagent" ? "born" : (event.frame.status ?? ""));
            }
            return send(id, event);
        });
    });
    afterEach(() => {
        jest.restoreAllMocks();
        actors.holdings(RUNS).clear();
    });

    it("lands in its live transcript, its card told of the one birth and of every change of standing", () => {
        const pushed: AgentEvent[] = [];
        actors.holdings(RUNS).hold("conv-1", "conv-1", unstubbed<LiveRun>("run", { done: false, expired: () => false, push: (frame) => void pushed.push(frame) }));
        openSpawnedChild(turn(), birth);
        noteSpawnedChild(actors, birth.id, { toolUses: 2, lastTool: "Edit" });
        noteSpawnedChild(actors, birth.id, { status: "blocked", summary: "Which port?" });
        settleSpawnedChild(actors, birth.id, { status: "completed", report: "Ported." });
        openSpawnedChild(turn(), { ...birth, description: "also handle nested arrays" });
        expect(heard).toEqual(["born", "blocked", "completed", "running"]);
        expect(pushed.map((frame) => frame.kind)).toEqual(["subagent", "subagent_update", "subagent_update", "subagent_update", "subagent"]);
        // A live one is never replaced.
        openSpawnedChild(turn(), { ...birth, description: "a third ask" });
        expect(only()).toMatchObject({ status: "running", description: "also handle nested arrays" });
    });

    // A CI repair is opened for a parent at rest, and a follow-up may come once the roster has let the first turn go.
    it.each([
        ["a birth with no parent turn to count it into", {}],
        ["a follow-up to one the roster let go", { again: true } as const],
    ])("counts nothing for %s, and still redraws the card", (_what, over) => {
        openSpawnedChild(turn(), { ...birth, ...over });
        expect(heard).toEqual(["running"]);
    });
});

// Subscribed before the first look so nothing lands in the gap, and judged inside every transition so a flicker counts.
describe("waitForSubagent", () => {
    const wait = (options: Partial<Parameters<typeof waitForSubagent>[2]> = {}) => waitForSubagent(actors, "conv-1", { until: ["blocked", "finished"], timeoutMs: 5_000, ...options });
    const spawn = (id: string, conversationId = "conv-1"): void => openSpawnedChild(turn(undefined, conversationId), { id, description: "do the thing" });

    it("wakes on a blocked flicker of the conversation's own child, not on another conversation's", async () => {
        spawn("sub-1");
        spawn("sub-other", "conv-2");
        const waited = wait();
        noteSpawnedChild(actors, "sub-other", { status: "blocked" });
        noteSpawnedChild(actors, "sub-1", { status: "blocked" });
        noteSpawnedChild(actors, "sub-1", { status: "running" });
        expect(await waited).toMatchObject({ outcome: "blocked", matched: { id: "sub-1" } });
    });

    it("answers at once when nothing live could ever satisfy it", async () => {
        expect(await wait()).toMatchObject({ outcome: "unknown-target" });
        expect(await wait({ target: "never-was" })).toMatchObject({ outcome: "unknown-target" });
        spawn("sub-1");
        settleSpawnedChild(actors, "sub-1", { status: "completed", report: "done" });
        expect(await wait({ target: "sub-1", until: ["blocked"] })).toMatchObject({ outcome: "unknown-target", matched: { id: "sub-1", status: "completed" } });
    });

    it("with no target, moves on to the next child rather than answering again with one already reported", async () => {
        spawn("fan-1");
        spawn("fan-2");
        settleSpawnedChild(actors, "fan-1", { status: "completed", report: "first" });
        expect(await wait()).toMatchObject({ outcome: "finished", matched: { id: "fan-1" } });
        const next = wait();
        settleSpawnedChild(actors, "fan-2", { status: "completed", report: "second" });
        expect(await next).toMatchObject({ outcome: "finished", matched: { id: "fan-2" } });
        expect(await wait()).toMatchObject({ outcome: "unknown-target" });
        expect(await wait({ target: "fan-1" })).toMatchObject({ outcome: "finished" });
    });
});

// The one ending rule: first arrival ends a child, a later arrival may only turn a finished child into a failed one, and
// the summary is kept by source rather than by whoever spoke last.
describe("how a subagent ends", () => {
    it("keeps an SDK child's own last words over the task stream's later digest", async () => {
        const { dir } = await sessionDir();
        await metaFor(dir, "xyz", "call-1");
        started("call-1");
        await stopped(dir, "xyz", "Found it in the reducer.");
        noteSubagentTask(turn(), { subtype: "task_notification", tool_use_id: "call-1", status: "completed", summary: "ran 12 tools" });
        expect(listed()).toMatchObject([{ id: "call-1", status: "completed", summary: "Found it in the reducer." }]);
    });

    it("does not re-end or move a finished child, but does let a late failure through", () => {
        openSpawnedChild(turn(), { id: "sub-late", description: "go" });
        edited("sub-late");
        settleSpawnedChild(actors, "sub-late", { status: "completed", report: "All done." });
        settleSpawnedChild(actors, "sub-late", { status: "completed", report: "" });
        noteSpawnedChild(actors, "sub-late", { status: "blocked", summary: "too late" });
        expect(only()).toMatchObject({ status: "completed", summary: "All done.", verification: { state: "unproven", paths: ["src/a.ts"] } });
        settleSpawnedChild(actors, "sub-late", { status: "failed", report: "", error: "exit 1" });
        expect(only()).toMatchObject({ status: "failed", summary: "All done.", error: "exit 1" });
    });

    // The CLI names the delegating tool `Agent` and older ones `Task`; a hook bound to one name alone never fires on the
    // other, and the parent would read an unproven report with no warning beside it.
    it("carries a verdict on its work, warned of on the result the parent is about to read where nothing proved it", async () => {
        expect(subagentHooks(turn()).PostToolUse?.[0]?.matcher?.split("|")).toEqual(["Agent", "Task"]);
        started("call-edited");
        started("call-read");
        edited("call-edited");
        const read = (id: string): Promise<unknown> => hook(turn(), { hook_event_name: "PostToolUse", tool_name: "Task", tool_use_id: id, tool_input: {}, tool_response: "Done." });
        expect(await read("call-edited")).toMatchObject({ hookSpecificOutput: { additionalContext: expect.stringContaining("UNPROVEN") } });
        expect(await read("call-read")).toEqual({ continue: true });
        expect(completed("call-edited")).toMatchObject({ status: "completed", verification: { state: "unproven", paths: ["src/a.ts"] } });
    });
});
