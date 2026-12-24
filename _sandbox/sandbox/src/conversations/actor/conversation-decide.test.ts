import { STATE_DIR } from "@intentic/constants";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentJob, AgentWatch, TurnProof, TurnReach } from "@intentic/sandbox-contract/schemas/agents";
import { isolatedAgent } from "../registry/agents-store.testing.js";
import type { JournalledTurn } from "../../store/journals/turn-journal.js";
import { opt } from "../../opt.js";
import type { Ending, FailedEnding, PersistedAgent } from "../registry/agents-store.js";
import { ASK_MAX_CHARS, type BeginTurn, type ConversationEffect, type ConversationEvent, decide, type SettleFlush } from "./conversation-decide.js";
import { hold, joined, NO_QUEUE, released, rescheduled, returned, scheduled } from "./conversation-queue.js";
import { answers, repeatedFailure } from "./turn-failure.js";
import { type ConversationState, type EntryBefore, freshRuntime, idleConversation, NO_USAGE, type ParkedCard, type StopEnding } from "./conversation-state.js";

// Every transition the conversation's one writer makes, as a table: the state an event meets, what it leaves, the
// effects in the order they must run, and the answer. Pure, so each row is the whole story of one event.

const NOW = 5_000;
// A person's message; the sandbox's own turns (a resume, a follow-up, a wake) begin the same way: who sent a turn is
// never the engine's question, since a person's door reopens an archived conversation before the turn begins.
const OPENING: BeginTurn = { conversationId: "c1", isolated: true, prompt: "Fix the login bug", profile: { agent: "claude", harness: "native" } };
const UNATTENDED: BeginTurn = { ...OPENING, prompt: "Picking this back up." };
const ENTRY: PersistedAgent = isolatedAgent([]);
const ARCHIVED: PersistedAgent = { ...ENTRY, archivedAt: 2_000 };
const SESSIONED: PersistedAgent = { ...ENTRY, sessionId: "s-0" };
// What a turn's begin keeps of the entry, for a call back to leave it as it was.
const standing = ({ ending, sessionId, profile, pick }: PersistedAgent): EntryBefore => ({ ending, sessionId, profile, pick });
// The in-flight record a journalled run files for its turn.
const IN_FLIGHT: JournalledTurn = { kind: "turn", turn: { conversationId: "c1", prompt: "go" }, startedAt: 900, attempts: 0 };

// Every row starts from the state a new actor holds, so a field added to it later needs no edit here.
const running = (
    over: { parked?: readonly ParkedCard[]; stopping?: StopEnding } = {},
    turn: Partial<ConversationState["turn"]> = {},
): ConversationState => ({
    ...idleConversation(),
    phase: { kind: "running", startedAt: 1_000, parked: over.parked ?? [], stopping: over.stopping },
    turn: { ...freshRuntime(), lastAt: 1_000, ...turn },
});
const idle = (turn: Partial<ConversationState["turn"]> = {}, held = 0): ConversationState => ({
    ...idleConversation(),
    turn: { ...freshRuntime(), ...turn },
    land: { held },
});
// A run's turn before it begins, while it runs, and after it has settled.
const starting = (): ConversationState => ({ ...idle(), phase: { kind: "starting", run: "run-1" } });
const carried = (): ConversationState => ({ ...running(), phase: { kind: "running", run: "run-1", startedAt: 1_000, parked: [], stopping: undefined } });
const closing = (): ConversationState => ({ ...idle(), phase: { kind: "closing", run: "run-1" } });
const rewinding = (): ConversationState => ({ ...idleConversation(), phase: { kind: "rewinding" } });
// A stopped turn the ladder is booked to retry, as the resume pass holds it.
const STOPPED_HELD = { input: { conversationId: "c1", prompt: "go" }, reason: "stopped", ran: true, recordedAt: 1_000, fired: false, tries: 0 } as const;
// What a hold taken off the actor writes: the entry's kept hold goes too.
const HOLD_GONE: ConversationEffect[] = [{ kind: "hold-written", hold: undefined }, { kind: "persist" }];

const QUESTION: AgentEvent = { kind: "question", requestId: "q-1", questions: [] };
const PLAN: AgentEvent = { kind: "plan", requestId: "p-1", text: "# Ship the parser\n1. go" };
const FAILED: AgentEvent = { kind: "error", message: "  the runtime\n died  " };
const BROADCAST: ConversationEffect[] = [{ kind: "broadcast" }];
// What a running turn's own progress raises: a broadcast that may ride the next send.
const PROGRESS: ConversationEffect[] = [{ kind: "progress" }];
const JOB: AgentJob = { id: "j-1", label: "pnpm build", session: "agent-c1", startedAt: 1_000 };
const WATCH: AgentWatch = { id: "watch-k3f9", note: "CI passes", intervalSeconds: 60, deadlineAt: 9_000 };
// A person's message waiting for the next turn, and the queue holding it.
const QUEUED = { id: "m-1", voice: "person", queuedAt: 900, turn: { conversationId: "c1", prompt: "and the docs", messageId: "m-1" } } as const;
const WAITING = joined(NO_QUEUE, QUEUED);
const BOOKED = scheduled(NO_QUEUE, QUEUED, { until: 90_000 });
// A booked message with an unbooked one waiting beside it: what a Stop holds, and what it leaves on its time.
const LATER = { ...QUEUED, id: "m-2", turn: { ...QUEUED.turn, prompt: "then tag it", messageId: "m-2" } } as const;
const MIXED = joined(scheduled(NO_QUEUE, LATER, { until: 90_000 }), QUEUED);
// What a settling turn showed of its own work, as settle-turn.ts notes it just ahead of the settle that files it.
const PROOF: TurnProof = { at: 4_000, verification: "failing", check: "pnpm test" };
const LATER_PROOF: TurnProof = { at: 4_500, verification: "verified", check: "pnpm test" };
const REACH: TurnReach = { at: 4_000, live: [{ path: `${STATE_DIR}/local/extensions/intentic-x`, extension: "intentic.x" }] };

interface Row {
    readonly name: string;
    readonly from: ConversationState;
    readonly event: ConversationEvent;
    readonly entry?: PersistedAgent;
    readonly to: ConversationState;
    readonly effects: readonly ConversationEffect[];
    readonly reply?: unknown;
}

const frame = (event: AgentEvent): ConversationEvent => ({ kind: "frame", frame: event });

const rows: readonly Row[] = [
    {
        name: "begin claims an idle conversation and holds the prompt for the session its first frame mints",
        from: idle({ checklist: [], resuming: true, landing: true }, 2),
        event: { kind: "begin", turn: OPENING },
        entry: ENTRY,
        to: {
            ...idleConversation(),
            phase: { kind: "running", startedAt: NOW, parked: [], stopping: undefined },
            turn: { ...freshRuntime(), lastAt: NOW, endingBefore: { kind: "idle" }, entryBefore: standing(ENTRY), promptToFile: OPENING.prompt },
            land: { held: 2 },
        },
        effects: [
            { kind: "entry-opened", turn: OPENING },
            { kind: "conversation-prompt", prompt: OPENING.prompt },
            { kind: "broadcast" },
            { kind: "persist" },
        ],
        reply: "begun",
    },
    {
        name: "begin on a conversation that already has a session files the prompt under it at once",
        from: idleConversation(),
        event: { kind: "begin", turn: OPENING },
        entry: SESSIONED,
        to: {
            ...idleConversation(),
            phase: { kind: "running", startedAt: NOW, parked: [], stopping: undefined },
            turn: { ...freshRuntime(), lastAt: NOW, endingBefore: { kind: "idle" }, entryBefore: standing(SESSIONED) },
        },
        effects: [
            { kind: "entry-opened", turn: OPENING },
            { kind: "session-prompt", sessionId: "s-0", prompt: OPENING.prompt },
            { kind: "conversation-prompt", prompt: OPENING.prompt },
            { kind: "broadcast" },
            { kind: "persist" },
        ],
        reply: "begun",
    },
    {
        name: "begin writes the run's journal row with the entry that opens the turn, one write for both",
        from: { ...idleConversation(), journal: { run: "run-1", entry: IN_FLIGHT, written: false } },
        event: { kind: "begin", turn: OPENING },
        entry: SESSIONED,
        to: {
            ...idleConversation(),
            phase: { kind: "running", startedAt: NOW, parked: [], stopping: undefined },
            turn: { ...freshRuntime(), lastAt: NOW, endingBefore: { kind: "idle" }, entryBefore: standing(SESSIONED) },
            journal: { run: "run-1", entry: IN_FLIGHT, written: true },
        },
        effects: [
            { kind: "entry-opened", turn: OPENING, inFlight: IN_FLIGHT },
            { kind: "session-prompt", sessionId: "s-0", prompt: OPENING.prompt },
            { kind: "conversation-prompt", prompt: OPENING.prompt },
            { kind: "broadcast" },
            { kind: "persist" },
        ],
        reply: "begun",
    },
    {
        name: "a run's journal row filed before its turn begins is held for that begin, and written by nothing else",
        from: idleConversation(),
        event: { kind: "journalled", run: "run-1", entry: IN_FLIGHT },
        to: { ...idleConversation(), journal: { run: "run-1", entry: IN_FLIGHT, written: false } },
        effects: [],
    },
    {
        name: "once the turn's begin has written the row, each newer version of it is written through",
        from: { ...running(), journal: { run: "run-1", entry: IN_FLIGHT, written: true } },
        event: { kind: "journalled", run: "run-1", entry: { ...IN_FLIGHT, sessionId: "s-1" } },
        to: { ...running(), journal: { run: "run-1", entry: { ...IN_FLIGHT, sessionId: "s-1" }, written: true } },
        effects: [{ kind: "journal-written", entry: { ...IN_FLIGHT, sessionId: "s-1" } }],
    },
    {
        name: "a run that is over takes its written row off the journal",
        from: { ...idleConversation(), journal: { run: "run-1", entry: IN_FLIGHT, written: true } },
        event: { kind: "unjournalled", run: "run-1" },
        to: idleConversation(),
        effects: [{ kind: "journal-cleared" }],
    },
    {
        name: "a run that ended after the next one filed its record leaves that record where it is",
        from: { ...running(), journal: { run: "run-2", entry: { ...IN_FLIGHT, sessionId: "s-2" }, written: true } },
        event: { kind: "unjournalled", run: "run-1" },
        to: { ...running(), journal: { run: "run-2", entry: { ...IN_FLIGHT, sessionId: "s-2" }, written: true } },
        effects: [],
    },
    {
        name: "the next run's record filed over a written one is written through, and is then that run's",
        from: { ...idleConversation(), journal: { run: "run-1", entry: IN_FLIGHT, written: true } },
        event: { kind: "journalled", run: "run-2", entry: { ...IN_FLIGHT, sessionId: "s-2" } },
        to: { ...idleConversation(), journal: { run: "run-2", entry: { ...IN_FLIGHT, sessionId: "s-2" }, written: true } },
        effects: [{ kind: "journal-written", entry: { ...IN_FLIGHT, sessionId: "s-2" } }],
    },
    {
        name: "a run that never began has no row to take off, and leaves nothing held for the next begin",
        from: { ...idleConversation(), journal: { run: "run-1", entry: IN_FLIGHT, written: false } },
        event: { kind: "unjournalled", run: "run-1" },
        to: idleConversation(),
        effects: [],
    },
    {
        name: "a begin refused under a live turn leaves another run's held row where it is",
        from: { ...running(), journal: { run: "run-1", entry: IN_FLIGHT, written: false } },
        event: { kind: "begin", turn: OPENING },
        entry: ENTRY,
        to: { ...running(), journal: { run: "run-1", entry: IN_FLIGHT, written: false } },
        effects: [],
        reply: "busy",
    },
    {
        name: "begin under a live turn is refused",
        from: running(),
        event: { kind: "begin", turn: OPENING },
        entry: ENTRY,
        to: running(),
        effects: [],
        reply: "busy",
    },
    {
        name: "begin under a rewind is refused",
        from: rewinding(),
        event: { kind: "begin", turn: OPENING },
        entry: ENTRY,
        to: rewinding(),
        effects: [],
        reply: "busy",
    },
    {
        name: "a begin nobody sent is turned away from an archived conversation, which opens nothing and stays archived",
        from: idle(),
        event: { kind: "begin", turn: UNATTENDED },
        entry: ARCHIVED,
        to: idle(),
        effects: [],
        reply: "archived",
    },
    {
        name: "an archived conversation says so to a begin nobody sent even while a rewind holds it, since waiting cannot help",
        from: rewinding(),
        event: { kind: "begin", turn: UNATTENDED },
        entry: ARCHIVED,
        to: rewinding(),
        effects: [],
        reply: "archived",
    },
    {
        // A person reopens one at the door that carries their words (clearArchived), before their turn begins.
        name: "a person's begin is turned away from an archived conversation too: the engine refuses every archived one",
        from: idleConversation(),
        event: { kind: "begin", turn: OPENING },
        entry: ARCHIVED,
        to: idleConversation(),
        effects: [],
        reply: "archived",
    },
    {
        name: "a begin nobody sent claims a conversation that is not archived",
        from: idleConversation(),
        event: { kind: "begin", turn: UNATTENDED },
        entry: ENTRY,
        to: {
            ...idleConversation(),
            phase: { kind: "running", startedAt: NOW, parked: [], stopping: undefined },
            turn: { ...freshRuntime(), lastAt: NOW, endingBefore: { kind: "idle" }, entryBefore: standing(ENTRY), promptToFile: UNATTENDED.prompt },
        },
        effects: [
            { kind: "entry-opened", turn: UNATTENDED },
            { kind: "conversation-prompt", prompt: UNATTENDED.prompt },
            { kind: "broadcast" },
            { kind: "persist" },
        ],
        reply: "begun",
    },
    {
        name: "a card raised on a live turn parks it",
        from: running(),
        event: frame(QUESTION),
        to: running({ parked: [{ requestId: "q-1", kind: "question" }] }, { lastAt: NOW, answeredAt: NOW }),
        effects: BROADCAST,
    },
    {
        name: "a payment card raised on a live turn parks it like any other card",
        from: running(),
        event: frame({
            kind: "payment_offer",
            requestId: "pay-1",
            offer: {
                url: "https://api.example.com/premium",
                payTo: "0xabc",
                network: "eip155:8453",
                asset: "0xusdc",
                assetName: "USDC",
                amountUsd: "0.10",
                spentTodayUsd: "0.00",
                dailyCapUsd: "5.00",
            },
        }),
        to: running({ parked: [{ requestId: "pay-1", kind: "payment_offer" }] }, { lastAt: NOW, answeredAt: NOW }),
        effects: BROADCAST,
    },
    {
        name: "a permission parks with its one line, the runtime's sentence on one line",
        from: running(),
        event: frame({ kind: "permission", requestId: "p-1", toolName: "Bash", displayName: "Run command", title: "Run\n  `rm -rf dist`?" }),
        to: running({ parked: [{ requestId: "p-1", kind: "permission", ask: "Run `rm -rf dist`?" }] }, { lastAt: NOW, answeredAt: NOW }),
        effects: BROADCAST,
    },
    {
        name: "a permission holding a program parks with it, for the card's look at what would run",
        from: running(),
        event: frame({
            kind: "permission",
            requestId: "p-1",
            toolName: "Bash",
            title: "Run this on omen?",
            program: { text: "pnpm build", language: "bash", truncated: false, spans: [] },
        }),
        to: running(
            {
                parked: [
                    {
                        requestId: "p-1",
                        kind: "permission",
                        ask: "Run this on omen?",
                        program: { text: "pnpm build", language: "bash", truncated: false, spans: [] },
                    },
                ],
            },
            { lastAt: NOW, answeredAt: NOW },
        ),
        effects: BROADCAST,
    },
    {
        name: "a permission with no sentence parks under its short phrase, else its bare tool name",
        from: running({ parked: [{ requestId: "p-1", kind: "permission", ask: "Read file" }] }),
        event: frame({ kind: "permission", requestId: "p-2", toolName: "WebFetch" }),
        to: running(
            {
                parked: [
                    { requestId: "p-1", kind: "permission", ask: "Read file" },
                    { requestId: "p-2", kind: "permission", ask: "WebFetch" },
                ],
            },
            { lastAt: NOW, answeredAt: NOW },
        ),
        effects: BROADCAST,
    },
    {
        name: "a permission's line is cut to the card's length",
        from: running(),
        event: frame({ kind: "permission", requestId: "p-1", toolName: "Bash", title: "x".repeat(ASK_MAX_CHARS + 50) }),
        to: running({ parked: [{ requestId: "p-1", kind: "permission", ask: `${"x".repeat(ASK_MAX_CHARS - 1)}…` }] }, { lastAt: NOW, answeredAt: NOW }),
        effects: BROADCAST,
    },
    {
        name: "a card raised again under the same id replaces itself rather than parking twice",
        from: running({
            parked: [
                { requestId: "q-1", kind: "question" },
                { requestId: "r-2", kind: "permission" },
            ],
        }),
        event: frame({ kind: "plan", requestId: "q-1", text: "no heading" }),
        to: running(
            {
                parked: [
                    { requestId: "q-1", kind: "plan" },
                    { requestId: "r-2", kind: "permission" },
                ],
            },
            { lastAt: NOW, answeredAt: NOW },
        ),
        effects: [{ kind: "title-planned", text: "no heading" }, { kind: "broadcast" }],
    },
    {
        name: "a plan raised behind a stop names the job but parks nothing and publishes nothing",
        from: running({ stopping: "stopped" }),
        event: frame(PLAN),
        to: running({ stopping: "stopped" }, { lastAt: NOW, answeredAt: NOW }),
        effects: [{ kind: "title-planned", text: "# Ship the parser\n1. go" }],
    },
    { name: "a card raised with no turn live has nowhere to park", from: idle(), event: frame(QUESTION), to: idle({ lastAt: NOW }), effects: [] },
    {
        name: "a card's own release takes it off the board",
        from: running({ parked: [{ requestId: "q-1", kind: "question" }] }),
        event: frame({ kind: "resolved", requestId: "q-1" }),
        to: running({}, { lastAt: NOW }),
        effects: BROADCAST,
    },
    {
        name: "a release for a card nobody raised publishes nothing",
        from: running(),
        event: frame({ kind: "resolved", requestId: "q-9" }),
        to: running({}, { lastAt: NOW }),
        effects: [],
    },
    {
        name: "the session frame binds the session and files the prompt waiting for it, without a broadcast",
        from: running({}, { promptToFile: "Fix it" }),
        event: frame({ kind: "session", sessionId: "s-1", account: "acct" }),
        to: running({}, { lastAt: NOW, sessionId: "s-1" }),
        effects: [
            { kind: "session-bound", sessionId: "s-1", account: "acct" },
            { kind: "session-prompt", sessionId: "s-1", prompt: "Fix it" },
        ],
    },
    {
        name: "usage accumulates onto the turn's books",
        from: running({}, { usage: { ...NO_USAGE, costUsd: 0.5, inputTokens: 10 } }),
        event: frame({ kind: "usage", costUsd: 0.25, inputTokens: 5, outputTokens: 7 }),
        to: running({}, { lastAt: NOW, answeredAt: NOW, usage: { ...NO_USAGE, costUsd: 0.75, inputTokens: 15, outputTokens: 7 } }),
        effects: PROGRESS,
    },
    {
        // #74: tokens counted with no price leave the turn's cost a floor, which its settle counts on the conversation.
        name: "usage that counted tokens and named no price marks the turn's books unpriced, and stays marked",
        from: running({}, { usage: { ...NO_USAGE, costUsd: 0.5, inputTokens: 10, unpriced: true } }),
        event: frame({ kind: "usage", costUsd: 0.25, inputTokens: 5 }),
        to: running({}, { lastAt: NOW, answeredAt: NOW, usage: { ...NO_USAGE, costUsd: 0.75, inputTokens: 15, unpriced: true } }),
        effects: PROGRESS,
    },
    {
        name: "an owed frame with tokens and no price marks the turn unpriced",
        from: running({}, { usage: NO_USAGE }),
        event: frame({ kind: "usage", inputTokens: 5, outputTokens: 2, cacheReadTokens: 0, cacheCreationTokens: 0 }),
        to: running({}, { lastAt: NOW, answeredAt: NOW, usage: { ...NO_USAGE, inputTokens: 5, outputTokens: 2, unpriced: true } }),
        effects: PROGRESS,
    },
    {
        name: "half a cache pair names no deadline, so the last one stands",
        from: running({}, { promptCache: { at: 1, ttlMs: 300_000 } }),
        event: frame({ kind: "context_usage", tokens: 9_000, contextWindow: 200_000, cachedAt: 7 }),
        to: running({}, { lastAt: NOW, answeredAt: NOW, contextTokens: 9_000, contextWindow: 200_000, promptCache: { at: 1, ttlMs: 300_000 } }),
        effects: PROGRESS,
    },
    {
        name: "a whole cache pair replaces the deadline",
        from: running(),
        event: frame({ kind: "context_usage", tokens: 9_000, contextWindow: 200_000, cachedAt: 7, cacheTtlMs: 3_600_000 }),
        to: running({}, { lastAt: NOW, answeredAt: NOW, contextTokens: 9_000, contextWindow: 200_000, promptCache: { at: 7, ttlMs: 3_600_000 } }),
        effects: PROGRESS,
    },
    {
        name: "a tool call counts, and keeps the checklist step the card is showing",
        from: running({}, { activity: { tool: "Read", todo: "write tests" } }),
        event: frame({ kind: "tool_call", id: "t", name: "Edit", category: "edit", status: "in_progress", target: "src/a.ts" }),
        to: running({}, { lastAt: NOW, answeredAt: NOW, activity: { tool: "Edit", target: "src/a.ts", todo: "write tests" }, usage: { ...NO_USAGE, toolUses: 1 } }),
        effects: PROGRESS,
    },
    {
        name: "a checklist frame is the whole list, and names the step in progress",
        from: running(),
        event: frame({
            kind: "todos",
            items: [
                { content: "a", status: "completed" },
                { content: "b", status: "in_progress" },
            ],
        }),
        to: running(
            {},
            {
                lastAt: NOW, answeredAt: NOW,
                activity: { todo: "b" },
                checklist: [
                    { content: "a", status: "completed" },
                    { content: "b", status: "in_progress" },
                ],
            },
        ),
        effects: PROGRESS,
    },
    {
        name: "a checklist with nothing in progress still leaves an activity, empty",
        from: running(),
        event: frame({ kind: "todos", items: [] }),
        to: running({}, { lastAt: NOW, answeredAt: NOW, activity: {}, checklist: [] }),
        effects: PROGRESS,
    },
    {
        name: "a child's birth is counted",
        from: running(),
        event: frame({ kind: "subagent", id: "k", subagentKind: "spawned" }),
        to: running({}, { lastAt: NOW, answeredAt: NOW, usage: { ...NO_USAGE, subagents: 1 } }),
        effects: PROGRESS,
    },
    {
        name: "a child's progress publishes nothing",
        from: running(),
        event: frame({ kind: "subagent_update", id: "k" }),
        to: running({}, { lastAt: NOW, answeredAt: NOW }),
        effects: [],
    },
    {
        name: "a child's status change publishes",
        from: running(),
        event: frame({ kind: "subagent_update", id: "k", status: "completed" }),
        to: running({}, { lastAt: NOW, answeredAt: NOW }),
        effects: PROGRESS,
    },
    {
        name: "a compaction is filed, not published",
        from: running(),
        event: frame({ kind: "compact", trigger: "auto" }),
        to: running({}, { lastAt: NOW, answeredAt: NOW }),
        effects: [{ kind: "compacted" }],
    },
    {
        name: "a failure the daemon will re-run reads as work in progress, quietly",
        from: running(),
        event: frame({ kind: "error", code: "provider-outage", message: "down", autoResume: "scheduled" }),
        to: running({}, { lastAt: NOW, resuming: true }),
        effects: [],
    },
    {
        name: "an advisory is no failure: the turn went on, so nothing is recorded as its ending",
        from: running(),
        event: frame({ kind: "error", code: "codex-advisory", message: "Codex couldn't save diagnostic logs to its local database." }),
        to: running({}, { lastAt: NOW }),
        effects: [],
    },
    {
        name: "an advisory after a failure leaves that failure standing",
        from: running({}, { failure: { kind: "failed", failure: "the runtime died" } }),
        event: frame({ kind: "error", code: "codex-advisory", message: "note" }),
        to: running({}, { lastAt: NOW, failure: { kind: "failed", failure: "the runtime died" } }),
        effects: [],
    },
    {
        name: "a later failure that schedules nothing withdraws a promised re-run",
        from: running({}, { resuming: true }),
        event: frame(FAILED),
        to: running({}, { lastAt: NOW, failure: { kind: "failed", failure: "the runtime died" } }),
        effects: PROGRESS,
    },
    {
        name: "a spent allowance is a failure even when scheduled, its reset and its hold from the one frame",
        from: running(),
        event: frame({
            kind: "error",
            code: "rate_limit",
            message: "spent",
            autoResume: "scheduled",
            resetsAt: 99,
            held: { ran: true, moving: "acct-2" },
        }),
        to: running(
            {},
            {
                lastAt: NOW,
                failure: { kind: "limited", failure: "spent", resetsAt: 99, held: true },
            },
        ),
        effects: PROGRESS,
    },
    {
        name: "an uncoded failure keeps one bounded line of its sentence",
        from: running(),
        event: frame(FAILED),
        to: running(
            {},
            {
                lastAt: NOW,
                failure: { kind: "failed", failure: "the runtime died" },
            },
        ),
        effects: PROGRESS,
    },
    {
        name: "a delta moves only the card's recency",
        from: running(),
        event: frame({ kind: "delta", text: "hi" }),
        to: running({}, { lastAt: NOW, answeredAt: NOW }),
        effects: [],
    },
    {
        name: "a stop lands at once, taking every parked card with it",
        from: running({ parked: [{ requestId: "q-1", kind: "question" }] }),
        event: { kind: "stop", ending: "dismissed" },
        to: running({ stopping: "dismissed" }),
        effects: BROADCAST,
    },
    {
        name: "a second stop changes nothing",
        from: running({ stopping: "stopped" }),
        event: { kind: "stop", ending: "dismissed" },
        to: running({ stopping: "stopped" }),
        effects: [],
    },
    { name: "a stop with no live turn says nothing", from: idle(), event: { kind: "stop", ending: "stopped" }, to: idle(), effects: [] },
    {
        name: "a noted proof waits on the turn for the settle to file it, quietly",
        from: running(),
        event: { kind: "proof-noted", proof: PROOF },
        to: running({}, { proof: PROOF }),
        effects: [],
    },
    {
        name: "a second note replaces the first: the settle files the last reading",
        from: running({}, { proof: PROOF }),
        event: { kind: "proof-noted", proof: LATER_PROOF },
        to: running({}, { proof: LATER_PROOF }),
        effects: [],
    },
    {
        name: "a noted reach waits on the turn for the settle to file it, quietly",
        from: running(),
        event: { kind: "reach-noted", reach: REACH },
        to: running({}, { reach: REACH }),
        effects: [],
    },
    {
        name: "a reach noted as nothing replaces one noted before it",
        from: running({}, { reach: REACH }),
        event: { kind: "reach-noted", reach: undefined },
        to: running(),
        effects: [],
    },
    {
        name: "a begin starts the turn's books without the last turn's proof",
        from: idle({ proof: PROOF }),
        event: { kind: "begin", turn: OPENING },
        entry: SESSIONED,
        to: {
            ...idleConversation(),
            phase: { kind: "running", startedAt: NOW, parked: [], stopping: undefined },
            turn: { ...freshRuntime(), lastAt: NOW, endingBefore: { kind: "idle" }, entryBefore: standing(SESSIONED) },
        },
        effects: [
            { kind: "entry-opened", turn: OPENING },
            { kind: "session-prompt", sessionId: "s-0", prompt: OPENING.prompt },
            { kind: "conversation-prompt", prompt: OPENING.prompt },
            { kind: "broadcast" },
            { kind: "persist" },
        ],
        reply: "begun",
    },
    {
        name: "a run's claim holds the conversation ahead of its begin, and the card is told by whoever claims",
        from: idle(),
        event: { kind: "claim", run: "run-1" },
        entry: ENTRY,
        to: starting(),
        effects: [],
        reply: "claimed",
    },
    {
        name: "a claim is refused on an archived conversation, which waiting cannot help",
        from: rewinding(),
        event: { kind: "claim", run: "run-1" },
        entry: ARCHIVED,
        to: rewinding(),
        effects: [],
        reply: "archived",
    },
    ...[starting(), running(), closing(), rewinding()].map((held) => ({
        name: `a claim under a ${held.phase.kind} conversation is refused`,
        from: held,
        event: { kind: "claim", run: "run-2" } as const,
        entry: ENTRY,
        to: held,
        effects: [],
        reply: "busy",
    })),
    {
        name: "a begin while the last turn's run unwinds is refused",
        from: closing(),
        event: { kind: "begin", turn: OPENING },
        entry: ENTRY,
        to: closing(),
        effects: [],
        reply: "busy",
    },
    {
        name: "a run that ends with no turn begun frees the conversation, and the card reads its own ending again",
        from: starting(),
        event: { kind: "run-ended", run: "run-1" },
        to: idle(),
        effects: BROADCAST,
    },
    {
        name: "a settled turn's run ending frees the conversation, which the settle told already",
        from: closing(),
        event: { kind: "run-ended", run: "run-1" },
        to: idle(),
        effects: [],
    },
    {
        name: "a run that ends under a turn still running leaves it running, with no run for its settle to wait on",
        from: carried(),
        event: { kind: "run-ended", run: "run-1" },
        to: running(),
        effects: [],
    },
    {
        name: "another run's ending frees nothing",
        from: starting(),
        event: { kind: "run-ended", run: "run-0" },
        to: starting(),
        effects: [],
    },
    {
        name: "a person's words mark the turn watched",
        from: running(),
        event: { kind: "person-steered" },
        to: { ...running(), steered: true },
        effects: [],
    },
    {
        name: "a steered message's box is reserved empty, at the next position",
        from: { ...running(), steers: { next: 4, slots: [{ id: 3, checkpoint: undefined }] } },
        event: { kind: "steer-reserved" },
        to: {
            ...running(),
            steers: {
                next: 5,
                slots: [
                    { id: 3, checkpoint: undefined },
                    { id: 4, checkpoint: undefined },
                ],
            },
        },
        effects: [],
        reply: 4,
    },
    {
        name: "a capture fills its own box however late it lands",
        from: {
            ...running(),
            steers: {
                next: 5,
                slots: [
                    { id: 3, checkpoint: undefined },
                    { id: 4, checkpoint: undefined },
                ],
            },
        },
        event: { kind: "steer-captured", slot: 3, checkpoint: { kind: "tree", snapshot: "snap-3" } },
        to: {
            ...running(),
            steers: {
                next: 5,
                slots: [
                    { id: 3, checkpoint: { kind: "tree", snapshot: "snap-3" } },
                    { id: 4, checkpoint: undefined },
                ],
            },
        },
        effects: [],
    },
    {
        name: "a capture whose box was already taken fills nothing",
        from: { ...running(), steers: { next: 5, slots: [] } },
        event: { kind: "steer-captured", slot: 3, checkpoint: { kind: "tree", snapshot: "snap-3" } },
        to: { ...running(), steers: { next: 5, slots: [] } },
        effects: [],
    },
    {
        name: "the settle takes every box in the order reserved, and leaves none behind",
        from: {
            ...idle(),
            steers: {
                next: 2,
                slots: [
                    { id: 0, checkpoint: undefined },
                    { id: 1, checkpoint: { kind: "tree", snapshot: "snap-1" } },
                ],
            },
        },
        event: { kind: "steers-taken" },
        to: { ...idle(), steers: { next: 2, slots: [] } },
        effects: [],
        reply: [undefined, { kind: "tree", snapshot: "snap-1" }],
    },
    {
        name: "a restored card's grant is held for the resumed turn",
        from: running(),
        event: { kind: "grant-restored", tool: "Bash", always: true },
        to: { ...running(), grant: { tool: "Bash", always: true, grantedAt: NOW } },
        effects: [],
    },
    {
        name: "the gate takes a fresh grant for its tool, once",
        from: { ...running(), grant: { tool: "Bash", always: false, grantedAt: NOW - 10 * 60_000 } },
        event: { kind: "grant-taken", tool: "Bash" },
        to: running(),
        effects: [],
        reply: { always: false },
    },
    {
        name: "a grant for another tool is left for its own",
        from: { ...running(), grant: { tool: "Bash", always: false, grantedAt: NOW } },
        event: { kind: "grant-taken", tool: "Edit" },
        to: { ...running(), grant: { tool: "Bash", always: false, grantedAt: NOW } },
        effects: [],
    },
    {
        name: "a grant past its ten minutes answers nothing, and stays until replaced",
        from: { ...running(), grant: { tool: "Bash", always: false, grantedAt: NOW - 10 * 60_000 - 1 } },
        event: { kind: "grant-taken", tool: "Bash" },
        to: { ...running(), grant: { tool: "Bash", always: false, grantedAt: NOW - 10 * 60_000 - 1 } },
        effects: [],
    },
    {
        name: "a job list replaces the card's whole mid-turn, and publishes it",
        from: { ...running(), jobs: [{ ...JOB, id: "j-0" }] },
        event: { kind: "jobs-shown", jobs: [JOB] },
        to: { ...running(), jobs: [JOB] },
        effects: BROADCAST,
    },
    {
        name: "an emptied job list clears the card between turns, and publishes that too",
        from: { ...idle(), jobs: [{ ...JOB, endedAt: 2_000, exitCode: 0 }] },
        event: { kind: "jobs-shown", jobs: [] },
        to: idle(),
        effects: BROADCAST,
    },
    {
        name: "an armed watch goes on a resting card, and publishes it",
        from: idle(),
        event: { kind: "watches-shown", watches: [WATCH] },
        to: { ...idle(), watches: [WATCH] },
        effects: BROADCAST,
    },
    {
        name: "the last watch firing empties the card's list, and publishes that",
        from: { ...running(), watches: [WATCH] },
        event: { kind: "watches-shown", watches: [] },
        to: running(),
        effects: BROADCAST,
    },
    {
        name: "what a runner holds of the jobs and watches goes beside the card's own, never replacing them, and publishes it",
        from: { ...idle(), jobs: [{ ...JOB, id: "j-local" }] },
        event: { kind: "runner-shown", jobs: [JOB], watches: [WATCH] },
        to: { ...idle(), jobs: [{ ...JOB, id: "j-local" }], runnerJobs: [JOB], runnerWatches: [WATCH] },
        effects: BROADCAST,
    },
    {
        name: "a loop's standing replaces the last one on the card, and publishes it",
        from: { ...running(), loop: { state: "running", iteration: 1, maxIterations: 5, goal: "passing suite" } },
        event: { kind: "loop-shown", loop: { state: "exhausted", iteration: 5, maxIterations: 5, goal: "passing suite" } },
        to: { ...running(), loop: { state: "exhausted", iteration: 5, maxIterations: 5, goal: "passing suite" } },
        effects: BROADCAST,
    },
    {
        name: "a workflow step names its run on a card that had none, and publishes it",
        from: idle(),
        event: { kind: "workflow-shown", workflow: { runId: "run-1", name: "ship", step: "Build", index: 2, total: 3 } },
        to: { ...idle(), workflow: { runId: "run-1", name: "ship", step: "Build", index: 2, total: 3 } },
        effects: BROADCAST,
    },
    { name: "a promised resume is held quietly", from: idle(), event: { kind: "resume-promised" }, to: idle({ resuming: true }), effects: [] },
    {
        name: "an abandon under a live turn does not take",
        from: running({}, { resuming: true }),
        event: { kind: "resume-abandoned", reason: "x" },
        entry: ENTRY,
        to: running({}, { resuming: true }),
        effects: [],
        reply: false,
    },
    {
        name: "an abandon with no wait to end is already over",
        from: idle(),
        event: { kind: "resume-abandoned", reason: "x" },
        entry: ENTRY,
        to: idle(),
        effects: [],
        reply: true,
    },
    {
        name: "an abandon for a conversation with no entry writes nothing",
        from: idle({ resuming: true }),
        event: { kind: "resume-abandoned", reason: "x" },
        to: idle({ resuming: true }),
        effects: [],
        reply: true,
    },
    {
        name: "an abandon ends the wait and settles the card into the failure it held open",
        from: idle({ resuming: true }),
        event: { kind: "resume-abandoned", reason: " gone\n for good " },
        entry: ENTRY,
        to: idle(),
        effects: [{ kind: "entry-abandoned", failure: "gone for good" }, { kind: "persist" }, { kind: "broadcast" }],
        reply: true,
    },
    // Issue #62: a cancel dropped a retry and left the card reading "resuming" for good, with nothing booked behind it.
    {
        name: "a drop takes the resuming its re-run held up with it",
        from: { ...idle({ resuming: true }), resume: { ...idle().resume, held: STOPPED_HELD } },
        event: { kind: "resume-dropped" },
        entry: ENTRY,
        to: idle(),
        effects: [...BROADCAST, ...HOLD_GONE],
    },
    {
        name: "a cancel's drop files the turn its card promised as stopped",
        from: { ...idle({ resuming: true }), resume: { ...idle().resume, held: STOPPED_HELD } },
        event: { kind: "resume-dropped", cancelled: true },
        entry: ENTRY,
        to: idle(),
        effects: [{ kind: "entry-stopped" }, { kind: "persist" }, { kind: "broadcast" }, ...HOLD_GONE],
    },
    {
        name: "a cancel's drop with nothing booked still takes back a resuming left behind",
        from: idle({ resuming: true }),
        event: { kind: "resume-dropped", cancelled: true },
        entry: ENTRY,
        to: idle(),
        effects: [{ kind: "entry-stopped" }, { kind: "persist" }, { kind: "broadcast" }],
    },
    {
        name: "a drop under a live turn leaves its resuming to the turn",
        from: running({}, { resuming: true }),
        event: { kind: "resume-dropped", cancelled: true },
        entry: ENTRY,
        to: running({}, { resuming: true }),
        effects: [],
    },
    { name: "a drop with nothing held and nothing promised changes nothing", from: idle(), event: { kind: "resume-dropped" }, to: idle(), effects: [] },
    {
        name: "the first land lease shows the card landing, from now",
        from: idle(),
        event: { kind: "land-leased" },
        to: idle({ landing: true, landingSince: NOW }, 1),
        effects: BROADCAST,
    },
    {
        name: "a queued land lease publishes nothing new, and keeps the clock of the first",
        from: idle({ landing: true, landingSince: 1_000 }, 1),
        event: { kind: "land-leased" },
        to: idle({ landing: true, landingSince: 1_000 }, 2),
        effects: [],
    },
    {
        name: "a release with a land still queued keeps the card landing",
        from: idle({ landing: true, landingSince: 1_000 }, 2),
        event: { kind: "land-released" },
        to: idle({ landing: true, landingSince: 1_000 }, 1),
        effects: [],
    },
    {
        name: "the last release hides the lease and its clock",
        from: idle({ landing: true, landingSince: 1_000 }, 1),
        event: { kind: "land-released" },
        to: idle({}, 0),
        effects: BROADCAST,
    },
    { name: "a rewind claims an idle conversation", from: idle(), event: { kind: "rewind-leased" }, to: rewinding(), effects: [], reply: true },
    { name: "a rewind is refused under a live turn", from: running(), event: { kind: "rewind-leased" }, to: running(), effects: [], reply: false },
    { name: "a rewind under a rewind is refused", from: rewinding(), event: { kind: "rewind-leased" }, to: rewinding(), effects: [], reply: false },
    { name: "a rewind's release frees the conversation", from: rewinding(), event: { kind: "rewind-released" }, to: idleConversation(), effects: [] },
    {
        name: "a cleared session drops the live turn's pending id and the entry's",
        from: running({}, { sessionId: "s-1" }),
        event: { kind: "session-cleared" },
        entry: ENTRY,
        to: running(),
        effects: [{ kind: "session-dropped" }, { kind: "persist" }, { kind: "broadcast" }],
    },
    {
        name: "a cleared session on no entry changes nothing",
        from: running({}, { sessionId: "s-1" }),
        event: { kind: "session-cleared" },
        to: running({}, { sessionId: "s-1" }),
        effects: [],
    },
    {
        name: "a message joining the queue is written onto the entry and shown",
        from: idle(),
        event: { kind: "queue-joined", item: QUEUED },
        to: { ...idle(), queue: WAITING },
        effects: [{ kind: "queue-written", queue: WAITING }, { kind: "persist" }, { kind: "broadcast" }],
    },
    {
        name: "a stop holds what waits, for everyone, and writes the hold onto the entry",
        from: { ...running(), queue: WAITING },
        event: { kind: "stop", ending: "stopped" },
        to: { ...running({ stopping: "stopped" }), queue: hold(WAITING, "stopped") },
        effects: [{ kind: "queue-written", queue: hold(WAITING, "stopped") }, { kind: "persist" }, { kind: "broadcast" }],
    },
    {
        name: "words a stop called back go to the head of the queue, held as the stop holds what waits behind them",
        from: { ...idle(), queue: joined(NO_QUEUE, LATER) },
        event: { kind: "queue-returned", items: [QUEUED], hold: "stopped" },
        to: { ...idle(), queue: returned(joined(NO_QUEUE, LATER), [QUEUED], "stopped") },
        effects: [{ kind: "queue-written", queue: returned(joined(NO_QUEUE, LATER), [QUEUED], "stopped") }, { kind: "persist" }, { kind: "broadcast" }],
    },
    {
        name: "a stop leaves a scheduled send booked: it goes at its time, not never",
        from: { ...running(), queue: BOOKED },
        event: { kind: "stop", ending: "stopped" },
        to: { ...running({ stopping: "stopped" }), queue: BOOKED },
        effects: [{ kind: "broadcast" }],
    },
    {
        name: "a stop holds the message waiting unbooked and leaves the booked one beside it on its time",
        from: { ...running(), queue: MIXED },
        event: { kind: "stop", ending: "stopped" },
        to: { ...running({ stopping: "stopped" }), queue: hold(MIXED, "stopped") },
        effects: [{ kind: "queue-written", queue: hold(MIXED, "stopped") }, { kind: "persist" }, { kind: "broadcast" }],
    },
    {
        name: "a re-time naming a message that no longer waits changes nothing, and says so",
        from: { ...idle(), queue: MIXED },
        event: { kind: "queue-rescheduled", booking: { until: 95_000 }, ids: ["m-2", "m-gone"] },
        to: { ...idle(), queue: MIXED },
        effects: [],
        reply: false,
    },
    {
        name: "a re-time naming one message books that one, and the other keeps its own",
        from: { ...idle(), queue: MIXED },
        event: { kind: "queue-rescheduled", booking: { until: 95_000 }, ids: ["m-1"] },
        to: { ...idle(), queue: rescheduled(MIXED, { until: 95_000 }, ["m-1"]) },
        effects: [{ kind: "queue-written", queue: rescheduled(MIXED, { until: 95_000 }, ["m-1"]) }, { kind: "persist" }, { kind: "broadcast" }],
        reply: true,
    },
    {
        name: "a release naming one booked message lets only that one go",
        from: { ...idle(), queue: MIXED },
        event: { kind: "queue-released", ids: ["m-2"] },
        to: { ...idle(), queue: released(MIXED, ["m-2"]) },
        effects: [{ kind: "queue-written", queue: released(MIXED, ["m-2"]) }, { kind: "persist" }, { kind: "broadcast" }],
    },
    {
        name: "a begin that opens a new entry writes onto it what already waits: a message sent while the first turn started",
        from: idleConversation(WAITING),
        event: { kind: "begin", turn: OPENING },
        to: {
            ...idleConversation(WAITING),
            phase: { kind: "running", startedAt: NOW, parked: [], stopping: undefined },
            turn: { ...freshRuntime(), lastAt: NOW, endingBefore: { kind: "idle" }, promptToFile: OPENING.prompt },
        },
        effects: [
            { kind: "entry-opened", turn: OPENING },
            { kind: "queue-written", queue: WAITING },
            { kind: "conversation-prompt", prompt: OPENING.prompt },
            { kind: "broadcast" },
            { kind: "persist" },
        ],
        reply: "begun",
    },
    {
        name: "a rewording made against an older copy changes nothing, and says it was stale",
        from: { ...idle(), queue: WAITING },
        event: { kind: "queue-edited", id: "m-1", revision: 0, text: "and the tests" },
        to: { ...idle(), queue: WAITING },
        effects: [],
        reply: "stale",
    },
    {
        name: "begin takes a live keep-warm hold into the turn, where its first cache reading names it",
        from: { ...idle(), keepWarm: { since: 1_000, until: 90_000, refreshes: 3, readTokens: 250_000 } },
        event: { kind: "begin", turn: OPENING },
        entry: ENTRY,
        to: {
            ...idleConversation(),
            phase: { kind: "running", startedAt: NOW, parked: [], stopping: undefined },
            turn: { ...freshRuntime(), lastAt: NOW, endingBefore: { kind: "idle" }, entryBefore: standing(ENTRY), promptToFile: OPENING.prompt, keptWarm: { forMs: NOW - 1_000, refreshes: 3 } },
        },
        effects: [
            { kind: "entry-opened", turn: OPENING },
            { kind: "conversation-prompt", prompt: OPENING.prompt },
            { kind: "broadcast" },
            { kind: "persist" },
        ],
        reply: "begun",
    },
    {
        name: "begin drops a hold that already ended, with no receipt to give",
        from: { ...idle(), keepWarm: { since: 1_000, until: 90_000, refreshes: 1, ended: { at: 2_000, reason: "allowance" } } },
        event: { kind: "begin", turn: OPENING },
        entry: ENTRY,
        to: {
            ...idleConversation(),
            phase: { kind: "running", startedAt: NOW, parked: [], stopping: undefined },
            turn: { ...freshRuntime(), lastAt: NOW, endingBefore: { kind: "idle" }, entryBefore: standing(ENTRY), promptToFile: OPENING.prompt },
        },
        effects: [
            { kind: "entry-opened", turn: OPENING },
            { kind: "conversation-prompt", prompt: OPENING.prompt },
            { kind: "broadcast" },
            { kind: "persist" },
        ],
        reply: "begun",
    },
    {
        name: "arming starts a hold now",
        from: idle(),
        event: { kind: "keep-warm-armed", until: 60_000 },
        to: { ...idle(), keepWarm: { since: NOW, until: 60_000, refreshes: 0 } },
        effects: BROADCAST,
    },
    {
        name: "re-arming a live hold moves its deadline and keeps its start and its count",
        from: { ...idle(), keepWarm: { since: 1_000, until: 60_000, refreshes: 2, readTokens: 9 } },
        event: { kind: "keep-warm-armed", until: 80_000 },
        to: { ...idle(), keepWarm: { since: 1_000, until: 80_000, refreshes: 2, readTokens: 9 } },
        effects: BROADCAST,
    },
    {
        name: "re-arming an ended hold starts over",
        from: { ...idle(), keepWarm: { since: 1_000, until: 60_000, refreshes: 2, ended: { at: 3_000, reason: "cold" } } },
        event: { kind: "keep-warm-armed", until: 80_000 },
        to: { ...idle(), keepWarm: { since: NOW, until: 80_000, refreshes: 0 } },
        effects: BROADCAST,
    },
    {
        name: "a refresh restarts the cache's clock and counts itself on the hold",
        from: { ...idle({ promptCache: { at: 1_000, ttlMs: 3_600_000 } }), keepWarm: { since: 1_000, until: 90_000, refreshes: 0 } },
        event: { kind: "keep-warm-refreshed", at: 4_000, ttlMs: 3_600_000, readTokens: 240_000 },
        to: { ...idle({ promptCache: { at: 4_000, ttlMs: 3_600_000 } }), keepWarm: { since: 1_000, until: 90_000, refreshes: 1, readTokens: 240_000 } },
        effects: BROADCAST,
    },
    {
        name: "a refresh that lands after a turn took the hold writes nothing",
        from: running(),
        event: { kind: "keep-warm-refreshed", at: 4_000, ttlMs: 3_600_000, readTokens: 240_000 },
        to: running(),
        effects: [],
    },
    {
        name: "an ending is recorded once, with its reason and specifics",
        from: { ...idle(), keepWarm: { since: 1_000, until: 90_000, refreshes: 2 } },
        event: { kind: "keep-warm-ended", reason: "changed", detail: "version" },
        to: { ...idle(), keepWarm: { since: 1_000, until: 90_000, refreshes: 2, ended: { at: NOW, reason: "changed", detail: "version" } } },
        effects: BROADCAST,
    },
    {
        name: "a second ending leaves the first standing",
        from: { ...idle(), keepWarm: { since: 1_000, until: 90_000, refreshes: 2, ended: { at: 3_000, reason: "cold" } } },
        event: { kind: "keep-warm-ended", reason: "failed" },
        to: { ...idle(), keepWarm: { since: 1_000, until: 90_000, refreshes: 2, ended: { at: 3_000, reason: "cold" } } },
        effects: [],
    },
    {
        name: "an ending with no reason is a person's stop, and clears the hold for every card",
        from: { ...idle(), keepWarm: { since: 1_000, until: 90_000, refreshes: 2 } },
        event: { kind: "keep-warm-ended" },
        to: idle(),
        effects: BROADCAST,
    },
    {
        name: "a person's stop clears an ended hold too",
        from: { ...idle(), keepWarm: { since: 1_000, until: 90_000, refreshes: 2, ended: { at: 3_000, reason: "cold" } } },
        event: { kind: "keep-warm-ended" },
        to: idle(),
        effects: BROADCAST,
    },
    {
        name: "a turn that left a cache it can keep says so to every card, once",
        from: idle(),
        event: { kind: "keepable-noted", keepable: { budget: 9 } },
        to: idle({ keepable: { budget: 9 } }),
        effects: BROADCAST,
    },
    {
        name: "the same keepable noted again changes nothing",
        from: idle({ keepable: { budget: 9 } }),
        event: { kind: "keepable-noted", keepable: { budget: 9 } },
        to: idle({ keepable: { budget: 9 } }),
        effects: [],
    },
];

describe("decide", () => {
    test.each(rows.map((row) => [row.name, row] as const))("%s", (_name, row) => {
        const decision = decide<ConversationEvent>(row.from, row.event, NOW, row.entry);
        expect(decision.state).toStrictEqual(row.to);
        expect(decision.effects).toStrictEqual(row.effects);
        expect(decision.reply as unknown).toStrictEqual(row.reply);
    });
});

// The settle is the one event whose effects carry the turn's whole measure, so its flush is spelled out per ending.
describe("the settle", () => {
    const books = {
        sessionId: "s-1",
        usage: { costUsd: 0.5, inputTokens: 10, outputTokens: 3, toolUses: 2, subagents: 1 },
        checklist: [{ content: "a", status: "pending" as const }],
        proof: PROOF,
        reach: REACH,
        review: { source: "claude" as const, findings: 3, open: 2 },
    };
    // A turn that reported no fill flushes the pair empty, and the entry keeps its last reading (agents-registry.ts).
    const NO_FILL = { contextTokens: undefined, contextWindow: undefined };
    const flushOf = (decision: ReturnType<typeof decide>): SettleFlush | undefined => {
        const settled = decision.effects.find((effect) => effect.kind === "entry-settled");
        return settled?.kind === "entry-settled" ? settled.flush : undefined;
    };

    test("a clean turn goes idle, hands its books to the entry and zeroes them, keeping what the card still shows", () => {
        const decision = decide(running({}, { ...books, answeredAt: 1_500, activity: { tool: "Edit" }, landing: true }), { kind: "settle" }, NOW, ENTRY);
        expect(decision.state).toStrictEqual({ ...idle({ lastAt: 1_000, answeredAt: 1_500, checklist: books.checklist, activity: { tool: "Edit" }, landing: true }) });
        expect(flushOf(decision)).toStrictEqual({ ranTurn: true, answeredAt: 1_500, stopped: undefined, ending: "clean", failure: undefined, ...books, context: NO_FILL });
        expect(decision.effects.map((effect) => effect.kind)).toEqual(["entry-settled", "persist", "reprobe", "broadcast"]);
    });

    test("a stopped turn is cut short, and says which ending it chose", () => {
        const decision = decide(running({ stopping: "stopped" }), { kind: "settle" }, NOW, ENTRY);
        expect(flushOf(decision)).toMatchObject({ ranTurn: true, stopped: "stopped", ending: "cut" });
    });

    test("a turn called back unsent hands back what its begin found, and forgets the ending it set aside", () => {
        const before = standing(SESSIONED);
        const decision = decide(running({ stopping: "unsent" }, { entryBefore: before, endingBefore: { kind: "idle" } }), { kind: "settle" }, NOW, ENTRY);
        expect(flushOf(decision)).toMatchObject({ stopped: "unsent", before });
        expect(decision.state.turn).toMatchObject({ entryBefore: undefined, endingBefore: undefined });
        // Any other ending keeps no copy of the entry.
        expect(flushOf(decide(running({ stopping: "stopped" }, { entryBefore: before }), { kind: "settle" }, NOW, ENTRY))).not.toHaveProperty("before");
    });

    test("a failed turn is cut short, and carries its failure", () => {
        const failure = { kind: "failed", failure: "died" } as const;
        const decision = decide(running({}, { failure }), { kind: "settle" }, NOW, ENTRY);
        expect(flushOf(decision)).toMatchObject({ ranTurn: true, ending: "cut", failure });
        expect(decision.state.turn.failure).toBeUndefined();
    });

    test("a settle with no turn under it (a manual land) counts none and learns nothing", () => {
        const decision = decide(idle({ resuming: true }), { kind: "settle" }, NOW, ENTRY);
        expect(flushOf(decision)).toStrictEqual({
            ranTurn: false,
            answeredAt: undefined,
            stopped: undefined,
            ending: "none",
            failure: undefined,
            usage: NO_USAGE,
            sessionId: undefined,
            checklist: undefined,
            proof: undefined,
            reach: undefined,
            review: undefined,
            context: NO_FILL,
        });
        expect(decision.state).toStrictEqual(idle({ resuming: true }));
    });

    test("a settle with no turn under it (a land by hand) drops a spent allowance's unfired hold, and writes that down", () => {
        const held = decide(idle(), { kind: "turn-held", held: { input: { conversationId: "c1", prompt: "go" }, reason: "limit", ran: true } }, NOW, ENTRY).state;
        expect(held.resume.held).toMatchObject({ reason: "limit", fired: false });
        const decision = decide(held, { kind: "settle" }, NOW, ENTRY);
        expect(decision.state.resume.held).toBeUndefined();
        expect(decision.effects).toContainEqual({ kind: "hold-written", hold: undefined });
        expect(flushOf(decision)?.ranTurn).toBe(false);
    });

    test("a settle with no turn under it leaves a hold that already fired, and a turn's settle leaves an unfired one", () => {
        const held = decide(idle(), { kind: "turn-held", held: { input: { conversationId: "c1", prompt: "go" }, reason: "limit", ran: true } }, NOW, ENTRY).state;
        const fired = { ...held, resume: { ...held.resume, held: held.resume.held && { ...held.resume.held, fired: true } } };
        expect(decide(fired, { kind: "settle" }, NOW, ENTRY).state.resume.held?.fired).toBe(true);
        const live = { ...held, phase: running().phase };
        expect(decide(live, { kind: "settle" }, NOW, ENTRY).state.resume.held).toBe(held.resume.held);
    });

    test("a settle with no turn under it can keep the ending, and a turn's settle says how it ended whoever asked", () => {
        expect(flushOf(decide(idle(), { kind: "settle", keepsEnding: true }, NOW, ENTRY))).toMatchObject({ ranTurn: false, ending: "none", keepsEnding: true });
        expect(flushOf(decide(idle(), { kind: "settle" }, NOW, ENTRY))).not.toHaveProperty("keepsEnding");
        expect(flushOf(decide(running(), { kind: "settle", keepsEnding: true }, NOW, ENTRY))).not.toHaveProperty("keepsEnding");
    });

    test("a settle with no turn under it carries no answer, whatever the last turn's runtime still holds", () => {
        const decision = decide(idle({ answeredAt: 500 }), { kind: "settle" }, NOW, ENTRY);
        expect(flushOf(decision)?.answeredAt).toBeUndefined();
    });

    test("only the provider's frames date the answer: a failure or a person's reply to a card leaves it", () => {
        const answered = decide(running({}, { answeredAt: 500 }), { kind: "frame", frame: { kind: "delta", text: "hi" } }, NOW, ENTRY);
        expect(answered.state.turn.answeredAt).toBe(NOW);
        const failed = decide(running({}, { answeredAt: 500 }), { kind: "frame", frame: { kind: "error", message: "limit" } }, NOW, ENTRY);
        expect(failed.state.turn.answeredAt).toBe(500);
        expect(failed.state.turn.lastAt).toBe(NOW);
    });

    test("a settle under a rewind leaves the rewind holding the conversation", () => {
        expect(decide(rewinding(), { kind: "settle" }, NOW, ENTRY).state.phase).toStrictEqual({ kind: "rewinding" });
    });

    test("a settled turn's conversation waits for the run that carried it, and one no run carries is free at once", () => {
        expect(decide(carried(), { kind: "settle" }, NOW, ENTRY).state.phase).toStrictEqual({ kind: "closing", run: "run-1" });
        expect(decide(running(), { kind: "settle" }, NOW, ENTRY).state.phase).toStrictEqual({ kind: "idle" });
        // A land by hand settles beside a turn still starting, whose claim is not its to give back.
        expect(decide(starting(), { kind: "settle" }, NOW, ENTRY).state.phase).toStrictEqual({ kind: "starting", run: "run-1" });
    });

    test("a turn begun on a claimed run carries it, and starts unwatched", () => {
        const { state, reply } = decide({ ...starting(), steered: true }, { kind: "begin", turn: OPENING }, NOW, ENTRY);
        expect(reply).toBe("begun");
        expect(state.phase).toMatchObject({ kind: "running", run: "run-1" });
        expect(state.steered).toBe(false);
    });

    test("a settle for a conversation whose entry is gone writes nothing and keeps the books", () => {
        const decision = decide(running({}, books), { kind: "settle" }, NOW, undefined);
        expect(decision.state).toStrictEqual(idle({ lastAt: 1_000, ...books }));
        expect(decision.effects).toStrictEqual([{ kind: "reprobe" }, { kind: "broadcast" }]);
    });
});

describe("handoff-chosen", () => {
    const OFFER = { suggested: "trim", basis: "size", carry: { tokens: 400_000 }, trim: { tokens: 100_000, cleared: 120 } } as const;
    const holding = (handoff?: typeof OFFER): ConversationState =>
        decide(idle(), { kind: "turn-held", held: { input: { conversationId: "c1", prompt: "go" }, reason: "limit", ran: true, ...(handoff === undefined ? {} : { handoff }) } }, NOW, ENTRY)
            .state;
    // Another wall's hold, which carries no offer at all (turn-resume.ts HeldTurn).
    const outage = (): ConversationState =>
        decide(idle(), { kind: "turn-held", held: { input: { conversationId: "c1", prompt: "go" }, reason: "outage", ran: true } }, NOW, ENTRY).state;

    test("records a person's pick on the held turn, and writes the hold so a restart keeps it", () => {
        const decision = decide(holding(OFFER), { kind: "handoff-chosen", handoff: "carry" }, NOW, ENTRY);
        expect(decision.reply).toBe(true);
        expect(decision.state.resume.held?.handoff).toStrictEqual({ ...OFFER, chosen: "carry" });
        expect(decision.effects).toContainEqual({ kind: "broadcast" });
        expect(decision.effects.find((effect) => effect.kind === "hold-written")).toMatchObject({ hold: { handoff: { chosen: "carry" } } });
    });

    test("refuses a way the offer does not have, a hold with no offer, and another wall's hold", () => {
        expect(decide(holding(OFFER), { kind: "handoff-chosen", handoff: "summary" }, NOW, ENTRY).reply).toBe(false);
        expect(decide(holding(), { kind: "handoff-chosen", handoff: "trim" }, NOW, ENTRY).reply).toBe(false);
        expect(decide(outage(), { kind: "handoff-chosen", handoff: "trim" }, NOW, ENTRY).reply).toBe(false);
        expect(decide(idle(), { kind: "handoff-chosen", handoff: "trim" }, NOW, ENTRY).reply).toBe(false);
    });
});

// A review is counted as its frame arrives and filed by the settle; the findings themselves stay in the transcript.
describe("a review frame", () => {
    const review = (id: string, outcomes: readonly (undefined | "fixed")[]) =>
        ({
            kind: "review",
            review: { id, source: "codex", findings: outcomes.map((outcome, index) => ({ file: `a${index}.ts`, summary: "s", ...opt("outcome", outcome) })) },
        }) as const;

    test("counts its findings and the ones still open, the latest report winning", () => {
        const first = decide(running(), { kind: "frame", frame: review("r1", [undefined, undefined, undefined]) }, NOW, ENTRY);
        expect(first.state.turn.review).toStrictEqual({ source: "codex", findings: 3, open: 3 });
        const again = decide(first.state, { kind: "frame", frame: review("r1", ["fixed", undefined, "fixed"]) }, NOW, ENTRY);
        expect(again.state.turn.review).toStrictEqual({ source: "codex", findings: 3, open: 1 });
        expect(again.effects).toStrictEqual([]);
    });

    test("is handed to the entry by the settle and spent with the turn", () => {
        const counted = decide(running(), { kind: "frame", frame: review("r1", [undefined]) }, NOW, ENTRY);
        const settled = decide(counted.state, { kind: "settle" }, NOW, ENTRY);
        const flush = settled.effects.find((effect) => effect.kind === "entry-settled");
        expect(flush?.kind === "entry-settled" ? flush.flush.review : "missing").toStrictEqual({ source: "codex", findings: 1, open: 1 });
        expect(settled.state.turn.review).toBeUndefined();
    });
});

// How many turns in a row ended on one failure before the provider answered: what lets the chat stop offering a press
// that would only fail the same way (AgentSummary.failureRepeats).
describe("how many turns in a row ended on one failure", () => {
    type Failed = Extract<Ending, { kind: "failed" }>;

    const BWRAP = (fd: number): Failed => ({
        kind: "failed",
        failure: `namespace setup exited 1: bwrap: Can't make overlay mount on (null) with options upperdir=/proc/self/fd/${String(fd)},workdir=/proc/self/fd/${String(fd + 3)}: Invalid argument`,
    });
    const UNANSWERED = { ranTurn: true, answeredAt: undefined };

    it("the same failure again, with nothing answered, counts up from one", () => {
        const first = repeatedFailure({ kind: "idle" }, BWRAP(6), UNANSWERED);
        expect(first).toEqual({ ...BWRAP(6), repeats: 1 });
        // The second time bwrap opened other descriptors: the same failure all the same.
        const second = repeatedFailure(first, BWRAP(7), UNANSWERED);
        expect(second).toEqual({ ...BWRAP(7), repeats: 2 });
        expect(repeatedFailure(second, BWRAP(6), UNANSWERED)).toEqual({ ...BWRAP(6), repeats: 3 });
    });

    it("another failure starts the count over, and one the provider answered counts nothing", () => {
        const before: Failed = { ...BWRAP(6), repeats: 4 };
        expect(repeatedFailure(before, { kind: "failed", failure: "the runtime died" }, UNANSWERED)).toEqual({ kind: "failed", failure: "the runtime died", repeats: 1 });
        expect(repeatedFailure(before, { ...BWRAP(6), code: "workspace-broken" }, UNANSWERED)).toEqual({ ...BWRAP(6), code: "workspace-broken", repeats: 1 });
        // The provider answered this time: a retry may get past it, so nothing is counted.
        expect(repeatedFailure(before, BWRAP(6), { ranTurn: true, answeredAt: 1_800_000_000_000 })).toEqual(BWRAP(6));
        // After an answered failure, the next unanswered one starts at one.
        expect(repeatedFailure(BWRAP(6), BWRAP(7), UNANSWERED)).toEqual({ ...BWRAP(7), repeats: 1 });
    });

    it("a spent allowance and a settle with no turn are no repeats", () => {
        const limited: FailedEnding = { kind: "limited", failure: "spent", held: false };
        expect(repeatedFailure({ ...BWRAP(6), repeats: 2 }, limited, UNANSWERED)).toEqual(limited);
        expect(repeatedFailure({ ...BWRAP(6), repeats: 2 }, BWRAP(6), { ranTurn: false, answeredAt: undefined })).toEqual(BWRAP(6));
    });
});

/* WHAT THE RESUME PASS READ ABOUT A HELD TURN (held-verdict.ts) rides on the hold in memory only: every window hears it,
   since the card's `next` is derived from it, but the entry's stored hold is unchanged by it, so nothing is written. */
describe("a spent allowance's hold read again by the pass", () => {
    const held = { input: { conversationId: "c1", prompt: "go" }, reason: "limit", ran: true, reopensAt: 100, recordedAt: 1_000, fired: false, tries: 0 } as const;
    const holding: ConversationState = { ...idleConversation(), resume: { held, authFiring: false, stopTries: 0 } };
    type HeldRead = Extract<ConversationEvent, { kind: "held-read" }>;
    const readOf = (judged: HeldRead["judged"], reading: HeldRead["reading"]): HeldRead => ({ kind: "held-read", judged, reading });

    it("is told to every window and written nowhere", () => {
        const decision = decide(holding, readOf(held, { at: 160_000, reopensAt: 100 }), NOW, ENTRY);
        expect(decision.state.resume.held).toMatchObject({ reading: { at: 160_000, reopensAt: 100 } });
        expect(decision.effects).toStrictEqual(BROADCAST);
        expect(decision.reply).toBe(true);
    });

    it("leaves the very record it was on where the reading has not moved, and takes nothing for a record since replaced", () => {
        const read = decide(holding, readOf(held, { at: 160_000, reopensAt: 100 }), NOW, ENTRY).state;
        const again = decide(read, readOf(read.resume.held ?? held, { at: 160_000, reopensAt: 100 }), NOW, ENTRY);
        expect(again.state.resume.held).toBe(read.resume.held);
        expect(again.effects).toStrictEqual([]);
        const stale = decide(read, readOf(held, {}), NOW, ENTRY);
        expect(stale.state).toBe(read);
        expect(stale.reply).toBe(false);
    });
});

// Which frames are the provider answering: what dates the card and lets the same failure count as a repeat.


// What every turn streams on its own, before and after whatever the model does.
const SANDBOX_FRAMES: readonly AgentEvent[] = [
    { kind: "worktree", branch: "agent/c1", base: "main" },
    { kind: "checkpoint", id: "snap-1", index: 1 },
    { kind: "preamble", notes: [{ title: "Repo sync", text: "main moved" }] },
    { kind: "session", sessionId: "s-1" },
    { kind: "done" },
];

// One turn that fails before the model says a word, as the actor hears it: the sandbox's frames, the error, `done`.
const failedTurn = (message: string): SettleFlush => {
    const frames: readonly AgentEvent[] = [...SANDBOX_FRAMES.slice(0, 4), { kind: "error", message }, { kind: "done" }];
    const state = frames.reduce((current, event) => decide(current, frame(event), 2_000, ENTRY).state, running());
    const settled = decide(state, { kind: "settle" }, 3_000, ENTRY).effects.find((effect) => effect.kind === "entry-settled");
    if (settled?.kind !== "entry-settled") {
        throw new Error("the turn did not settle");
    }
    return settled.flush;
};

describe("whether a frame is the provider answering", () => {
    it.each(SANDBOX_FRAMES.map((event) => [event.kind, event] as const))("the sandbox's own %s is not", (_kind, event) => {
        expect(answers(running(), event)).toBe(false);
    });

    const MODEL_FRAMES: readonly (readonly [string, AgentEvent])[] = [
        ["words", { kind: "delta", text: "hi" }],
        ["thinking", { kind: "thinking", text: "hmm" }],
        ["a tool call", { kind: "tool_call", id: "t", name: "Edit", category: "edit", status: "in_progress" }],
    ];
    it.each(MODEL_FRAMES)("%s are", (_what, event) => {
        expect(answers(running(), event)).toBe(true);
    });

    it("nothing answers with no turn live", () => {
        expect(answers(idleConversation(), { kind: "delta", text: "late" })).toBe(false);
    });
});

describe("a turn that answered and then got an advisory", () => {
    it("settles clean, with no failure for the record to file", () => {
        const frames: readonly AgentEvent[] = [
            ...SANDBOX_FRAMES.slice(0, 4),
            { kind: "delta", text: "Recorded 8/8." },
            { kind: "error", code: "codex-advisory", message: "Codex couldn't save diagnostic logs to its local database." },
            { kind: "done" },
        ];
        const state = frames.reduce((current, event) => decide(current, frame(event), 2_000, ENTRY).state, running());
        const settled = decide(state, { kind: "settle" }, 3_000, ENTRY).effects.find((effect) => effect.kind === "entry-settled");
        expect(settled).toMatchObject({ kind: "entry-settled", flush: { ending: "clean", failure: undefined } });
    });
});

describe("a failure the model never answered, hit again", () => {
    it("settles unanswered, so the same wall counts up and the chat can stop offering Continue", () => {
        const first = failedTurn("Provider refused 8 requests (HTTP 502).");
        expect(first.answeredAt).toBeUndefined();
        expect(first.failure).toMatchObject({ kind: "failed" });
        const once: Ending = first.failure === undefined ? { kind: "idle" } : repeatedFailure({ kind: "idle" }, first.failure, first);
        expect(once).toMatchObject({ kind: "failed", repeats: 1 });
        const second = failedTurn("Provider refused 8 requests (HTTP 502).");
        expect(second.failure === undefined ? undefined : repeatedFailure(once, second.failure, second)).toMatchObject({ kind: "failed", repeats: 2 });
    });

    it("a refusal at the door is no repeat: it ran nothing, and its own card says what to do", () => {
        const flush = failedTurn("Not enough memory free to start this turn.");
        const refusal = { kind: "failed", code: "sandbox-memory-low", failure: "Not enough memory free to start this turn." } as const;
        expect(repeatedFailure({ ...refusal, repeats: 1 }, refusal, flush)).toStrictEqual(refusal);
    });

    it("an answer before the failure still counts nothing", () => {
        const frames: readonly AgentEvent[] = [{ kind: "checkpoint", id: "snap-1" }, { kind: "delta", text: "On it." }, { kind: "error", message: "the runtime died" }, { kind: "done" }];
        const state = frames.reduce((current, event) => decide(current, frame(event), 2_000, ENTRY).state, running());
        expect(state.turn.answeredAt).toBe(2_000);
    });
});
