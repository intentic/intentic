import { STATE_DIR } from "@intentic/constants";
import { type AgentErrorCode, AgentErrorCodeSchema, type AgentEvent } from "../events/agent-events.js";
import { type TranscriptPatch, type TranscriptRow, TranscriptRowSchema, type TranscriptTool, type TurnNote } from "../events/transcript.js";
import { sandboxNoticeOf } from "../events/sandbox-notice.js";
import { watchWakePrompt } from "../events/watch-wake.js";
import { LAND_CONFLICT_OPENING } from "../events/land-conflict.js";
import { RESUME_NOTES,resumeDisclosure,resumeNoticeRow } from "../events/resume.js";
import { childReportPrompt, peerMessagePrompt } from "../events/agent-words.js";
import { applyTranscriptPatch, foldTurn, mapTool, TranscriptFold, userRow } from "./transcript-fold.js";
import { transcriptIncidents } from "../events/refusal-incidents.js";
import { asSandboxWords, sandboxTaskPrompt } from "../events/arrivals/sandbox-words.js";
import { accountMovedRow } from "./notice-rows.js";

// Epoch ms stamped on the opening user row's sentAt.
const SENT_AT = 1_767_225_600_000;
const openingOf = (prompt: string): TranscriptRow[] => [userRow(prompt, SENT_AT, [])];
const foldOf = (prompt: string, events: readonly AgentEvent[]): TranscriptRow[] => foldTurn(openingOf(prompt), events);
// What an armed credential renewal's row promises.
const RENEWING_TEXT = "Renewing the credential; the turn continues by itself.";
// The same row as a code, which an app words in its reader's language (sandbox-notice.ts).
const RENEWING_CODE = { code: "renewing", params: { message: "Token refused.", error: "claude-token-refused" } };

// The one fold every window and the stored record draw from; pins what a live, reopened and stored chat all show.
describe("foldTurn", () => {
    it("retires a prose bubble at text_end so the calls it introduced land beneath it", () => {
        const events: AgentEvent[] = [
            { kind: "delta", text: "I'll look" },
            { kind: "text_end" },
            { kind: "tool_call", id: "t1", name: "Read", category: "read", status: "in_progress" },
            { kind: "delta", text: "found it" },
            { kind: "text_end" },
            { kind: "delta", text: "and here's why" },
        ];
        expect(foldOf("look", events).slice(1)).toEqual([
            { role: "assistant", text: "I'll look" },
            { role: "assistant", text: "found it", tools: [{ id: "t1", name: "Read", category: "read", status: "interrupted" }] },
            { role: "assistant", text: "and here's why" },
        ]);
    });

    it("writes a mid-turn steer down as a user row, with the answer to it beneath", () => {
        const events: AgentEvent[] = [
            { kind: "delta", text: "on it" },
            { kind: "text_end" },
            { kind: "steer", text: "and the tests", sentAt: SENT_AT + 1000, attachments: [`${STATE_DIR}/records/artifacts/attachments/u1/spec.md`] },
            { kind: "delta", text: "will do" },
        ];
        expect(foldOf("ship it", events).slice(1)).toEqual([
            { role: "assistant", text: "on it" },
            { role: "user", text: "and the tests", sentAt: SENT_AT + 1000, attachments: [".intentic/records/artifacts/attachments/u1/spec.md"] },
            { role: "assistant", text: "will do" },
        ]);
    });

    // The model gets a message between its requests, so the sentence it lands in was written without it: whole, above.
    it("keeps a sentence a steer lands in whole above it, and draws what the turn does next beneath", () => {
        const events: AgentEvent[] = [
            { kind: "delta", text: "You" },
            { kind: "steer", text: "I pushed", sentAt: SENT_AT + 1000 },
            { kind: "delta", text: "'ve picked the account." },
            { kind: "steer", text: "and deployed", sentAt: SENT_AT + 2000 },
            { kind: "delta", text: " Checking." },
            { kind: "text_end" },
            { kind: "tool_call", id: "t1", name: "Read", category: "read", status: "completed" },
            { kind: "delta", text: "Both seen" },
        ];
        expect(foldOf("deploy", events).slice(1)).toEqual([
            { role: "assistant", text: "You've picked the account. Checking." },
            { role: "user", text: "I pushed", sentAt: SENT_AT + 1000 },
            { role: "user", text: "and deployed", sentAt: SENT_AT + 2000 },
            { role: "assistant", text: "Both seen", tools: [{ id: "t1", name: "Read", category: "read", status: "completed" }] },
        ]);
    });

    it("keeps the thought a steer lands in with the reply it was for", () => {
        const events: AgentEvent[] = [
            { kind: "thinking", text: "The branch " },
            { kind: "steer", text: "I pushed", sentAt: SENT_AT + 1000 },
            { kind: "thinking", text: "is behind." },
            { kind: "delta", text: "Rebasing." },
            { kind: "text_end" },
            { kind: "delta", text: "Seen." },
        ];
        expect(foldOf("deploy", events).slice(1)).toEqual([
            { role: "assistant", text: "Rebasing.", thinking: "The branch is behind." },
            { role: "user", text: "I pushed", sentAt: SENT_AT + 1000 },
            { role: "assistant", text: "Seen." },
        ]);
    });

    it("draws what follows a steer sent while a call runs beneath it, the call's result still landing above", () => {
        const events: AgentEvent[] = [
            { kind: "tool_call", id: "t1", name: "Bash", category: "execute", status: "in_progress" },
            { kind: "steer", text: "I pushed", sentAt: SENT_AT + 1000 },
            { kind: "tool_call_update", id: "t1", status: "completed" },
            { kind: "delta", text: "Seen." },
        ];
        expect(foldOf("deploy", events).slice(1)).toEqual([
            { role: "assistant", text: "", tools: [{ id: "t1", name: "Bash", category: "execute", status: "completed" }] },
            { role: "user", text: "I pushed", sentAt: SENT_AT + 1000 },
            { role: "assistant", text: "Seen." },
        ]);
    });

    it("keeps both a cut sentence and the message under it when the turn is stopped there", () => {
        const events: AgentEvent[] = [
            { kind: "delta", text: "You've pi" },
            { kind: "steer", text: "stop", sentAt: SENT_AT + 1000 },
        ];
        expect(foldTurn(openingOf("deploy"), events, "stopped").slice(1)).toMatchObject([
            { role: "assistant", text: "You've pi" },
            { role: "user", text: "stop" },
            { role: "notice", text: "Stopped." },
        ]);
    });

    // The sandbox's composed words (a land's breakage sent back into the live turn) are not the owner's: the row says who
    // spoke them and what for, and a person's steer carries neither.
    it("writes the sandbox's steer down with its speaker and errand, and a person's with neither", () => {
        const events: AgentEvent[] = [
            { kind: "steer", text: "the land broke main", sentAt: SENT_AT + 1, voice: "sandbox", errand: "land-breakage" },
            { kind: "steer", text: "and the docs", sentAt: SENT_AT + 2 },
        ];
        expect(foldOf("ship it", events).slice(1)).toEqual([
            { role: "user", text: "the land broke main", sentAt: SENT_AT + 1, speaker: { kind: "sandbox" }, errand: "land-breakage" },
            { role: "user", text: "and the docs", sentAt: SENT_AT + 2 },
        ]);
    });

    // The composer's "Viewing" chip rides a steer as a pointer, so the row can say what "this" meant.
    it("keeps the file a person was looking at on their steer's row", () => {
        const events: AgentEvent[] = [{ kind: "steer", text: "fix this", sentAt: SENT_AT + 1, editorContext: { file: "src/app.ts", startLine: 3, endLine: 9 } }];
        expect(foldOf("ship it", events).slice(1)).toEqual([
            { role: "user", text: "fix this", sentAt: SENT_AT + 1, editorContext: { file: "src/app.ts", startLine: 3, endLine: 9 } },
        ]);
    });

    it("does not retire a bubble that has written no prose", () => {
        const events: AgentEvent[] = [
            { kind: "tool_call", id: "t1", name: "Read", category: "read", status: "completed" },
            { kind: "text_end" },
            { kind: "delta", text: "that's the file" },
        ];
        expect(foldOf("look", events).slice(1)).toEqual([
            { role: "assistant", text: "that's the file", tools: [{ id: "t1", name: "Read", category: "read", status: "completed" }] },
        ]);
    });

    it("settles a card from an update that lands turns after its call", () => {
        const events: AgentEvent[] = [
            { kind: "tool_call", id: "t1", name: "Bash", category: "execute", status: "in_progress", target: "pnpm test" },
            { kind: "text_end" },
            { kind: "delta", text: "meanwhile" },
            { kind: "tool_call_update", id: "t1", status: "failed", content: [{ type: "text", text: "1 failed" }] },
        ];
        expect(foldOf("test", events).flatMap((message) => message.tools ?? [])).toEqual([
            { id: "t1", name: "Bash", category: "execute", status: "failed", target: "pnpm test", content: [{ type: "text", text: "1 failed" }] },
        ]);
    });

    // Devin sends a call's arguments only on its updates; a card with nothing yet takes them, one that has its own keeps it.
    it("takes an update's input into a card that has neither target nor input, and only then", () => {
        const events: AgentEvent[] = [
            { kind: "tool_call", id: "t1", name: "Click", category: "other", status: "in_progress" },
            { kind: "tool_call", id: "t2", name: "Bash", category: "execute", status: "in_progress", target: "ls" },
            { kind: "tool_call_update", id: "t1", status: "completed", input: '{"ref":"e12"}' },
            { kind: "tool_call_update", id: "t2", status: "completed", input: '{"command":"ls -la"}' },
        ];
        const [click, bash] = foldOf("act", events).flatMap((message) => message.tools ?? []);
        expect(click?.input).toBe('{"ref":"e12"}');
        expect(bash).toMatchObject({ target: "ls" });
        expect(Object.keys(bash ?? {})).not.toContain("input");
    });

    // Claude Code over ACP opens every card empty and says what it runs an update later.
    it("takes what a late update says the call acts on, in place of raw input, and never over a target it opened with", () => {
        const events: AgentEvent[] = [
            { kind: "tool_call", id: "t1", name: "Bash", category: "execute", status: "in_progress" },
            { kind: "tool_call", id: "t2", name: "Bash", category: "execute", status: "in_progress", target: "ls" },
            { kind: "tool_call_update", id: "t1", input: '{"command":' },
            { kind: "tool_call_update", id: "t1", target: "docker ps", description: "List the containers" },
            { kind: "tool_call_update", id: "t2", target: "ls -la", description: "List everything" },
        ];
        const [late, opened] = foldOf("act", events).flatMap((message) => message.tools ?? []);
        expect(late).toMatchObject({ target: "docker ps", description: "List the containers" });
        expect(Object.keys(late ?? {})).not.toContain("input");
        expect(opened).toMatchObject({ target: "ls" });
        expect(Object.keys(opened ?? {})).not.toContain("description");
    });

    it("marks an unanswered call interrupted when the turn ends", () => {
        const events: AgentEvent[] = [{ kind: "tool_call", id: "t1", name: "Bash", category: "execute", status: "in_progress" }];
        expect(foldOf("run", events).at(-1)?.tools?.[0]?.status).toBe("interrupted");
    });

    it("nests a subagent's calls, thinking and live state under the card that spawned them", () => {
        const events: AgentEvent[] = [
            { kind: "delta", text: "delegating" },
            { kind: "tool_call", id: "task-1", name: "Agent", category: "other", status: "in_progress" },
            { kind: "subagent", id: "task-1", subagentKind: "subagent", agentType: "Explore", background: true },
            { kind: "delta", text: "inner voice", parentToolUseId: "task-1" },
            { kind: "thinking", text: "hmm", parentToolUseId: "task-1" },
            { kind: "tool_call", id: "t2", name: "Read", category: "read", status: "in_progress", parentToolUseId: "task-1" },
            { kind: "tool_call_update", id: "t2", status: "completed" },
            { kind: "subagent_update", id: "task-1", status: "completed", toolUses: 1 },
        ];
        expect(foldOf("delegate", events).at(-1)?.tools).toEqual([
            {
                id: "task-1",
                name: "Agent",
                category: "other",
                status: "interrupted",
                thinking: "hmm",
                children: [{ id: "t2", name: "Read", category: "read", status: "completed" }],
                subagent: { kind: "subagent", agentType: "Explore", background: true, status: "completed", toolUses: 1 },
            },
        ]);
    });

    // What a reader needs once nothing in memory remembers the subagent: the card the turn settles into keeps it.
    it("keeps where the runtime holds an in-process subagent's own record on its card", () => {
        const events: AgentEvent[] = [
            { kind: "tool_call", id: "task-1", name: "Agent", category: "other", status: "in_progress" },
            { kind: "subagent", id: "task-1", subagentKind: "subagent", agentType: "Explore" },
            { kind: "subagent_update", id: "task-1", sdk: { sessionId: "ses-1", agentId: "a1b2" } },
            { kind: "subagent_update", id: "task-1", status: "completed" },
        ];
        expect(foldOf("delegate", events).at(-1)?.tools?.[0]?.subagent).toEqual({
            kind: "subagent",
            agentType: "Explore",
            status: "completed",
            sdk: { sessionId: "ses-1", agentId: "a1b2" },
        });
    });

    // A spawned subagent is named by its own conversation, not the call that started it; the spawn answers with that
    // name, which is how its card is found, so it reads on its card exactly as an in-process one does.
    it("puts a spawned subagent on the card of the call whose result names it", () => {
        const events: AgentEvent[] = [
            { kind: "tool_call", id: "call-9", name: "mcp__subagents__spawn", category: "other", status: "in_progress" },
            { kind: "subagent", id: "sub-brave-otter", subagentKind: "spawned", agentType: "Codex", description: "Port the parser", provider: "codex", background: true },
            { kind: "subagent_update", id: "sub-brave-otter", status: "pending", summary: "Waiting for memory." },
            { kind: "tool_call_update", id: "call-9", status: "completed", content: [{ type: "text", text: '{"ok":true,"child":"sub-brave-otter"}' }] },
            { kind: "subagent_update", id: "sub-brave-otter", status: "running", toolUses: 3, lastTool: "Edit" },
        ];
        expect(foldOf("fan out", events).at(-1)?.tools).toEqual([
            {
                id: "call-9",
                name: "mcp__subagents__spawn",
                category: "other",
                status: "completed",
                content: [{ type: "text", text: '{"ok":true,"child":"sub-brave-otter"}' }],
                subagent: {
                    id: "sub-brave-otter",
                    kind: "spawned",
                    agentType: "Codex",
                    description: "Port the parser",
                    provider: "codex",
                    background: true,
                    status: "running",
                    summary: "Waiting for memory.",
                    toolUses: 3,
                    lastTool: "Edit",
                },
            },
        ]);
    });

    // The shell door prints the new id on its first line, so a runtime with no spawn tool of its own gets the same card.
    it("puts a subagent spawned from the shell on its command's card", () => {
        const events: AgentEvent[] = [
            { kind: "subagent", id: "sub-quiet-fox", subagentKind: "spawned", agentType: "Grok", description: "Draft the docs" },
            { kind: "tool_call", id: "b1", name: "Bash", category: "execute", status: "in_progress", target: "agents spawn --provider grok --model grok-4 'Draft the docs'" },
            { kind: "tool_call_update", id: "b1", status: "completed", content: [{ type: "text", text: "sub-quiet-fox\nStarted." }] },
            { kind: "subagent_update", id: "sub-quiet-fox", status: "completed", summary: "Drafted." },
        ];
        expect(foldOf("fan out", events).at(-1)?.tools?.[0]?.subagent).toEqual({
            id: "sub-quiet-fox",
            kind: "spawned",
            agentType: "Grok",
            description: "Draft the docs",
            status: "completed",
            summary: "Drafted.",
        });
    });

    // Parallel spawns answer in any order; each card takes the one its own result names, and a card holds one subagent.
    it("keeps each of several spawned subagents on its own card", () => {
        const events: AgentEvent[] = [
            { kind: "tool_call", id: "s1", name: "mcp__subagents__spawn", category: "other", status: "in_progress" },
            { kind: "tool_call", id: "s2", name: "mcp__subagents__spawn", category: "other", status: "in_progress" },
            { kind: "subagent", id: "sub-a", subagentKind: "spawned", description: "A" },
            { kind: "subagent", id: "sub-b", subagentKind: "spawned", description: "B" },
            { kind: "tool_call_update", id: "s2", status: "completed", content: [{ type: "text", text: '{"ok":true,"child":"sub-b"}' }] },
            { kind: "tool_call_update", id: "s1", status: "completed", content: [{ type: "text", text: '{"ok":true,"child":"sub-a"}' }] },
            { kind: "tool_call", id: "w1", name: "mcp__subagents__wait", category: "other", status: "in_progress" },
            { kind: "tool_call_update", id: "w1", status: "completed", content: [{ type: "text", text: '{"agent":{"id":"sub-a"},"also":"sub-b"}' }] },
        ];
        const tools = foldOf("fan out", events).at(-1)?.tools ?? [];
        expect(tools.map((tool) => [tool.id, tool.subagent?.id, tool.subagent?.description])).toEqual([
            ["s1", "sub-a", "A"],
            ["s2", "sub-b", "B"],
            ["w1", undefined, undefined],
        ]);
    });

    // An in-process subagent heard a beat before its call still lands on that call, under the call's own id.
    it("holds a subagent heard before its card until the card appears", () => {
        const events: AgentEvent[] = [
            { kind: "subagent", id: "task-2", subagentKind: "subagent", agentType: "Explore" },
            { kind: "tool_call", id: "task-2", name: "Agent", category: "other", status: "in_progress" },
        ];
        expect(foldOf("delegate", events).at(-1)?.tools?.[0]?.subagent).toEqual({ kind: "subagent", agentType: "Explore", status: "running" });
    });

    // Live, the card's claim goes out as the patch of the result that made it, so a watching window draws the same card.
    it("sends a spawned subagent's placement as the claiming card's own patch", () => {
        const fold = new TranscriptFold(openingOf("fan out"));
        fold.apply({ kind: "tool_call", id: "call-9", name: "mcp__subagents__spawn", category: "other", status: "in_progress" });
        expect(fold.apply({ kind: "subagent", id: "sub-x", subagentKind: "spawned", description: "Port" })).toEqual([]);
        const [patch] = fold.apply({ kind: "tool_call_update", id: "call-9", status: "completed", content: [{ type: "text", text: "sub-x" }] });
        expect(patch).toEqual({
            op: "tool",
            index: 1,
            tool: {
                id: "call-9",
                name: "mcp__subagents__spawn",
                category: "other",
                status: "completed",
                content: [{ type: "text", text: "sub-x" }],
                subagent: { id: "sub-x", kind: "spawned", description: "Port", status: "running" },
            },
        });
        expect(fold.apply({ kind: "subagent_update", id: "sub-x", status: "blocked", summary: "Which port?" })).toEqual([
            {
                op: "tool",
                index: 1,
                tool: expect.objectContaining({ subagent: { id: "sub-x", kind: "spawned", description: "Port", status: "blocked", summary: "Which port?" } }),
            },
        ]);
    });

    it("drops a subagent's frames when the card that spawned them is absent", () => {
        const events: AgentEvent[] = [
            { kind: "delta", text: "delegating" },
            { kind: "tool_call", id: "t2", name: "Read", category: "read", status: "completed", parentToolUseId: "task-1" },
        ];
        expect(foldOf("delegate", events).slice(1)).toEqual([{ role: "assistant", text: "delegating" }]);
    });

    it("records the thinking a turn showed", () => {
        const events: AgentEvent[] = [
            { kind: "thinking", text: "hm, " },
            { kind: "thinking", text: "maybe" },
            { kind: "delta", text: "yes" },
        ];
        expect(foldOf("think", events).at(-1)).toEqual({ role: "assistant", text: "yes", thinking: "hm, maybe" });
    });

    it("records the task checklist a turn maintained", () => {
        const events: AgentEvent[] = [
            { kind: "delta", text: "planning" },
            { kind: "text_end" },
            {
                kind: "todos",
                items: [
                    { content: "step 1", status: "completed" },
                    { content: "step 2", status: "in_progress", activeForm: "Running step 2" },
                    { content: "step 3", status: "pending" },
                ],
            },
            { kind: "tool_call", id: "t1", name: "Bash", category: "execute", status: "in_progress" },
        ];
        expect(foldOf("run tasks", events)).toEqual([
            { role: "user", text: "run tasks", sentAt: SENT_AT },
            { role: "assistant", text: "planning" },
            {
                role: "assistant",
                text: "",
                todos: [
                    { content: "step 1", status: "completed" },
                    { content: "step 2", status: "in_progress", activeForm: "Running step 2" },
                    { content: "step 3", status: "pending" },
                ],
                tools: [{ id: "t1", name: "Bash", category: "execute", status: "interrupted" }],
            },
        ]);
    });

    it("attaches the turn's usage to its last bubble and closes it", () => {
        const events: AgentEvent[] = [
            { kind: "delta", text: "done" },
            { kind: "usage", account: "a", costUsd: 0.5, inputTokens: 10, outputTokens: 5, cacheReadTokens: 3 },
            { kind: "delta", text: "next turn" },
        ];
        expect(foldOf("go", events).slice(1)).toEqual([
            { role: "assistant", text: "done", usage: { costUsd: 0.5, inputTokens: 10, outputTokens: 5 } },
            { role: "assistant", text: "next turn" },
        ]);
    });

    it("yields nothing but the prompt for a turn that said nothing", () => {
        const events: AgentEvent[] = [{ kind: "init", model: "claude-opus-4" }, { kind: "done" }];
        expect(foldOf("hi", events)).toEqual([{ role: "user", text: "hi", sentAt: SENT_AT }]);
    });

    it("keeps what went wrong, as the notice line the turn ended on", () => {
        const refusal = "Your organization has disabled Claude subscription access for Claude Code";
        const events: AgentEvent[] = [{ kind: "delta", text: "I'll take a look" }, { kind: "error", message: refusal }, { kind: "done" }];
        expect(foldOf("hi", events)).toEqual([
            { role: "user", text: "hi", sentAt: SENT_AT },
            { role: "assistant", text: "I'll take a look" },
            // A failure nobody named is still a failure: coded, the unclassified kind, never bare words.
            { role: "notice", text: refusal, noticeCode: { code: "failed", params: { message: refusal } } },
        ]);
        const outage: AgentEvent[] = [
            {
                kind: "error",
                code: "provider-outage",
                message: "Anthropic is down.",
                autoResume: "scheduled",
                outage: { retryAt: 1 },
                retries: { made: 1, max: 6 },
            },
        ];
        // The row states what happened and nothing more: what happens next, and the one control that changes it, are
        // the chat card's, asked once (ChatContinueStrip), not a second switch on a transcript line.
        expect(foldOf("hi", outage).at(-1)).toEqual({
            role: "notice",
            text: "Anthropic is down. Retrying: attempt 2 of 6.",
            noticeCode: { code: "retrying", params: { message: "Anthropic is down.", error: "provider-outage", attempt: 2, of: 6 } },
        });
        const renewal: AgentEvent[] = [{ kind: "error", code: "claude-token-refused", message: "Token refused.", autoResume: "scheduled" }];
        expect(foldOf("hi", renewal).at(-1)).toEqual({
            role: "notice",
            text: "Token refused. Renewing the credential; the turn continues by itself.",
            noticeWait: "credentialRenewal",
            noticeCode: RENEWING_CODE,
        });
    });

    // The sandbox keeps one hold per run and each failure replaces it: a stop right after an armed renewal is what it acts
    // on, so the renewal row must stop promising a continuation that is never coming (one sat in a chat for 41 minutes).
    it("takes back a renewal's promise when a later failure in the same run stops the turn", () => {
        const refused: AgentEvent = { kind: "error", code: "claude-token-refused", message: "Token refused.", autoResume: "scheduled" };
        const stopped: AgentEvent = { kind: "error", message: "Claude Code returned an error result: 401." };
        const fold = new TranscriptFold(openingOf("hi"));
        fold.apply(refused);
        const patches = fold.apply(stopped);
        // The code moves with the words, so an app wording the row itself says the stop too, not the old promise.
        const withdrawn: TranscriptRow = {
            role: "notice",
            text: "Token refused. The renewal didn't resume the turn: press Continue to pick it up.",
            noticeCode: { code: "renewalWithdrawn", params: { message: "Token refused.", error: "claude-token-refused" } },
        };
        // The live window hears the rewrite as a patch on the row it already drew, then the stop's own row.
        const stop: TranscriptRow = {
            role: "notice",
            text: "Claude Code returned an error result: 401.",
            noticeCode: { code: "failed", params: { message: "Claude Code returned an error result: 401." } },
        };
        expect(patches).toEqual([
            { op: "replace", index: 1, row: withdrawn },
            { op: "append", row: stop },
        ]);
        expect(fold.rows.slice(1)).toEqual([withdrawn, stop]);
        // A renewal armed again keeps its promise.
        const again = new TranscriptFold(openingOf("hi"));
        again.apply(refused);
        const renewing: TranscriptRow = { role: "notice", text: `Token refused. ${RENEWING_TEXT}`, noticeWait: "credentialRenewal", noticeCode: RENEWING_CODE };
        expect(again.apply(refused)).toEqual([{ op: "append", row: renewing }]);
        expect(again.rows[1]).toEqual(renewing);
    });

    // The count lives in the record, so a reader scrolling back sees how many times a stuck turn was sent again.
    it("says on a stopped turn's row which automatic try comes next, or that the ladder stood down", () => {
        const timedOut = "Google turn timed out waiting for OpenCode.";
        const booked: AgentEvent[] = [{ kind: "error", message: timedOut, autoResume: "scheduled", nextAt: 1, retries: { made: 1, max: 3 } }];
        expect(foldOf("hi", booked).at(-1)).toEqual({
            role: "notice",
            text: `${timedOut} Retrying: attempt 2 of 3.`,
            noticeCode: { code: "retrying", params: { message: timedOut, attempt: 2, of: 3 } },
        });
        const spent: AgentEvent[] = [{ kind: "error", message: timedOut, autoResume: "available", retries: { made: 3, max: 3 } }];
        expect(foldOf("hi", spent).at(-1)).toEqual({
            role: "notice",
            text: `${timedOut} Retried 3 of 3 times; no more retries.`,
            noticeCode: { code: "retried", params: { message: timedOut, made: 3, of: 3 } },
        });
        // An outage nobody armed says so, instead of promising the breaker's retry.
        const unarmed: AgentEvent[] = [
            {
                kind: "error",
                code: "provider-outage",
                message: "Anthropic is down.",
                autoResume: "available",
                outage: { retryAt: 1 },
                retries: { made: 0, max: 6 },
            },
        ];
        expect(foldOf("hi", unarmed).at(-1)).toEqual({
            role: "notice",
            text: "Anthropic is down. Not retrying; the turn waits here.",
            noticeCode: { code: "outageWaiting", params: { message: "Anthropic is down.", error: "provider-outage" } },
        });
    });

    // The shinobi-society audit (2026-11-17): a catch-up between two tool calls read "while this agent waited".
    it("words a rebase by when it ran, a frame from before the cause was said reading as it always did", () => {
        const frame = (cause?: "turn-open" | "answer" | "between-tools"): AgentEvent => {
            const sync = cause === undefined ? { commits: 1, blocked: [] } : { commits: 1, blocked: [], cause };
            return { kind: "worktree", branch: "agent/x", base: "abc1234", sync };
        };
        const waited = "Rebased onto your latest 1 commit while this agent waited.";
        expect(foldOf("go", [frame()]).at(-1)?.text).toBe(waited);
        expect(foldOf("go", [frame("turn-open")]).at(-1)?.text).toBe(waited);
        expect(foldOf("go", [frame("answer")]).at(-1)?.text).toBe(waited);
        expect(foldOf("go", [frame("between-tools")]).at(-1)).toEqual({
            role: "notice",
            text: "Rebased mid-turn onto 1 new commit, none of its files touched (base abc1234).",
            noticeCode: { code: "synced", params: { commits: 1, cause: "between-tools", base: "abc1234" } },
        });
    });

    it("writes the turn's own events down as notices", () => {
        const events: AgentEvent[] = [
            { kind: "worktree", branch: "agent/x", base: "abc1234", sync: { commits: 2, blocked: [] } },
            { kind: "delta", text: "on it" },
            { kind: "compact", trigger: "auto" },
            { kind: "landed", landed: true, deps: { missing: 1, started: ["deps-1"], deferred: false } },
        ];
        expect(foldOf("go", events).slice(1)).toEqual([
            {
                role: "notice",
                text: "Rebased onto your latest 2 commits while this agent waited.",
                noticeCode: { code: "synced", params: { commits: 2 } },
            },
            { role: "assistant", text: "on it" },
            { role: "notice", text: "Context compacted to free up space.", noticeCode: { code: "compacted" } },
            {
                role: "notice",
                text: "Landed in your workspace. Installing 1 changed dependency, then checks.",
                noticeAction: "depsInstall",
                noticeCode: { code: "landed", params: { deps: 1 } },
            },
        ]);
        expect(foldOf("go", [{ kind: "landed", landed: true, held: true }]).at(-1)).toEqual({
            role: "notice",
            text: "Finished: ready to land from this agent's review.",
            noticeCode: { code: "landHeld" },
        });
    });

    // What a runtime's extension said is a notice row a reopened chat still shows; its status line is live state only.
    it("folds an extension's notice into a notice row and keeps its status entries out of the rows", () => {
        const rows = foldOf("go", [
            { kind: "agent_status", key: "lint", text: "linting…", source: "lint-ext" },
            { kind: "agent_notice", level: "warning", text: "Command blocked by user", source: "guard-ext" },
            { kind: "agent_notice", level: "info", text: "Compacting soon" },
            { kind: "agent_notice", level: "error", text: "   " },
            { kind: "agent_notice", level: "warning", text: "Checks found problems", source: "turn checks", sent: "lint: a.ts:1 unused" },
            { kind: "agent_notice", level: "warning", text: "Earlier frames were dropped", skipped: 5 },
        ]);
        expect(rows.slice(1)).toEqual([
            { role: "notice", text: "Command blocked by user", agentNotice: { level: "warning", source: "guard-ext" } },
            { role: "notice", text: "Compacting soon", agentNotice: { level: "info" } },
            { role: "notice", text: "Checks found problems", agentNotice: { level: "warning", source: "turn checks", sent: "lint: a.ts:1 unused" } },
            { role: "notice", text: "Earlier frames were dropped", agentNotice: { level: "warning" } },
        ]);
        expect(rows.slice(1).map((row) => TranscriptRowSchema.parse(row))).toEqual(rows.slice(1));
    });

    // An agent's own install, let through the command gate, says where it writes before its output arrives.
    it("says where an agent's own install writes, naming its projects", () => {
        expect(foldOf("go", [{ kind: "install", reach: "own-copy", projects: ["video"] }]).at(-1)).toEqual({
            role: "notice",
            text: "Installing packages in video/ into this conversation's own copy.",
            noticeCode: { code: "installing", params: { ownCopy: true, projects: "video/" } },
        });
        expect(foldOf("go", [{ kind: "install", reach: "main-tree", projects: [""] }]).at(-1)).toEqual({
            role: "notice",
            text: "Installing packages in the workspace root in the main tree.",
            noticeCode: { code: "installing", params: { ownCopy: false, root: true } },
        });
        // The workspace root is named first, and counts toward the three named.
        expect(foldOf("go", [{ kind: "install", reach: "main-tree", projects: ["a", "", "b", "c", "d"] }]).at(-1)).toEqual({
            role: "notice",
            text: "Installing packages in the workspace root, a/, b/ and 2 more in the main tree.",
            noticeCode: { code: "installing", params: { ownCopy: false, root: true, projects: "a/, b/", more: 2 } },
        });
        expect(foldOf("go", [{ kind: "install", reach: "main-tree", projects: ["a", "b", "c", "d", "e"] }]).at(-1)?.text).toBe(
            "Installing packages in a/, b/, c/ and 2 more in the main tree.",
        );
        expect(foldOf("go", [{ kind: "install", reach: "own-copy", projects: [] }]).at(-1)?.text).toBe(
            "Installing packages into this conversation's own copy.",
        );
    });

    // The reconciler starts a land's install within seconds, in the install lane; it never waits for turns to end, so
    // the notice must not say it does.
    it("says a land's dependency install is on its way, not waiting for other agents", () => {
        expect(foldOf("go", [{ kind: "landed", landed: true, deps: { missing: 3, started: [], deferred: true } }]).at(-1)).toEqual({
            role: "notice",
            text: "Landed in your workspace. 3 changed dependencies queued to install.",
            noticeCode: { code: "landed", params: { deps: 3, queued: true } },
        });
    });

    // A home's land is named on its row, so the commit its card files under that name is told on the same row.
    it("names a home's land on its row", () => {
        expect(foldOf("go", [{ kind: "landed", landed: true, land: "land-1" }]).at(-1)).toMatchObject({
            text: "Landed and committed.",
            noticeCode: { code: "landed", params: { land: "land-1" } },
        });
    });

    // Where a home's model memory starts over: a row of its own, which a reader can tell from any other notice.
    it("marks a home's fresh session with a row of its own", () => {
        expect(foldOf("go", [{ kind: "fresh_start", why: "budget", from: 182_000, summarized: true, model: "haiku" }]).at(-1)).toEqual({
            role: "notice",
            text: "Memory full at ~182k tokens: fresh session, from a summary by haiku.",
            noticeCode: { code: "freshStart", params: { why: "budget", from: "182k", model: "haiku", summarized: true } },
        });
    });

    // A turn that went out on another provider, account, loop or model than the one before it: a row of its own, in
    // the record, so every window shows the same switch.
    it("marks a turn's switch with a row of its own, coded for the reader's language", () => {
        expect(foldOf("go", [{ kind: "switched", segment: "provider", provider: "codex", model: "gpt-5-codex", loop: "Codex", fresh: true }]).at(-1)).toEqual({
            role: "notice",
            text: "Switched to Codex: fresh session, conversation carried over.",
            noticeCode: { code: "switched", params: { segment: "provider", provider: "codex", model: "gpt-5-codex", loop: "Codex", fresh: true } },
        });
        expect(foldOf("go", [{ kind: "switched", segment: "model", provider: "claude", model: "claude-sonnet-5", fresh: false }]).at(-1)).toEqual({
            role: "notice",
            text: "Switched to Claude Sonnet 5: same session, re-read once.",
            noticeCode: { code: "switched", params: { segment: "model", provider: "claude", model: "claude-sonnet-5", fresh: false } },
        });
    });

    // A spawned child's work goes into its parent's checkout, as the parent's in-process subagents' edits do: the row
    // says so, never that it reached the owner's workspace, and says who is to bring in a clash.
    it("says a child's work went into its parent's checkout, or was held off it by a clash", () => {
        expect(foldOf("go", [{ kind: "landed", landed: true, into: "p1" }]).at(-1)).toEqual({
            role: "notice",
            text: "Changes went into the parent agent's checkout; they land with it.",
            noticeCode: { code: "intoParent" },
        });
        const clash: AgentEvent = { kind: "landed", landed: false, into: "p1", conflicts: [{ repo: "root", paths: [{ path: "app.ts", reason: "diverged" }], clean: 0 }] };
        expect(foldOf("go", [clash]).at(-1)).toEqual({
            role: "notice",
            text: "1 file clashes with the parent agent's edits; the parent was told.",
            noticeCode: { code: "intoParentClash", params: { files: 1 } },
        });
    });

    // A resolve turn exists because the branch couldn't rebase; its own opening rebase failing the same way is that
    // errand said twice, one row under itself. Any other turn still hears it, and a resolve turn still hears what moved.
    it("leaves the blocked rebase out of a land-conflict turn's notice, and only that", () => {
        const blocked: AgentEvent = { kind: "worktree", branch: "agent/x", base: "abc1234", sync: { commits: 0, blocked: ["intentic"] } };
        const resolve = `${LAND_CONFLICT_OPENING}\n\n1. \`git add -A && git commit\``;
        expect(foldOf(resolve, [blocked])).toEqual(openingOf(resolve));
        expect(foldOf(`${RESUME_NOTES.restart}\n\n${resolve}`, [blocked]).slice(1)).toEqual([]);
        expect(foldOf("go", [blocked]).slice(1)).toEqual([
            {
                role: "notice",
                text: "Couldn't rebase in intentic; its land may need a resolve.",
                noticeCode: { code: "synced", params: { commits: 0, blocked: "intentic" } },
            },
        ]);
        const mixed: AgentEvent = { kind: "worktree", branch: "agent/x", base: "abc1234", sync: { commits: 3, blocked: ["intentic"] } };
        // The code leaves out what the words leave out: the resolve turn is not told its own errand in any language.
        expect(foldOf(resolve, [mixed]).slice(1)).toEqual([
            {
                role: "notice",
                text: "Rebased onto your latest 3 commits while this agent waited.",
                noticeCode: { code: "synced", params: { commits: 3 } },
            },
        ]);
    });

    it("stamps the checkpoint and the preamble's notes on the turn's user row", () => {
        const events: AgentEvent[] = [
            { kind: "checkpoint", id: "snap-1", index: 4 },
            { kind: "preamble", notes: [{ title: "Map of this project", text: "## Map" }] },
            { kind: "preamble", notes: [] },
            { kind: "delta", text: "on it" },
        ];
        expect(foldOf("fix the build", events)[0]).toEqual({
            role: "user",
            text: "fix the build",
            sentAt: SENT_AT,
            checkpointId: "snap-1",
            rewindIndex: 4,
            notes: [{ title: "Map of this project", text: "## Map" }],
        });
    });

    // The fresh session was told all of it, and the row saying it started is where a reader asks what it started from.
    it("puts the notes of a turn that started fresh on the row saying so, whether or not a person's message opened it", () => {
        const notes: TurnNote[] = [
            { title: "Map of this project", text: "## Map" },
            { title: "Summary of the conversation so far", text: "The parser is twice as fast.", carries: "summary" },
        ];
        const events: AgentEvent[] = [
            { kind: "fresh_start", why: "asked", summarized: true, model: "haiku" },
            { kind: "preamble", notes },
            { kind: "delta", text: "on it" },
        ];
        const [message, started] = foldOf("do the lexer", events);
        expect(message?.notes).toBeUndefined();
        expect(started).toMatchObject({ role: "notice", noticeCode: { code: "freshStart" }, notes });

        const woken = foldTurn([{ role: "notice", text: "A subagent reported." }], events);
        expect(woken[1]).toMatchObject({ noticeCode: { code: "freshStart" }, notes });

        // Carried on after a restart, the turn is told something else, which is not what its fresh session started from.
        const resumed: TurnNote[] = [{ title: "Helpers lost with the previous turn", text: "None left.", carries: "work" }];
        const [again, kept] = foldTurn([message!, started!], [{ kind: "preamble", notes: resumed }]);
        expect(again?.notes).toEqual(resumed);
        expect(kept?.notes).toEqual(notes);
    });

    it("records the question a turn asked, with the picks that answered it, and closes the bubble on the card", () => {
        const questions = [
            {
                question: "Which?",
                header: "Pick",
                multiSelect: true,
                options: [
                    { label: "A", description: "a" },
                    { label: "B", description: "b" },
                ],
            },
        ];
        const events: AgentEvent[] = [
            { kind: "delta", text: "Two ways to go." },
            { kind: "text_end" },
            { kind: "question", requestId: "q1", questions },
            { kind: "tool_call", id: "t1", name: "mcp__ui__ask", category: "other", status: "in_progress" },
            { kind: "resolved", requestId: "q1", reply: { kind: "question", requestId: "q1", answers: { "Which?": ["A", "B"] } } },
            { kind: "tool_call_update", id: "t1", status: "completed" },
            { kind: "delta", text: "Both it is." },
        ];
        expect(foldOf("go", events).slice(1)).toEqual([
            { role: "assistant", text: "Two ways to go." },
            { role: "assistant", text: "", question: { requestId: "q1", questions, status: "answered", answers: { "Which?": ["A", "B"] } } },
            { role: "assistant", text: "Both it is.", tools: [{ id: "t1", name: "mcp__ui__ask", category: "other", status: "completed" }] },
        ]);
    });

    // A run carried on after a restart opens on the rows it had drawn and raises its parked cards again (turn-resume.ts,
    // carriedRun): each lands on the row it already stands on, and settles there, never drawn a second time beneath.
    it("puts a card raised again under an id its opening holds back where it stands, and settles it there", () => {
        const plan = { requestId: "p1", text: "1. ship", status: "pending" as const };
        const question = { requestId: "q1", questions: [], status: "pending" as const };
        const opening: TranscriptRow[] = [
            ...openingOf("go"),
            { role: "assistant", text: "Here is the plan.", plan },
            { role: "assistant", text: "", question },
        ];
        const events: AgentEvent[] = [
            { kind: "plan", requestId: "p1", text: "1. ship" },
            { kind: "question", requestId: "q1", questions: [] },
            { kind: "resolved", requestId: "q1", reply: { kind: "question", requestId: "q1", answers: { "Which?": ["A"] } } },
            { kind: "resolved", requestId: "p1" },
        ];
        expect(foldTurn(opening, events).slice(1)).toEqual([
            { role: "assistant", text: "Here is the plan.", plan: { ...plan, status: "cancelled" } },
            { role: "assistant", text: "", question: { ...question, status: "answered", answers: { "Which?": ["A"] } } },
        ]);
    });

    it("keeps the prose that led up to a card in the card's own row, and folds a repeated plan into its prose", () => {
        const document = { path: "docs/plan.md", title: "Plan", markdown: "# Plan\n\n1. do it" };
        const events: AgentEvent[] = [
            { kind: "delta", text: "Here is the plan." },
            { kind: "plan", requestId: "p1", text: "1. do it", document },
            { kind: "resolved", requestId: "p1", reply: { kind: "plan", requestId: "p1", approve: true } },
            { kind: "delta", text: "Doing it." },
        ];
        expect(foldOf("plan it", events).slice(1)).toEqual([
            { role: "assistant", text: "Here is the plan.", plan: { requestId: "p1", text: "1. do it", document, status: "approved" } },
            { role: "assistant", text: "Doing it." },
        ]);
        const repeated: AgentEvent[] = [
            { kind: "delta", text: "1. do it" },
            { kind: "text_end" },
            { kind: "plan", requestId: "p2", text: "1. do it" },
        ];
        expect(foldOf("plan it", repeated).slice(1)).toEqual([
            { role: "assistant", text: "", plan: { requestId: "p2", text: "1. do it", status: "cancelled" } },
        ]);
    });

    it("freezes a card nobody answered as cancelled when the turn ends, keeping what it was raised with", () => {
        const events: AgentEvent[] = [
            { kind: "permission", requestId: "perm1", toolName: "Bash", title: "Claude wants to run pnpm test", explain: "Runs the test suite." },
        ];
        expect(foldOf("test", events).slice(1)).toEqual([
            {
                role: "assistant",
                text: "",
                permission: {
                    requestId: "perm1",
                    toolName: "Bash",
                    title: "Claude wants to run pnpm test",
                    explain: "Runs the test suite.",
                    status: "cancelled",
                },
            },
        ]);
    });

    it("keeps who released a gated credential on the card that asked for it", () => {
        const offer = {
            subject: "DATABASE_URL",
            kind: "secret" as const,
            lane: "shell" as const,
            detail: "psql {{secret:DATABASE_URL}}",
            why: "run the migration",
            approvers: ["bob@corp.com"],
            scope: "use" as const,
        };
        const events: AgentEvent[] = [
            { kind: "credential_offer", requestId: "c1", offer },
            { kind: "resolved", requestId: "c1", reply: { kind: "credential_offer", requestId: "c1", approve: true } },
            { kind: "credential_receipt", requestId: "c1", outcome: "released", approvedBy: "bob@corp.com" },
            { kind: "delta", text: "Migrated." },
        ];
        expect(foldOf("migrate", events).slice(1)).toEqual([
            {
                role: "assistant",
                text: "",
                credentialOffer: { requestId: "c1", offer, status: "approved", receipt: { outcome: "released", approvedBy: "bob@corp.com" } },
            },
            { role: "assistant", text: "Migrated." },
        ]);
    });

    it("freezes an unanswered release as nobody's decision, with no receipt", () => {
        const offer = {
            subject: "reddit",
            kind: "capability" as const,
            lane: "session" as const,
            approvers: ["alice@corp.com"],
            scope: "conversation" as const,
        };
        const events: AgentEvent[] = [{ kind: "credential_offer", requestId: "c1", offer }];
        expect(foldTurn(openingOf("post it"), events, "stopped").slice(1)).toEqual([
            { role: "assistant", text: "", credentialOffer: { requestId: "c1", offer, status: "cancelled" } },
            { role: "notice", text: "Stopped.", noticeCode: { code: "stopped" } },
        ]);
    });

    it("writes a stop down after cancelling what the turn was waiting on", () => {
        const events: AgentEvent[] = [
            { kind: "delta", text: "half" },
            { kind: "question", requestId: "q1", questions: [] },
        ];
        expect(foldTurn(openingOf("go"), events, "stopped").slice(1)).toEqual([
            { role: "assistant", text: "half", question: { requestId: "q1", questions: [], status: "cancelled" } },
            { role: "notice", text: "Stopped.", noticeCode: { code: "stopped" } },
        ]);
    });

    it("takes every row back when the turn was called back before it was sent, and says it ran nothing", () => {
        const fold = new TranscriptFold(openingOf("on the wrong account"));
        const drawn = [...fold.rows];
        fold.apply({ kind: "sent" });
        fold.note({ role: "notice", text: "Setting up." });
        const rows = [...fold.rows];
        const patches = fold.finish("unsent");
        expect(rows.length).toBeGreaterThan(drawn.length);
        expect(fold.rows).toEqual([]);
        expect(fold.ranNothing).toBe(true);
        // A window that drew them ends as empty as the fold does.
        expect(patches.reduce(applyTranscriptPatch, rows)).toEqual([]);
    });
});

// Patches applied to a window's rows must reproduce the fold's own rows exactly, or live and reopened chats drift.
describe("patches", () => {
    const call = (id: string, children?: TranscriptTool[]): TranscriptTool => {
        const tool: TranscriptTool = { id, name: "Read", category: "read", status: "completed" };
        if (children !== undefined) {
            tool.children = children;
        }
        return tool;
    };

    it("a nested tool update preserves unrelated branches and the original tree", () => {
        const sibling = call("sibling");
        const leaf = call("leaf");
        const parent = call("parent", [sibling, leaf]);
        const other = call("other", [call("untouched")]);
        const tools = [other, parent];
        const next = mapTool(tools, "leaf", (tool) => ({ ...tool, thinking: "new reasoning" }));

        expect(next).toEqual([other, { ...parent, children: [sibling, { ...leaf, thinking: "new reasoning" }] }]);
        expect(next).not.toBe(tools);
        expect(next[0]).toBe(other);
        expect(next[1]?.children?.[0]).toBe(sibling);
        expect(leaf.thinking).toBeUndefined();
        expect(parent.children).toEqual([sibling, leaf]);
    });

    it("an absent tool keeps the tree, while a matched identity callback still reports a match", () => {
        const tools = [call("parent", [call("child")])];
        let called = 0;
        const identity = (tool: TranscriptTool): TranscriptTool => {
            called += 1;
            return tool;
        };
        expect(mapTool(tools, "missing", identity)).toBe(tools);
        expect(called).toBe(0);
        const matched = mapTool(tools, "child", identity);
        expect(matched).toEqual(tools);
        expect(matched).not.toBe(tools);
        expect(called).toBe(1);
    });

    it("updates every matching branch without descending into a matching card", () => {
        const hidden = call("target");
        const parent = call("target", [hidden]);
        const nestedLeaf = call("target");
        const nested = call("branch", [nestedLeaf]);
        const tools = [parent, nested];
        let called = 0;
        const next = mapTool(tools, "target", (tool) => {
            called += 1;
            return { ...tool, thinking: "updated" };
        });
        expect(next).toEqual([
            { ...parent, thinking: "updated" },
            { ...nested, children: [{ ...nestedLeaf, thinking: "updated" }] },
        ]);
        expect(called).toBe(2);
        expect(next[0]?.children?.[0]).toBe(hidden);
    });

    it("an indexed row patch keeps unrelated rows and ignores positions outside the transcript", () => {
        const opening: TranscriptRow = { role: "user", text: "go" };
        const rows: TranscriptRow[] = [opening, { role: "assistant", text: "hello" }];
        const next = applyTranscriptPatch(rows, { op: "text", index: 1, text: " world" });
        expect(next).toEqual([opening, { role: "assistant", text: "hello world" }]);
        expect(next[0]).toBe(rows[0]);
        expect(rows[1]?.text).toBe("hello");
        expect(applyTranscriptPatch(rows, { op: "text", index: 2, text: "ignored" })).toEqual(rows);
        expect(applyTranscriptPatch(rows, { op: "text", index: -1, text: "ignored" })).toEqual(rows);
    });

    const replay = (
        opening: readonly TranscriptRow[],
        events: readonly AgentEvent[],
    ): { folded: TranscriptRow[]; applied: TranscriptRow[]; patches: TranscriptPatch[] } => {
        const fold = new TranscriptFold(opening);
        const patches: TranscriptPatch[] = [];
        let applied: TranscriptRow[] = [...opening];
        for (const event of events) {
            for (const patch of fold.apply(event)) {
                patches.push(patch);
                applied = applyTranscriptPatch(applied, patch);
            }
        }
        for (const patch of fold.finish("settled")) {
            patches.push(patch);
            applied = applyTranscriptPatch(applied, patch);
        }
        return { folded: fold.rows, applied, patches };
    };

    it("reproduce the fold's rows exactly, through every kind of change", () => {
        const events: AgentEvent[] = [
            { kind: "checkpoint", id: "snap", index: 0 },
            { kind: "thinking", text: "hm" },
            { kind: "delta", text: "I'll " },
            { kind: "delta", text: "look" },
            { kind: "text_end" },
            { kind: "tool_call", id: "task-1", name: "Agent", category: "other", status: "in_progress" },
            { kind: "tool_call", id: "t2", name: "Read", category: "read", status: "in_progress", parentToolUseId: "task-1" },
            { kind: "thinking", text: "inner", parentToolUseId: "task-1" },
            { kind: "tool_call_update", id: "t2", status: "completed" },
            { kind: "todos", items: [{ content: "a", status: "pending" }] },
            { kind: "steer", text: "also", sentAt: SENT_AT + 1 },
            { kind: "delta", text: "sure" },
            { kind: "question", requestId: "q", questions: [] },
            { kind: "resolved", requestId: "q", reply: { kind: "question", requestId: "q", cancelled: true } },
            { kind: "usage", costUsd: 1 },
        ];
        const { folded, applied, patches } = replay(openingOf("go"), events);
        expect(applied).toEqual(folded);
        expect(patches.map((patch) => patch.op)).toEqual([
            "replace",
            "append",
            "thinking",
            "text",
            "text",
            "append",
            "tool",
            "tool",
            "toolThinking",
            "tool",
            "replace",
            "append",
            "append",
            "text",
            "replace",
            "replace",
            "replace",
            "replace",
        ]);
    });

    it("reproduce a sentence that goes on above the messages that landed in it", () => {
        const events: AgentEvent[] = [
            { kind: "delta", text: "You" },
            { kind: "steer", text: "I pushed", sentAt: SENT_AT + 1 },
            { kind: "delta", text: "'ve picked" },
            { kind: "steer", text: watchWakePrompt({ outcome: "met", id: "w1", note: "CI", elapsed: "1m", command: "gh run view", exitCode: 0, output: "ok" }), sentAt: SENT_AT + 2 },
            { kind: "delta", text: " it." },
            { kind: "text_end" },
            { kind: "todos", items: [{ content: "a", status: "pending" }] },
            { kind: "usage", costUsd: 1 },
        ];
        const { folded, applied, patches } = replay(openingOf("go"), events);
        expect(applied).toEqual(folded);
        expect(folded.map((row) => [row.role, row.text])).toEqual([
            ["user", "go"],
            ["assistant", "You've picked it."],
            ["user", "I pushed"],
            ["notice", expect.stringContaining("CI")],
            ["assistant", ""],
        ]);
        expect(patches.map((patch) => patch.op)).toEqual(["append", "text", "append", "text", "append", "text", "append", "replace", "replace"]);
    });

    // A subagent thinks a token at a time; sending the spawning card whole each time would resend every child it holds.
    it("sends a subagent's reasoning as its words alone, onto the card that spawned it", () => {
        const fold = new TranscriptFold(openingOf("go"));
        fold.apply({ kind: "tool_call", id: "task-1", name: "Agent", category: "other", status: "in_progress" });
        fold.apply({ kind: "tool_call", id: "t2", name: "Read", category: "read", status: "completed", parentToolUseId: "task-1" });
        expect(fold.apply({ kind: "thinking", text: "the handler", parentToolUseId: "task-1" })).toEqual([
            { op: "toolThinking", index: 1, id: "task-1", text: "the handler" },
        ]);
        expect(fold.apply({ kind: "thinking", text: "", parentToolUseId: "task-1" })).toEqual([]);
        expect(fold.rows[1]?.tools?.[0]?.thinking).toBe("the handler");
    });

    it("send a delegation's card without its subtree or thinking, and a client keeps the ones it has", () => {
        const events: AgentEvent[] = [
            { kind: "tool_call", id: "task-1", name: "Agent", category: "other", status: "in_progress" },
            { kind: "tool_call", id: "t2", name: "Read", category: "read", status: "in_progress", parentToolUseId: "task-1" },
            { kind: "thinking", text: "in", parentToolUseId: "task-1" },
            { kind: "thinking", text: "ner", parentToolUseId: "task-1" },
            { kind: "tool_call_update", id: "task-1", status: "completed" },
        ];
        const { folded, applied, patches } = replay(openingOf("go"), events);
        expect(applied).toEqual(folded);
        expect(patches.filter((patch) => patch.op === "toolThinking")).toEqual([
            { op: "toolThinking", index: 1, id: "task-1", text: "in" },
            { op: "toolThinking", index: 1, id: "task-1", text: "ner" },
        ]);
        const update = patches.findLast((patch) => patch.op === "tool");
        expect(update?.op === "tool" ? update.tool : undefined).toEqual({ id: "task-1", name: "Agent", category: "other", status: "completed" });
        expect(applied[1]?.tools?.[0]).toMatchObject({ status: "completed", thinking: "inner", children: [{ id: "t2", status: "interrupted" }] });
    });

    // The other half of the wake's delivery: a live turn takes it as a steer. It is the daemon's own words either way,
    // so it must not become a user row here, and must not leave a rewind anchor pointing at a message nobody sent.
    it("writes a watch's wake into a live turn as a notice, and never as a steer to rewind to", () => {
        const prompt = watchWakePrompt({
            outcome: "timeout",
            id: "watch-1",
            note: "the deploy",
            elapsed: "2h",
            command: "curl -sf https://example.test/health",
            exitCode: 22,
            output: "404",
        });
        const fold = new TranscriptFold(openingOf("ship it"));
        fold.apply({ kind: "delta", text: "watching" });
        fold.apply({ kind: "steer", text: prompt, sentAt: SENT_AT + 1 });
        expect(fold.rows.map((row) => row.role)).toEqual(["user", "assistant", "notice"]);
        expect(fold.rows.at(-1)?.text).toBe("the deploy — the watch gave up after 2h.");
        expect(fold.steerRows).toEqual([]);
    });

    // Another agent's words are drawn as theirs, never as the owner's.
    it("writes a peer's message and a child's report into a live turn as notices, not as the owner's words", () => {
        const fold = new TranscriptFold(openingOf("ship it"));
        fold.apply({
            kind: "steer",
            text: peerMessagePrompt({ from: "sharp-shale-htw8", title: "Bun migration", message: "done" }),
            sentAt: SENT_AT + 1,
            voice: "agent",
        });
        fold.apply({
            kind: "steer",
            text: childReportPrompt({ child: "sub-x7", title: "Port the parser", failed: false, report: "ported", verification: undefined }),
            sentAt: SENT_AT + 2,
            voice: "sandbox",
        });
        expect(fold.rows.slice(1)).toMatchObject([
            { role: "notice", agentWords: { kind: "peer", from: "sharp-shale-htw8" } },
            { role: "notice", agentWords: { kind: "child", from: "sub-x7" } },
        ]);
        expect(fold.steerRows).toEqual([]);
    });

    // An anchor from any other voice would shift every later person's anchor onto the wrong message.
    it("anchors only a person's steer, even when another voice's words draw as a user row", () => {
        const fold = new TranscriptFold(openingOf("ship it"));
        fold.apply({ kind: "steer", text: "also cover the parser", sentAt: SENT_AT + 1, voice: "agent" });
        fold.apply({ kind: "steer", text: "and the docs", sentAt: SENT_AT + 2 });
        expect(fold.rows.map((row) => row.role)).toEqual(["user", "user", "user"]);
        expect(fold.steerRows).toEqual([2]);
    });

    it("drop an empty bubble the turn opened and abandoned", () => {
        const events: AgentEvent[] = [
            { kind: "todos", items: [] },
            { kind: "steer", text: "hey", sentAt: SENT_AT },
        ];
        const { folded, applied, patches } = replay(openingOf("go"), events);
        expect(patches.map((patch) => patch.op)).toEqual(["append", "replace", "drop", "append"]);
        expect(applied).toEqual(folded);
        expect(folded.map((row) => row.role)).toEqual(["user", "user"]);
    });

    it("carry copies, not the fold's own rows", () => {
        const fold = new TranscriptFold(openingOf("go"));
        const [appended] = fold.apply({ kind: "delta", text: "a" });
        fold.apply({ kind: "delta", text: "b" });
        expect(appended).toEqual({ op: "append", row: { role: "assistant", text: "" } });
        expect(fold.rows[1]?.text).toBe("ab");
    });
});

// A refusal that ran nothing offers the message back for another press — true where somebody typed one, false for a
// run that started itself, where there is no composer and no typed message.
describe(`a refusal that ran nothing`, () => {
    const REFUSED = { kind: `error`, code: `context-window-too-small`, message: `This model accepts 16,384 tokens.` } as const satisfies AgentEvent;

    it(`holds a turn somebody typed for another press`, () => {
        const rows = foldOf(`land it`, [REFUSED]);

        expect(rows.at(-1)?.text).toContain(`held for you to send again`);
    });

    it(`promises no resend for a turn that started itself`, () => {
        const rows = foldOf(`land it`, [{ ...REFUSED, unattended: true }]);

        expect(rows.at(-1)?.text).not.toContain(`send again`);
        expect(rows.at(-1)?.text).toContain(`started on its own`);
        // The provider's own sentence still leads, whichever clause follows it.
        expect(rows.at(-1)?.text).toContain(`16,384 tokens`);
    });

    // The daemon lets a person's next send through once it has warned them, so the row says so and always offers it;
    // the raise joins only when the hold carried a ceiling to size it by, which a stall does not.
    describe(`on a sandbox short of memory`, () => {
        const GIB = 1024 ** 3;
        const lowMemory = {
            kind: `error`,
            code: `sandbox-memory-low`,
            message: `Sandbox memory is low: 12.0 GiB resident + 4.0 GiB swapped, against 16.0 GiB.`,
            memory: { limitBytes: 16 * GIB, residentBytes: 12 * GIB, swapBytes: 4 * GIB },
        } as const satisfies AgentEvent;

        it(`tells the reader that sending again starts it, and offers both presses when there is a ceiling to raise`, () => {
            const row = foldOf(`land it`, [lowMemory]).at(-1);
            expect(row?.text).toBe(`${lowMemory.message} Message held: send again to start anyway.`);
            expect(row?.noticeAction).toBe(`sandboxMemory`);
        });

        it(`offers only the send on a stall, which names no ceiling`, () => {
            const { memory: _stalled, ...noReading } = lowMemory;
            const row = foldOf(`land it`, [noReading]).at(-1);
            expect(row?.noticeAction).toBe(`sendAnyway`);
            expect(row?.text).toContain(`send again to start anyway`);
        });

        it(`offers nothing on a background turn, which has no message to send`, () => {
            const row = foldOf(`land it`, [{ ...lowMemory, unattended: true }]).at(-1);
            expect(row?.noticeAction).toBeUndefined();
            expect(row?.text).toContain(`started on its own`);
        });
    });

    // The other held refusals share the sentence, not the button: nothing about a dead credential is fixed by a cap.
    it(`offers no press on the held refusals that a raise would not fix`, () => {
        expect(foldOf(`land it`, [REFUSED]).at(-1)?.noticeAction).toBeUndefined();
    });

    // The bug this retraction exists for: the conversation's queue keeps the words for another press, so a bubble left
    // standing here is the SAME message a second time, and a third, once per press against a gate that keeps refusing.
    it(`takes the message back out, leaving the queue's copy as the only one`, () => {
        const fold = new TranscriptFold(openingOf(`land it`));
        const patches = fold.apply(REFUSED);

        expect(fold.rows).toEqual([
            {
                role: `notice`,
                text: expect.stringContaining(`held for you to send again`),
                noticeCode: { code: `undelivered`, params: { message: REFUSED.message, error: REFUSED.code } },
            },
        ]);
        expect(fold.ranNothing).toBe(true);
        // Dropped ahead of the notice that stands in for it: a window applies patches in order, and an append first
        // would have it renumber every row under an index that is about to move.
        expect(patches).toEqual([
            { op: `drop`, index: 0 },
            { op: `append`, row: expect.objectContaining({ role: `notice` }) },
        ]);
    });

    // Three presses is what the screenshot of this bug showed: one paragraph, four times, with a refusal between each.
    it(`leaves nothing behind however many times the same message is refused`, () => {
        const pressed = [0, 1, 2].map(() => foldOf(`land it`, [REFUSED]));

        expect(pressed.flat().filter((row) => row.role === `user`)).toEqual([]);
    });

    it(`keeps the message of a run that started itself, which has no composer to repeat from`, () => {
        const fold = new TranscriptFold(openingOf(`land it`));
        fold.apply({ ...REFUSED, unattended: true });

        expect(fold.rows[0]).toEqual(expect.objectContaining({ role: `user`, text: `land it` }));
        expect(fold.ranNothing).toBe(false);
    });

    // A refusal is only a retraction where it refused the whole turn. One arriving after the agent has spoken ends a
    // turn that happened, and everything it said is kept and recorded.
    it(`keeps a turn the refusal interrupted rather than prevented`, () => {
        const fold = new TranscriptFold(openingOf(`land it`));
        fold.apply({ kind: `delta`, text: `on it` });
        fold.apply(REFUSED);

        expect(fold.rows.map((row) => row.role)).toEqual([`user`, `assistant`, `notice`]);
        expect(fold.ranNothing).toBe(false);
    });

    // The reported row (onboarding review 2026-10-18, F07): the trial ran out on a later step of a turn that had already
    // edited a file, and the row said the message was not delivered and held to send again. Neither was true: the turn
    // ran, nothing holds its words (turn-runs keeps only a turn turned away at the door), and a resend repeats its edits.
    describe(`arriving after the turn already ran`, () => {
        const SPENT = {
            kind: `error`,
            code: `trial-exhausted`,
            message: `Our free usage is used up. Connect your own subscription to keep going.`,
            own: true,
        } as const satisfies AgentEvent;
        const EDITED: readonly AgentEvent[] = [
            { kind: `tool_call`, id: `t1`, name: `Edit`, category: `edit`, status: `completed`, target: `src/page.tsx` },
        ];

        it(`says only that the free usage is spent, and offers connecting a model rather than a resend`, () => {
            const fold = new TranscriptFold(openingOf(`change the heading`));
            for (const event of EDITED) {
                fold.apply(event);
            }
            fold.apply(SPENT);

            expect(fold.rows.map((row) => row.role)).toEqual([`user`, `assistant`, `notice`]);
            expect(fold.rows.at(-1)).toEqual({
                role: `notice`,
                text: SPENT.message,
                noticeAction: `switchModel`,
                noticeCode: { code: `stoppedPartway`, params: { message: SPENT.message, error: `trial-exhausted`, own: true, switchModel: true } },
            });
            expect(fold.ranNothing).toBe(false);
        });

        // Another model does not clear a full disk; the row still never claims the words are held.
        it(`offers no model switch for a refusal another model would not get past`, () => {
            const disk = { kind: `error`, code: `sandbox-disk-low`, message: `The sandbox's disk is full.` } as const satisfies AgentEvent;
            expect(foldOf(`change the heading`, [...EDITED, disk]).at(-1)).toEqual({
                role: `notice`,
                text: `${disk.message} Stopped partway, changes kept: send a message to go on.`,
                noticeCode: { code: `stoppedPartway`, params: { message: disk.message, error: `sandbox-disk-low` } },
            });
        });

        it(`keeps the not-delivered row for the same refusal when nothing had run`, () => {
            expect(foldOf(`change the heading`, [SPENT])).toEqual([
                {
                    role: `notice`,
                    text: `${SPENT.message} Not delivered: held for you to send again.`,
                    noticeCode: { code: `undelivered`, params: { message: SPENT.message, error: `trial-exhausted`, own: true } },
                },
            ]);
        });
    });

    // The sandbox, not a composer, keeps a turn it started itself (a fix press, a peer's message): the frame says so
    // with `held`. The bug this exists for: such a refusal took the fix prompt out, and no queue anywhere held a copy.
    describe(`of a turn the sandbox keeps`, () => {
        const kept = { ...REFUSED, held: { ran: false } } as const satisfies AgentEvent;

        it(`leaves the message where it was, and is recorded like any turn`, () => {
            const fold = new TranscriptFold(openingOf(`land it`));
            const patches = fold.apply(kept);

            expect(fold.rows[0]).toEqual(expect.objectContaining({ role: `user`, text: `land it` }));
            expect(fold.ranNothing).toBe(false);
            expect(patches).toEqual([{ op: `append`, row: expect.objectContaining({ role: `notice` }) }]);
        });

        it(`offers to send it again, as the sandbox's to run rather than the composer's`, () => {
            const row = foldOf(`land it`, [kept]).at(-1);
            expect(row?.text).toBe(`${REFUSED.message} Nothing ran; the message above is kept to send again.`);
            expect(row).toMatchObject({ noticeAction: `sendAgain`, sandboxHeld: true });
        });

        it(`offers the memory hold's own presses, anyway and the raise`, () => {
            const GIB = 1024 ** 3;
            const lowMemory = {
                kind: `error`,
                code: `sandbox-memory-low`,
                message: `Sandbox memory is low: 15.9 GiB of 16.0 GiB used.`,
                memory: { limitBytes: 16 * GIB, residentBytes: 15.9 * GIB, swapBytes: 0 },
                held: { ran: false },
            } as const satisfies AgentEvent;
            const row = foldOf(`land it`, [lowMemory]).at(-1);
            expect(row?.text).toBe(`${lowMemory.message} Nothing ran; send the message above anyway to start it.`);
            expect(row).toMatchObject({ noticeAction: `sandboxMemory`, sandboxHeld: true });
        });

        // Two approved actions turned away for memory (2026-12-25) read "this run started on its own", with nothing to
        // press: the sandbox holds a run nobody watches as it does any other it started, and its row says the same.
        it(`says and offers the same for a run nobody watches`, () => {
            expect(foldOf(`land it`, [{ ...kept, unattended: true }])).toEqual(foldOf(`land it`, [kept]));
        });
    });

    // Asked by whoever keeps the words before the frame is folded, so it has to agree with the fold's own reading.
    describe(`turned away at the door`, () => {
        it(`is a refusal before anything was said, whether or not anybody watches`, () => {
            const fold = new TranscriptFold(openingOf(`land it`));
            expect(fold.turnedAway(REFUSED)).toBe(true);
            expect(fold.turnedAway({ ...REFUSED, unattended: true })).toBe(true);
            expect(fold.turnedAway({ kind: `error`, code: `rate_limit`, message: `Usage limit reached.` })).toBe(false);
        });

        it(`is not a refusal that ended a turn which had already spoken`, () => {
            const fold = new TranscriptFold(openingOf(`land it`));
            fold.apply({ kind: `delta`, text: `on it` });
            expect(fold.turnedAway(REFUSED)).toBe(false);
        });
    });
});

// The sandbox's own notices ride as a code beside their English words, so an app can say them in the reader's language
// and words (sandbox-notice.ts). The words stay exactly as they were: older apps, stored records and agents read them.
describe(`the code beside a notice's words`, () => {
    const GIB = 1024 ** 3;
    const lowMemory = {
        kind: `error`,
        code: `sandbox-memory-low`,
        message: `Sandbox memory is low: 15.9 GiB of 16.0 GiB used.`,
        memory: { limitBytes: 16 * GIB, residentBytes: 15.9 * GIB, swapBytes: 0 },
    } as const satisfies AgentEvent;
    const lastOf = (events: readonly AgentEvent[]): TranscriptRow | undefined => foldOf(`land it`, events).at(-1);

    it(`names each land outcome, with the counts and repos its sentence was worded from`, () => {
        expect(lastOf([{ kind: `landed`, landed: true }])).toEqual({
            role: `notice`,
            text: `Landed in your workspace.`,
            noticeCode: { code: `landed` },
        });
        expect(lastOf([{ kind: `landed`, landed: true, deps: { missing: 2, started: [], deferred: true } }])?.noticeCode).toEqual({
            code: `landed`,
            params: { deps: 2, queued: true },
        });
        const conflicts = [
            { repo: `root`, paths: [{ path: `a.ts`, reason: `diverged` as const }], clean: 0 },
            { repo: `web`, paths: [{ path: `b.ts`, reason: `diverged` as const }, { path: `c.ts`, reason: `diverged` as const }], clean: 0 },
        ];
        expect(lastOf([{ kind: `landed`, landed: false, conflicts }])).toEqual({
            role: `notice`,
            text: `3 files couldn't land in root, web: resolve in the agent's review.`,
            noticeCode: { code: `landConflict`, params: { files: 3, repos: `root, web` } },
        });
    });

    it(`names each memory hold by where the message waits`, () => {
        expect(lastOf([lowMemory])?.noticeCode).toEqual({ code: `memoryHeld`, params: { message: lowMemory.message, error: `sandbox-memory-low` } });
        expect(lastOf([{ ...lowMemory, held: { ran: false } }])?.noticeCode).toEqual({
            code: `kept`,
            params: { message: lowMemory.message, error: `sandbox-memory-low`, memory: true },
        });
        expect(lastOf([{ ...lowMemory, unattended: true }])?.noticeCode).toEqual({
            code: `undelivered`,
            params: { message: lowMemory.message, error: `sandbox-memory-low`, unattended: true },
        });
    });

    it(`codes every failure, says who worded it, and names an unnamed one as unclassified`, () => {
        const busy = `This agent is already running a turn, wait for it to finish.`;
        expect(lastOf([{ kind: `error`, code: `agent-busy`, message: busy, own: true }])).toEqual({
            role: `notice`,
            text: busy,
            noticeCode: { code: `failed`, params: { message: busy, error: `agent-busy`, own: true } },
        });
        expect(lastOf([{ kind: `error`, message: `Overloaded.` }])).toEqual({
            role: `notice`,
            text: `Overloaded.`,
            noticeCode: { code: `failed`, params: { message: `Overloaded.` } },
        });
        // A spent allowance is a failure like any other: it was the one code left as bare words (2026-10-20: 41 rows a week).
        expect(lastOf([{ kind: `error`, code: `rate_limit`, message: `You've hit your usage limit.` }])?.noticeCode).toEqual({
            code: `failed`,
            params: { message: `You've hit your usage limit.`, error: `rate_limit` },
        });
        expect(lastOf([{ kind: `error`, code: `claude-token-refused`, message: `Token refused.` }])).toEqual({
            role: `notice`,
            text: `Token refused. Reconnect the account to continue.`,
            noticeCode: { code: `reconnect`, params: { message: `Token refused.`, error: `claude-token-refused` } },
        });
    });

    // A reader decodes a code with this build's own schema: every code the fold writes has to be one it knows.
    it(`writes only codes this build can read back`, () => {
        const events: AgentEvent[][] = [
            [{ kind: `worktree`, branch: `agent/x`, base: `abc1234`, sync: { commits: 1, blocked: [`web`] } }],
            [{ kind: `compact`, trigger: `auto` }],
            [{ kind: `landed`, landed: true, into: `p1` }],
            [{ kind: `landed`, landed: false, into: `p1`, conflicts: [] }],
            [{ kind: `landed`, landed: true, held: true }],
            [{ kind: `error`, code: `provider-outage`, message: `Down.`, autoResume: `available` }],
            [lowMemory],
            [{ ...lowMemory, held: { ran: false } }],
            [{ kind: `error`, code: `claude-token-refused`, message: `Token refused.`, autoResume: `scheduled` }, { kind: `error`, message: `401.` }],
        ];
        const rows = events.flatMap((turn) => foldTurn(openingOf(`go`), turn, `stopped`)).filter((row) => row.noticeCode !== undefined);
        expect(rows.filter((row) => sandboxNoticeOf(row) === undefined)).toEqual([]);
        expect(new Set(rows.map((row) => row.noticeCode?.code))).toEqual(
            new Set([`synced`, `compacted`, `intoParent`, `intoParentClash`, `landHeld`, `outageWaiting`, `memoryHeld`, `kept`, `renewalWithdrawn`, `failed`, `stopped`]),
        );
    });

    // Every failure code the wire names, and none at all, folds to a failure row this build reads back: the class of row
    // a reader had to recognise by its words cannot be written. A code added to the wire is held to it here.
    it(`folds every failure, attended or not, ran or not, to a coded failure row`, () => {
        const codes: readonly (AgentErrorCode | undefined)[] = [...AgentErrorCodeSchema.options, undefined];
        const ran: AgentEvent = { kind: `tool_call`, id: `t1`, name: `Edit`, category: `edit`, status: `completed` };
        for (const code of codes) {
            const frame: AgentEvent = { kind: `error`, message: `Words.`, code };
            for (const events of [[frame], [{ ...frame, unattended: true }], [{ ...frame, held: { ran: false } }], [ran, frame]]) {
                const failure = foldTurn(openingOf(`go`), events, `settled`).at(-1);
                expect({ code, coded: failure?.role === `notice` && sandboxNoticeOf(failure)?.code !== undefined }).toEqual({ code, coded: true });
            }
        }
    });

    // A newer sandbox's code must not cost an older app the whole page: the row parses, and the reader draws its words.
    it(`reads a row whose code this build does not know, and one written before rows carried codes`, () => {
        const newer: TranscriptRow = { role: `notice`, text: `Something new happened.`, noticeCode: { code: `somethingNew`, params: { count: 2 } } };
        expect(TranscriptRowSchema.parse(newer)).toEqual(newer);
        expect(sandboxNoticeOf(newer)).toBeUndefined();
        expect(TranscriptRowSchema.parse({ role: `notice`, text: `Stopped.` })).toEqual({ role: `notice`, text: `Stopped.` });
        expect(sandboxNoticeOf({ noticeCode: { code: `landConflict`, params: { files: `three` } } })).toBeUndefined();
    });
});

// A runtime's frames carry no clock; the live fold stamps what it folds, so a stored record can say when each call ran
// and how long it took. A fold without a clock (a replay, these tests above) stamps nothing.
describe("TranscriptFold with a clock", () => {
    const ticking = (): (() => number) => {
        let now = SENT_AT;
        return () => (now += 1000);
    };

    it("stamps each card's start and the arrival of its result, and each assistant and notice row's opening", () => {
        const fold = new TranscriptFold(openingOf("run"), ticking());
        for (const event of [
            { kind: "delta", text: "running" },
            { kind: "tool_call", id: "t1", name: "Bash", category: "execute", status: "in_progress", target: "pnpm test" },
            { kind: "tool_call_update", id: "t1", content: [{ type: "text", text: "partial" }] },
            { kind: "tool_call_update", id: "t1", status: "failed", content: [{ type: "text", text: "1 failed" }], exitCode: 1 },
            // Re-sending a final status does not move when the result arrived.
            { kind: "tool_call_update", id: "t1", status: "failed" },
            { kind: "compact", trigger: "auto" },
        ] satisfies AgentEvent[]) {
            fold.apply(event);
        }
        const [user, assistant, notice] = fold.rows;
        expect(user).toEqual(userRow("run", SENT_AT, []));
        expect(assistant?.openedAt).toBe(SENT_AT + 1000);
        expect(assistant?.tools).toEqual([
            {
                id: "t1",
                name: "Bash",
                category: "execute",
                status: "failed",
                target: "pnpm test",
                content: [{ type: "text", text: "1 failed" }],
                startedAt: SENT_AT + 2000,
                endedAt: SENT_AT + 3000,
                exitCode: 1,
            },
        ]);
        expect(notice).toMatchObject({ role: "notice", openedAt: SENT_AT + 4000 });
        // Every stamp survives the schema a stored record is read back through.
        expect(fold.rows.map((row) => TranscriptRowSchema.parse(row))).toEqual(fold.rows);
    });

    it("dates a call that arrives already finished to the moment it was seen, and a nested call like any other", () => {
        const fold = new TranscriptFold(openingOf("look"), ticking());
        fold.apply({ kind: "tool_call", id: "a1", name: "Agent", category: "other", status: "in_progress", input: '{"prompt":"look"}' });
        const [patch] = fold.apply({ kind: "tool_call", id: "r1", name: "Read", category: "read", status: "completed", parentToolUseId: "a1" });
        expect(patch).toMatchObject({ op: "tool", tool: { id: "r1", startedAt: SENT_AT + 3000, endedAt: SENT_AT + 3000 }, parent: "a1" });
        expect(fold.rows[1]?.tools?.[0]).toMatchObject({ input: '{"prompt":"look"}', startedAt: SENT_AT + 2000 });
    });

    it("carries a command's own description onto its card, through the schema a stored record is read back with", () => {
        const fold = new TranscriptFold(openingOf("look"), ticking());
        fold.apply({ kind: "tool_call", id: "b1", name: "Bash", category: "execute", status: "in_progress", target: "git status", description: "Show working tree status" });
        expect(fold.rows[1]?.tools?.[0]).toMatchObject({ target: "git status", description: "Show working tree status" });
        expect(fold.rows.map((row) => TranscriptRowSchema.parse(row))).toEqual(fold.rows);
    });

    it("keeps a daemon-written row's own moment, and never stamps a user's row", () => {
        const fold = new TranscriptFold(openingOf("go"), ticking());
        fold.note({ role: "notice", text: "kept", openedAt: 7 });
        fold.apply({ kind: "steer", text: "and this", sentAt: SENT_AT + 5 });
        expect(fold.rows.slice(1)).toEqual([
            { role: "notice", text: "kept", openedAt: 7 },
            { role: "user", text: "and this", sentAt: SENT_AT + 5 },
        ]);
    });
});

// The pile one disabled organization left on 2026-10-28: the peer's message, a rebase, then a refusal, its re-send, the
// same refusal again and the move that got it through, each a row of its own. One problem is one row: the run is found
// over the rows as stored, the last of it drawn and every attempt behind its details.
describe("transcriptIncidents", () => {
    const ORG_OFF = "Your organization has disabled Claude subscription access for Claude Code";
    const refusal = { kind: "error", code: "claude-not-entitled", message: ORG_OFF, held: { ran: false } } as const satisfies AgentEvent;
    // A turn refused at the door, folded as the daemon folds it, on its clock.
    const refusedAt = (at: number): TranscriptRow => {
        const fold = new TranscriptFold([], () => at);
        fold.apply(refusal);
        return fold.rows.at(-1)!;
    };
    const resent = (): TranscriptRow => {
        const disclosure = resumeDisclosure(RESUME_NOTES.door);
        if (disclosure?.kind !== "notice") {
            throw new Error("the door re-run is disclosed as a notice");
        }
        return resumeNoticeRow(disclosure);
    };
    const moved = accountMovedRow({ why: "refused", from: "Work", to: "radarsu@gmail.com", said: ORG_OFF });
    const peer: TranscriptRow = { role: "notice", text: "Message from another conversation", agentWords: { kind: "peer", from: "stout-raven-owob", sent: "look" } };
    const rebased: TranscriptRow = { role: "notice", text: "rebased", noticeCode: { code: "synced", params: { commits: 53 } } };

    it("folds a refusal, its re-sends, the same refusal again and the move that ended it into one row", () => {
        const rows = [peer, rebased, refusedAt(1_000), resent(), refusedAt(2_000), resent(), moved];
        expect(transcriptIncidents(rows)).toEqual([
            {
                from: 2,
                to: 6,
                attempts: [
                    { at: 1_000, said: ORG_OFF },
                    { at: 2_000, said: ORG_OFF },
                ],
                resolved: true,
                wakes: [],
            },
        ]);
    });

    // THE FAILURE THIS PREVENTS: the same sentence twice, a row apart, read as two problems.
    it("never leaves two identical refusals side by side as two rows", () => {
        expect(transcriptIncidents([refusedAt(1), refusedAt(2)])).toEqual([
            { from: 0, to: 1, attempts: [{ at: 1, said: ORG_OFF }, { at: 2, said: ORG_OFF }], resolved: false, wakes: [] },
        ]);
    });

    // A re-send still in flight is the latest word: the turn is being tried again, which the refusal under it no longer says.
    it("draws a re-send in flight as the run's last row, unresolved", () => {
        expect(transcriptIncidents([refusedAt(1), resent()])).toEqual([{ from: 0, to: 1, attempts: [{ at: 1, said: ORG_OFF }], resolved: false, wakes: [] }]);
    });

    it("leaves a lone refusal, a lone move and the rows around a run as they are", () => {
        expect(transcriptIncidents([peer, refusedAt(1)])).toEqual([]);
        expect(transcriptIncidents([moved])).toEqual([]);
        // The person's own words between two refusals are part of the story: neither run reaches across them.
        expect(transcriptIncidents([refusedAt(1), userRow("again", SENT_AT, []), refusedAt(2)])).toEqual([]);
    });

    // A different refusal is a different problem, and a memory hold has a row of its own that asks its own question.
    it("starts again at a different refusal, and never folds a memory hold", () => {
        const rowOf = (event: Extract<AgentEvent, { kind: "error" }>): TranscriptRow => {
            const fold = new TranscriptFold([]);
            fold.apply(event);
            return fold.rows.at(-1)!;
        };
        const spent = rowOf({ kind: "error", code: "trial-exhausted", message: "The free trial is spent.", held: { ran: false } });
        const memory = rowOf({ kind: "error", code: "sandbox-memory-low", message: "Sandbox memory is low.", held: { ran: false } });
        const rows = [refusedAt(1), spent, spent, memory, memory];
        expect(transcriptIncidents(rows).map(({ from, to }) => [from, to])).toEqual([[1, 2]]);
    });

    // A provider refusing an account it no longer serves answers as a failure of its own, with nothing run between two.
    it("folds the same coded failure twice running, and leaves an uncoded one be", () => {
        const failed = (code: AgentErrorCode | undefined): TranscriptRow => ({
            role: "notice",
            text: "refused",
            noticeCode: code === undefined ? { code: "failed", params: { message: "refused" } } : { code: "failed", params: { message: "refused", error: code } },
        });
        expect(transcriptIncidents([failed("account-not-entitled"), failed("account-not-entitled")])).toMatchObject([{ from: 0, to: 1 }]);
        expect(transcriptIncidents([failed(undefined), failed(undefined)])).toEqual([]);
    });

    // What the conversation was asked, another sandbox's task as much as a person's, is never folded behind the refusal.
    it("keeps another sandbox's words drawn above the refusals they met", () => {
        const task = asSandboxWords(userRow(sandboxTaskPrompt({ label: "lab", address: "lab.example.com", task: "Cut the film.", hops: 0 }), SENT_AT, []));
        expect(transcriptIncidents([task, refusedAt(1), refusedAt(2)])).toMatchObject([{ from: 1, to: 2, wakes: [] }]);
        expect(transcriptIncidents([refusedAt(1), task, refusedAt(2)])).toEqual([]);
    });

    // THE BURST THIS PREVENTS (2026-11-23): one wall while a fleet of subagents reports back, each report waking the
    // conversation into the same refusal, left report, refusal, report, refusal down the column: one row now.
    it("folds the subagent reports a wall turned away into its run, and names them", () => {
        const report = (title: string): TranscriptRow => ({
            role: "notice",
            text: `Subagent "${title}" failed.`,
            agentWords: { kind: "child", from: `sub-${title}`, title, failed: true, sent: "report" },
        });
        const rows = [userRow("go", SENT_AT, []), report("a"), refusedAt(1), report("b"), refusedAt(2), report("c"), report("d"), refusedAt(3)];
        expect(transcriptIncidents(rows)).toEqual([
            {
                from: 1,
                to: 7,
                attempts: [
                    { at: 1, said: ORG_OFF },
                    { at: 2, said: ORG_OFF },
                    { at: 3, said: ORG_OFF },
                ],
                resolved: false,
                wakes: [1, 3, 5, 6],
            },
        ]);
    });

    // A wake after the run's last refusal is the attempt still in flight: the latest word, drawn as itself. One wake and
    // the refusal it met are two rows, as before; two wakes the one refusal turned away fold.
    it("leaves the wake in flight, and one wake with its refusal, as rows of their own", () => {
        const watch: TranscriptRow = { role: "notice", text: "The watch fired", watchWake: { outcome: "met", note: "CI", elapsed: "3m", sent: "fired" } };
        expect(transcriptIncidents([refusedAt(1), peer, refusedAt(2), watch])).toMatchObject([{ from: 0, to: 2, wakes: [1] }]);
        expect(transcriptIncidents([peer, refusedAt(1)])).toEqual([]);
        expect(transcriptIncidents([peer, watch, refusedAt(1)])).toMatchObject([{ from: 0, to: 2, wakes: [0, 1] }]);
        // Never reaches back into the run before it.
        expect(transcriptIncidents([refusedAt(1), refusedAt(2), peer, refusedAt(3)]).map(({ from, to }) => [from, to])).toEqual([[0, 3]]);
    });

    // A person's pick in the composer is the editor's own line, which the sandbox cannot code: the reader names it.
    it("ends a run on a row the reader says resolved it", () => {
        const switched: TranscriptRow = { role: "notice", text: "Switched to the radarsu@gmail.com account" };
        expect(transcriptIncidents([refusedAt(1), resent(), refusedAt(2), switched], (row) => row === switched)).toMatchObject([{ from: 0, to: 3, resolved: true }]);
        expect(transcriptIncidents([refusedAt(1), switched])).toEqual([]);
    });

    // The move's own row names both accounts by name, and says it in a code the reader words in its own language.
    it("words the move with both accounts' names, and codes it", () => {
        expect(moved).toEqual({
            role: "notice",
            text: "Ran on radarsu@gmail.com: Work's plan or organization doesn't allow it.",
            noticeCode: { code: "accountMoved", params: { why: "refused", from: "Work", to: "radarsu@gmail.com", said: ORG_OFF } },
        });
        expect(sandboxNoticeOf(accountMovedRow({ why: "cold", from: "Work", to: "Home" }))).toEqual({ code: "accountMoved", params: { why: "cold", from: "Work", to: "Home" } });
    });
});


test.each(["settled", "stopped"] as const)("%s interrupts open top-level and nested calls and leaves completed calls intact", (ending) => {
    const fold = new TranscriptFold([], () => 123);
    fold.apply({ kind: "tool_call", id: "parent", name: "Agent", category: "execute", status: "in_progress" });
    fold.apply({ kind: "tool_call", id: "nested", name: "Bash", category: "execute", status: "pending", parentToolUseId: "parent" });
    fold.apply({ kind: "tool_call", id: "done", name: "Read", category: "read", status: "completed" });
    fold.finish(ending);
    expect(fold.rows[0]?.tools).toMatchObject([
        { id: "parent", status: "interrupted", endedAt: 123, children: [{ id: "nested", status: "interrupted", endedAt: 123 }] },
        { id: "done", status: "completed" },
    ]);
});
