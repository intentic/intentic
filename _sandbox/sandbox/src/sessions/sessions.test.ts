import { IN_MEMORY } from "@intentic/base/sqlite";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { RESUME_NOTES, withResumeNote } from "@intentic/sandbox-contract/events/resume";
import { SNIPPET_CHARS } from "@intentic/sandbox-contract/schemas/agent-search";
import { withRuntimeHistory } from "./vocabulary/runtime-history.js";
import { withAttachmentNote } from "./vocabulary/attachment-note.js";
import { LANDING_CHECKS_NOTE } from "../agent/prompt/checks-note.js";
import { composeWirePrompt } from "../agent/prompt/turn-preamble.js";
import {
    createRecentSessions,
    listWorkspaceSessions,
    readWorkspaceSession,
    readWorkspaceSessionTail,
    searchWorkspaceSessions,
    sessionNaming,
} from "./sessions.js";
import { openSearchIndex } from "./search/search-index.js";
import { readSessionLines } from "./search/transcript-search.js";
import { SPAWN_NOTE_HEADER, SPAWN_NOTE_TITLE } from "./vocabulary/prompt-envelope.js";

// Fakes the SDK store: `listSessions` is newest-first, `getSessionMessages` returns Anthropic-shaped turns.
const listSessions = jest.fn();
const getSessionMessages = jest.fn();
const getSessionInfo = jest.fn();
jest.doMock("@anthropic-ai/claude-agent-sdk", () => ({ listSessions, getSessionMessages, getSessionInfo }));

// A first prompt as the SDK's `listSessions` really hands it over (`firstPrompt`, and `summary` with no title): every
// newline a space, trimmed, cut at 200 characters. A mock that kept the newlines let a title come out right for a
// reason production never has.
const listed = (prompt: string): string => {
    const flat = prompt.replaceAll("\n", " ").trim();
    return flat.length > 200 ? `${flat.slice(0, 200).trim()}…` : flat;
};

// Messages as the store holds them; `at` stamps one with the ISO text the SDK hands back.
interface Stored {
    readonly type: "user" | "assistant";
    readonly message: { readonly content: unknown };
    readonly timestamp?: string;
    readonly origin?: { readonly kind: string };
    readonly isCompactSummary?: boolean;
}
const user = (content: unknown): Stored => ({ type: "user", message: { content } });
const agent = (...content: readonly object[]): Stored => ({ type: "assistant", message: { content } });
const text = (said: string) => ({ type: "text", text: said });
const use = (id: string, name: string, input: object) => ({ type: "tool_use", id, name, input });
const result = (id: string, content: unknown, failed = false): Stored =>
    user([{ type: "tool_result", tool_use_id: id, content, ...(failed ? { is_error: true } : {}) }]);
const at = (ms: number, message: Stored): Stored => ({ ...message, timestamp: new Date(ms).toISOString() });

const restored = (...messages: readonly Stored[]) => {
    getSessionMessages.mockResolvedValue(messages);
    return readWorkspaceSession(WORKSPACE_ROOT, "s0");
};
const tailSince = (since: number, ...messages: readonly Stored[]) => {
    getSessionMessages.mockResolvedValue(messages);
    return readWorkspaceSessionTail(WORKSPACE_ROOT, "s0", since);
};

// Seeds `n` sessions newest-first as `<tag>0..<tag>{n-1}`, titled "chat N" and bodied "body <id>" so a query can target
// one precisely. `tag` namespaces each test's session ids.
const seed = (tag: string, n: number): void => {
    listSessions.mockResolvedValue(Array.from({ length: n }, (_, i) => ({ sessionId: `${tag}${i}`, customTitle: `chat ${i}`, lastModified: n - i })));
    getSessionMessages.mockImplementation(async (id: string) => [user(`body ${id}`)]);
};

// Mirrors production's two steps: backfill reads the SDK store into the index, then search reads only the index. Fresh
// instances per call, so no test inherits another's rows via the list's short TTL.
const indexed = async () => {
    const index = openSearchIndex(IN_MEMORY);
    const recent = createRecentSessions(WORKSPACE_ROOT);
    for (const session of await recent()) {
        await index.put(session.id, "session", String(session.updatedAt), await readSessionLines(WORKSPACE_ROOT, session.id));
    }
    return (query: string, caseSensitive = false) => searchWorkspaceSessions(recent, query, caseSensitive, index.search);
};
const searchOver = (title: string, ...messages: readonly Stored[]) => {
    listSessions.mockResolvedValue([{ sessionId: "s0", customTitle: title, lastModified: 1 }]);
    getSessionMessages.mockResolvedValue(messages);
    return indexed();
};

// recent() caches its list for 400ms, sharing summary objects across queries in that window; a written snippet leaked
// into the next one.
test("a prompt match reports the line it hit, a title match reads no session file, and neither rides along on the next", async () => {
    seed("p", 12);
    const search = await indexed();
    expect(await search("body p11")).toMatchObject([{ id: "p11", snippet: { text: "body p11", speaker: "user", messages: 1 } }]);
    getSessionMessages.mockClear();
    const byTitle = await search("chat 11");
    expect(byTitle.map((session) => session.id)).toEqual(["p11"]);
    expect(byTitle[0]?.snippet).toBeUndefined();
    expect(getSessionMessages).not.toHaveBeenCalled();
});

test("assistant prose matches as the agent's; thinking and tool output never match", async () => {
    const search = await searchOver(
        "chat",
        user("check the config"),
        agent({ type: "thinking", thinking: "the caller might be readWorkspaceSession" }, text("landAgent lives in laneDrop.ts"), use("t1", "Bash", { command: "rg landAgent" })),
        result("t1", "grep found landAgent 214 times"),
    );
    expect((await search("landAgent")).map((session) => session.snippet)).toEqual([{ text: "landAgent lives in laneDrop.ts", speaker: "agent", messages: 1 }]);
    expect(await search("readWorkspaceSession")).toEqual([]);
    expect(await search("214 times")).toEqual([]);
});

// The daemon staples a readiness preamble onto a prompt's front and an attachment note onto its end (agent.routes.ts);
// both are protocol, so matching them would make "dependencies" or "attached" hit almost every session.
test("the injected preamble and attachment note are not searchable text", async () => {
    const notice = "Dependencies are NOT installed for the following projects, so their type-checks, linters and tests cannot work yet";
    const search = await searchOver("chat", user(`${notice}\n\n---\n\n${withAttachmentNote("rename the lane", ["/work/shot.png"])}`));
    expect(await search("Dependencies are NOT")).toEqual([]);
    expect(await search("shot.png")).toEqual([]);
    expect((await search("rename the lane")).map((session) => session.id)).toEqual(["s0"]);
});

// The same case-sensitivity switch as the board's cards, since these rows are listed under them; a mismatch would be
// one search field with two rules.
test("match case narrows both the title and the transcript", async () => {
    const search = await searchOver("FROM the top", user("the landAgent bug"));
    const hits = async (query: string, caseSensitive: boolean) => (await search(query, caseSensitive)).length;
    expect([await hits("from the top", false), await hits("from the top", true), await hits("FROM the top", true)]).toEqual([1, 0, 1]);
    expect([await hits("landagent", true), await hits("landAgent", true)]).toEqual([0, 1]);
});

// Windowed around the hit, not truncated from the front, with newlines collapsed so one match can't push a lane's whole
// line off screen.
test("a long prompt is windowed around the hit rather than cut from the start", async () => {
    const search = await searchOver("chat", user(`${"filler ".repeat(40)}\n\nthe landAgent bug\n\n${"more ".repeat(40)}`));
    const snippet = (await search("landagent"))[0]?.snippet?.text ?? "";
    expect(snippet).toMatch(/^…[^\n]*the landAgent bug[^\n]*…$/u);
    expect(snippet.length).toBeLessThanOrEqual(SNIPPET_CHARS + 2);
});

test("runtime-handoff search indexes what both sides said before the switch, but not the protocol", async () => {
    const carried = withRuntimeHistory("Continue.", [
        { role: "user", text: "Investigate the blank chat." },
        { role: "assistant", text: "I will inspect replayStoredSession." },
    ]);
    const search = await searchOver("chat", user(carried));
    expect(await search("blank chat")).toHaveLength(1);
    expect((await search("replayStoredSession"))[0]?.snippet).toEqual({ text: "I will inspect replayStoredSession.", speaker: "agent", messages: 1 });
    expect(await search("another AI runtime")).toEqual([]);
});

// The search reads a user message as its turn was queued: a re-run's note is part of that, the preamble never is.
test("a re-run's prompt is searchable as its turn was queued, re-run note included", async () => {
    const spawning = { title: SPAWN_NOTE_TITLE, text: `${SPAWN_NOTE_HEADER}\n\nStart one.` };
    getSessionMessages.mockResolvedValue([user(composeWirePrompt([spawning], withResumeNote("ship the parser", RESUME_NOTES.restart)))]);
    expect(await readSessionLines(WORKSPACE_ROOT, "s0")).toEqual([{ text: `${RESUME_NOTES.restart} ship the parser`, speaker: "user" }]);
});

// The SDK stores a turn's prose/tool_use blocks on one assistant message, with their results on the synthetic user
// message that follows. A result reads by the live stream's rule: a picture is the file it came from, and an edit keeps
// the diff of its call over the "file updated" that answered it.
test("rebuilds the turn's tool cards, settled by their results", async () => {
    const messages = await restored(
        user("fix the config"),
        agent(
            { type: "thinking", thinking: "check it first" },
            text("Reading the config."),
            use("t1", "Read", { file_path: `${WORKSPACE_ROOT}/shots/after.png` }),
            use("t2", "Bash", { command: "ls" }),
            use("t3", "Edit", { file_path: `${WORKSPACE_ROOT}/a.ts`, old_string: "one", new_string: "two" }),
            use("t4", "Bash", { command: "sleep 100" }),
        ),
        result("t1", [{ type: "image", source: { type: "base64", media_type: "image/png", data: "iVBOR" } }]),
        result("t2", "boom", true),
        result("t3", "The file has been updated."),
        agent(text("Done.")),
    );
    expect(messages.map(({ role, text: said, thinking }) => [role, said, thinking])).toEqual([
        ["user", "fix the config", undefined],
        ["assistant", "Reading the config.", "check it first"],
        ["assistant", "Done.", undefined],
    ]);
    // The last call's result never arrived, and its turn is over.
    expect(messages[2]?.tools?.map((tool) => [tool.name, tool.status, tool.content])).toEqual([
        ["Read", "completed", [{ type: "image", path: "shots/after.png" }]],
        ["Bash", "failed", [{ type: "text", text: "boom" }]],
        ["Edit", "completed", [{ type: "diff", path: "a.ts", oldText: "one", newText: "two" }]],
        ["Bash", "interrupted", undefined],
    ]);
});

test("rebuilds task checklist from TaskCreate and TaskUpdate tool calls rather than emitting tool cards", async () => {
    const messages = await restored(
        user("refactor the code"),
        agent(text("Planning work."), use("tc1", "TaskCreate", { subject: "Step 1", activeForm: "Doing step 1" })),
        result("tc1", "Task #1 created successfully: Step 1"),
        agent(use("tu1", "TaskUpdate", { taskId: "1", status: "in_progress" }), use("t1", "Read", { file_path: "/work/config.ts" })),
        result("t1", "export const ok = true;"),
    );
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "assistant"]);
    expect(messages[2]?.todos).toEqual([{ content: "Step 1", status: "in_progress", activeForm: "Doing step 1" }]);
    expect(messages[2]?.tools?.map((tool) => tool.name)).toEqual(["Read"]);
});

const option = (label: string) => ({ label, description: label.toLowerCase() });

// The store never saw the live `question` frame or its reply; the card is rebuilt purely from the ask tool's call (the
// questions) and result (the picks), placed one frame ahead of the call, closing the bubble the prose opened.
test("rebuilds the question a turn asked, and the picks that answered it, from the ask tool's call", async () => {
    const questions = [{ question: "Which?", header: "Pick", multiSelect: true, options: [option("A"), option("B")] }];
    const messages = await restored(
        user("choose"),
        agent(text("Two ways."), use("ask-1", "mcp__ui__ask", { questions })),
        result("ask-1", "The user answered:\n- Pick: A, B"),
        agent(text("Both it is.")),
    );
    expect(messages.map((message) => message.text)).toEqual(["choose", "Two ways.", "", "Both it is."]);
    expect(messages[2]?.question).toEqual({ requestId: "ask-1", questions, status: "answered", answers: { "Which?": ["A", "B"] } });
    expect(messages[3]?.tools?.map((tool) => [tool.name, tool.status])).toEqual([["mcp__ui__ask", "completed"]]);
});

// A question nobody answered is nobody's decision once its turn is over, read back as the live fold froze it when that turn
// ended (TranscriptFold.finish): offered as still open, it would take an answer that goes nowhere.
test("reads a dismissed question back as cancelled, and one with no result as frozen like a settled turn's", async () => {
    const questions = [{ question: "Which?", header: "Pick", multiSelect: false, options: [option("A")] }];
    const messages = await restored(
        user("choose"),
        agent(use("ask-1", "AskUserQuestion", { questions })),
        result("ask-1", "The user dismissed the questions without answering and stopped the turn. STOP what you are doing and wait for them to say how to proceed."),
        agent(use("ask-2", "AskUserQuestion", { questions })),
    );
    expect(messages.flatMap((message) => message.question?.status ?? [])).toEqual(["cancelled", "cancelled"]);
    expect(messages.at(-1)?.tools?.[0]?.status).toBe("interrupted");
});

// The SDK files a fresh assistant message around every content block, so three calls between two sentences are stored
// as three lone tool_use messages, each followed by its own tool_result message.
test("calls stored one per assistant message restore as one run, not one bubble each", async () => {
    const messages = await restored(
        user("plan the work"),
        agent({ type: "thinking", thinking: "look around first" }),
        ...["t1", "t2", "t3"].flatMap((id) => [agent(use(id, "Bash", { command: `echo ${id}` })), result(id, id)]),
        agent(text("Found it.")),
    );
    expect(messages).toMatchObject([{ role: "user" }, { role: "assistant", text: "Found it.", thinking: "look around first" }]);
    expect(messages[1]?.tools?.map((tool) => tool.status)).toEqual(["completed", "completed", "completed"]);
});

// The provider's store keeps the daemon's resent prompt verbatim (note and all), so a re-run reads back as the same
// message twice unless folded into an interruption, matching the daemon's own record.
test("a re-run in the provider's store reads as the interruption, not as the message twice", async () => {
    const messages = await restored(user("ship the parser"), agent(text("on it")), user(withResumeNote("ship the parser", RESUME_NOTES.auth)), agent(text("picking back up")));
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "notice", "assistant"]);
    expect(messages[2]?.noticeCode).toEqual({ code: "resumed", params: { reason: "auth" } });
});

test("a compacted chain's summary restores as the compaction notice the live turn showed, not as the user's words", async () => {
    const summary = { ...user("This session is being continued from a previous conversation."), isCompactSummary: true };
    expect(await restored(summary, user("audit the rail"))).toEqual([
        { role: "notice", text: "Context compacted to free up space.", noticeCode: { code: "compacted" } },
        { role: "user", text: "audit the rail" },
    ]);
});

// An archived agent's transcript is keyed by a retired worktree path the dir-scoped search no longer reaches, so the
// read falls back to an all-projects search instead of reporting it empty.
test("a session outside the dir scope is found by the all-projects fallback", async () => {
    getSessionMessages.mockImplementation(async (_id: string, options?: { dir?: string }) => (options?.dir !== undefined ? [] : [user("archived words")]));
    expect(await readWorkspaceSession(WORKSPACE_ROOT, "s0")).toEqual([{ role: "user", text: "archived words" }]);
});

// The daemon prepends readiness notes to the prompt it stores; restore strips them from the user's words but keeps them
// as a separate, openable note on the message.
test("restore takes an injected turn preamble off the user's words and keeps it on the message", async () => {
    const notice = "Dependencies are NOT installed for the following projects, so their type-checks, linters and tests cannot work yet:\n- intentic: run `pnpm install` there first.";
    expect(await restored(user(`${notice}\n\n---\n\nfix the config`))).toEqual([
        { role: "user", text: "fix the config", notes: [{ title: "Dependencies aren't installed yet", text: notice }] },
    ]);
});

test("restores runtime-handoff history as ordinary bubbles", async () => {
    const history = [
        { role: "user" as const, text: "Investigate the blank chat." },
        { role: "assistant" as const, text: "I will trace hydration." },
        { role: "user" as const, text: "What model are you?" },
    ];
    expect(await restored(user(withRuntimeHistory("Continue.", history)), agent(text("Continuing now.")))).toEqual([
        ...history,
        { role: "user", text: "Continue." },
        { role: "assistant", text: "Continuing now." },
    ]);
});

// Exists for the boot pass recovering a turn the daemon died under; returning more than that turn would duplicate
// turns the record already holds, and a turn that died before the store wrote its prompt has an earlier one at the end.
test("the tail is the turn begun at `since`, or nothing where the store never reached it", async () => {
    const stored = [at(1_000, user("ship the parser")), at(2_000, agent(text("shipped"))), at(5_000, user("now the printer"))];
    const messages = await tailSince(
        4_000,
        ...stored,
        at(6_000, agent(use("t1", "Read", { file_path: "a.ts" }))),
        at(7_000, result("t1", "export const a = 1;")),
        at(8_000, agent(use("t2", "Bash", { command: "pnpm test" }))),
    );
    expect(messages.map((message) => message.text)).toEqual(["now the printer", ""]);
    expect(messages[1]?.tools?.map((tool) => [tool.name, tool.status])).toEqual([
        ["Read", "completed"],
        ["Bash", "interrupted"],
    ]);
    expect(await tailSince(6_000, ...stored)).toEqual([]);
});

// A long turn waiting on background agents takes each one's report as a stored user message; cutting at the last of
// them recovered only the final report and the reply to it, and lost the prompt and the hour of work before it.
test("a task notification mid-turn opens no tail and is no user row: the turn is recovered from its own prompt", async () => {
    expect(
        await tailSince(
            1_000,
            at(1_000, user("sweep the catch sites")),
            at(2_000, agent(text("Fanning out ten agents."))),
            at(3_000, { ...user("<task-notification>\n<status>completed</status>\n</task-notification>"), origin: { kind: "task-notification" } }),
            at(4_000, agent(text("The first agent has finished."))),
        ),
    ).toEqual([
        { role: "user", text: "sweep the catch sites" },
        { role: "assistant", text: "Fanning out ten agents." },
        { role: "assistant", text: "The first agent has finished." },
    ]);
});

// A re-run starts a turn of its own, opened by its resume note, which restores as a muted line with no user row; the
// attempt it replaced predates it and is not recovered twice.
test("a re-run's resume note opens the tail, so the turn it replaced is not recovered twice", async () => {
    const messages = await tailSince(
        4_000,
        at(1_000, user("ship the parser")),
        at(2_000, agent(text("on it"))),
        at(5_000, user(withResumeNote("ship the parser", RESUME_NOTES.outage))),
        at(6_000, agent(text("picking back up"))),
    );
    expect(messages.map((message) => [message.role, message.text])).toEqual([
        ["notice", expect.any(String)],
        ["assistant", "picking back up"],
    ]);
});

// The first turn on a switched account opens a fresh session with the record's own rows folded into its prompt. A
// restart under that turn recovered the fold as rows of their own, appending a second copy of the conversation's end,
// "[used: …]" trailers and all, to the record that already held it. The envelope wraps a re-run's resume note, so the
// note sits behind the transcript, not at the prompt's start.
test.each([
    ["the typed prompt", "Continue", { role: "user" as const, text: "Continue" }],
    [
        "a switched re-run's notice",
        withResumeNote("Continue", RESUME_NOTES.switched),
        { role: "notice" as const, text: expect.any(String), noticeCode: { code: "resumed" as const, params: { reason: "switched" as const } } },
    ],
    [
        "an answered park's answer, the restart its note",
        withResumeNote("the second option", RESUME_NOTES.answered),
        { role: "user" as const, text: "the second option", notes: [{ title: expect.any(String), text: RESUME_NOTES.answered }] },
    ],
])("a handoff turn's tail keeps %s, never the history its envelope carried", async (_what, prompt, opening) => {
    const carried = [
        { role: "user" as const, text: "port the edge" },
        {
            role: "assistant" as const,
            text: "Porting it.",
            tools: [{ id: "t1", name: "Bash", category: "execute" as const, status: "completed" as const, target: "cargo test" }],
        },
    ];
    const tail = await tailSince(4_000, at(5_000, user(withRuntimeHistory(prompt, carried))), at(6_000, agent(text("Picking the port back up."))));
    expect(tail).toEqual([opening, { role: "assistant", text: "Picking the port back up." }]);
});

describe("a history row's title", () => {
    // The listed row of a session with no title of its own, its opening message readable or not. `summary` is required on
    // SDKSessionInfo, and with no title to show the SDK fills it with this same raw prompt.
    const titled = async (prompt: string): Promise<string | undefined> => {
        listSessions.mockResolvedValue([{ sessionId: "s0", summary: listed(prompt), firstPrompt: listed(prompt), lastModified: 1 }]);
        getSessionMessages.mockResolvedValue([user(prompt)]);
        return (await listWorkspaceSessions(WORKSPACE_ROOT))[0]?.title;
    };
    const NOTICE = "Dependencies are NOT installed for the following projects, so their type-checks, linters and tests cannot work yet";
    const carried = [
        { role: "user" as const, text: "Investigate the blank chat." },
        { role: "assistant" as const, text: "I will trace hydration." },
    ];

    it.each([
        ["the words behind an injected notice", `${NOTICE}\n\n---\n\nfix the config`, "fix the config"],
        ["the words before an attachment note", withAttachmentNote("what is wrong here?", [`${WORKSPACE_ROOT}/shots/before.png`]), "what is wrong here?"],
        // Sent again, an attachment-only message is its re-run note, then the attachment note: still nothing typed.
        ["the files of a re-sent message without words", withAttachmentNote(withResumeNote("", RESUME_NOTES.door), [`${WORKSPACE_ROOT}/shots/before.png`]), "before.png"],
        // Flattened, a handoff's carried transcript can't be told from the words after it; the opening message still can.
        ["the conversation's first words, over a handoff's", composeWirePrompt([LANDING_CHECKS_NOTE], withRuntimeHistory("Continue.", carried)), "Investigate the blank chat."],
        // Cut where the SDK's own list would cut it, so a title from either side reads alike.
        [
            "a handoff's prompt as queued, where nobody spoke before it",
            withRuntimeHistory(withResumeNote("Continue.", RESUME_NOTES.switched), carried.slice(1)),
            listed(withResumeNote("Continue.", RESUME_NOTES.switched)),
        ],
    ])("is %s", async (_what, prompt, title) => {
        expect(await titled(prompt)).toBe(title);
    });

    // The checks note alone runs past the SDK's cut, so the listed first prompt holds none of the user's words: the row is
    // titled from the opening message as stored, and that file is read once however often the list is asked for.
    const CUT = composeWirePrompt([LANDING_CHECKS_NOTE], "Map the pirate ship's decks");

    it("comes from the opening message, read once, where the notes ran past the SDK's cut", async () => {
        expect(listed(CUT)).not.toContain("pirate");
        listSessions.mockResolvedValue([{ sessionId: "cut", summary: listed(CUT), firstPrompt: listed(CUT), lastModified: 1 }]);
        getSessionMessages.mockReset();
        getSessionMessages.mockResolvedValue([user(CUT)]);
        const naming = sessionNaming();
        for (let asked = 0; asked < 2; asked += 1) {
            expect((await listWorkspaceSessions(WORKSPACE_ROOT, naming))[0]?.title).toBe("Map the pirate ship's decks");
        }
        expect(getSessionMessages).toHaveBeenCalledTimes(1);
    });

    it("is New chat, never the daemon's notes or a blank, where nothing can be read", async () => {
        listSessions.mockResolvedValue([
            { sessionId: "unread", summary: listed(CUT), firstPrompt: listed(CUT), lastModified: 2 },
            // The SDK's own shape for an unreadable session file: a required `summary`, empty, and no other field.
            { sessionId: "unreadable", summary: "", lastModified: 1 },
        ]);
        getSessionMessages.mockRejectedValueOnce(new Error("EACCES"));
        expect((await listWorkspaceSessions(WORKSPACE_ROOT)).map((session) => session.title)).toEqual(["New chat", "New chat"]);
    });

    // The daemon's own record wins: the conversation this is the session of, as the board names it, renames included.
    it("is its conversation's where one runs on it, and a row already named reads no file", async () => {
        listSessions.mockResolvedValue([
            { sessionId: "board", summary: "Old SDK title", customTitle: "Old SDK title", firstPrompt: listed(CUT), lastModified: 2 },
            { sessionId: "loose", summary: "Titled at open", customTitle: "Titled at open", firstPrompt: listed(CUT), lastModified: 1 },
        ]);
        getSessionMessages.mockReset();
        const naming = sessionNaming(() => new Map([["board", "Pirate deck map"]]));
        expect((await listWorkspaceSessions(WORKSPACE_ROOT, naming)).map((session) => session.title)).toEqual(["Pirate deck map", "Titled at open"]);
        expect(getSessionMessages).not.toHaveBeenCalled();
    });
});
