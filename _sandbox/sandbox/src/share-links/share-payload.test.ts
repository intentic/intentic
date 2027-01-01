import { agentWordsBody } from "@intentic/sandbox-contract/events/agent-words";
import { sandboxTaskPrompt } from "@intentic/sandbox-contract/events/arrivals/sandbox-words";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { holdsCredentialToken } from "@intentic/sandbox-contract/policy/credential-material";
import { shareTranscript } from "./share-payload.js";

// What leaves the machine when a conversation is shared, at either level of detail.

const KEY = `sk-ant-api03-${"a1B2".repeat(6)}`;
// stored paths as a transcript row carries them
const RECORDS = ".intentic/records/artifacts";

const read = (path: string) => ({ type: "image" as const, path });
const showing = (...content: { type: "image"; path: string }[]): TranscriptRow[] => [
    { role: "assistant", text: "", tools: [{ id: "t", name: "Read", category: "read", status: "completed", content }] },
];

const conversation: TranscriptRow[] = [
    {
        role: "user",
        text: "fix the guard",
        sentAt: 1786372320000,
        attachments: [`${RECORDS}/attachments/a1/screenshot.png`],
        notes: [{ title: "Workspace context", text: "the branch moved under you" }],
        checkpointId: "snap-1",
    },
    {
        role: "assistant",
        text: "Fixed.",
        placed: true,
        thinking: "the guard re-runs on every hop",
        todos: [{ content: "deploy", status: "completed" }],
        tools: [
            {
                id: "t1",
                name: "Edit",
                category: "edit",
                status: "completed",
                target: "auth/guard.ts",
                content: [{ type: "diff", path: "auth/guard.ts", oldText: "a", newText: "b" }, read(`${RECORDS}/browser/after.png`)],
            },
        ],
    },
];

test("a messages-only share carries the two speakers' words and what the user attached, and none of the agent's work", () => {
    const { messages, pictures } = shareTranscript(conversation, "messages");
    expect(messages).toEqual([
        { role: "user", text: "fix the guard", sentAt: 1786372320000, attachments: ["files/1-screenshot.png"] },
        { role: "assistant", text: "Fixed.", placed: true },
    ]);
    expect(pictures).toEqual([{ source: `${RECORDS}/attachments/a1/screenshot.png`, published: "files/1-screenshot.png" }]);
});

test("an everything share carries the work too, its pictures repointed at the copies beside it, and none of the daemon's bookkeeping", () => {
    const { messages, pictures } = shareTranscript(conversation, "everything");
    expect(messages[0]).toEqual({ role: "user", text: "fix the guard", sentAt: 1786372320000, attachments: ["files/1-screenshot.png"] });
    expect(messages[1]).toMatchObject({
        thinking: "the guard re-runs on every hop",
        todos: [{ content: "deploy" }],
        tools: [{ target: "auth/guard.ts", content: [{ type: "diff", newText: "b" }, read("files/2-after.png")] }],
    });
    expect(pictures.map((picture) => picture.published)).toEqual(["files/1-screenshot.png", "files/2-after.png"]);
    expect(JSON.stringify(messages)).not.toContain(".intentic/");
});

test("a key is masked wherever a row can hold words", () => {
    const text = [{ type: "text" as const, text: KEY }];
    const child = { id: "t2", name: "Read", category: "read" as const, status: "completed" as const, content: text, thinking: KEY };
    const rows: TranscriptRow[] = [
        {
            role: "assistant",
            text: KEY,
            thinking: KEY,
            todos: [{ content: KEY, status: "in_progress", activeForm: KEY }],
            page: { id: "a1b2c3d4e5", title: KEY, path: `${RECORDS}/pages/c1/a.html` },
            review: { id: "r1", source: "claude", findings: [{ file: KEY, summary: KEY, title: KEY, scenario: KEY, body: KEY }] },
            tools: [{ ...child, id: "t1", target: KEY, content: [...text, { type: "diff", path: "a.ts", oldText: KEY, newText: KEY }], children: [child] }],
        },
    ];
    expect(holdsCredentialToken(JSON.stringify(rows))).toBe(true);
    for (const detail of ["messages", "everything"] as const) {
        expect(holdsCredentialToken(JSON.stringify(shareTranscript(rows, detail).messages))).toBe(false);
    }
});

// While the privacy shield is on, a file's name is no more public than its contents: a scan called after its client would
// publish the client's name.
test("pictures are named by their place alone, and no page goes, while names may not leave", () => {
    const paged: TranscriptRow = { role: "assistant", text: "", page: { id: "a1b2c3d4e5", title: "Revenue", path: `${RECORDS}/pages/c1/a.html` } };
    const { messages, pictures, pages } = shareTranscript([...conversation, paged], "everything", { keepNames: false });
    expect(pictures.map((picture) => picture.published)).toEqual(["files/1.png", "files/2.png"]);
    expect(messages[2]?.page).toBeUndefined();
    expect(pages).toEqual([]);
    expect(JSON.stringify(messages)).not.toMatch(/screenshot|after/u);
});

// The dialog promises "your prompts and the agent's written answers". The page used to get every notice besides, a
// background job's command line and the account a turn moved to among them.
test("messages only keeps what was asked and answered, and none of the machinery's account of itself", () => {
    const rows: TranscriptRow[] = [
        { role: "user", text: "ship it", sentAt: 1 },
        { role: "notice", text: "Switched to ada@acme.dev.", openedAt: 2, noticeCode: { code: "landed" } },
        { role: "notice", text: "Background job started: deploy --token-file ~/.t", backgroundJob: { id: "j1", label: "deploy", command: "deploy --token-file ~/.t", startedAt: 3 } },
        { role: "assistant", text: "", openedAt: 4, thinking: "first the tests", tools: [{ id: "t", name: "Bash", category: "execute", status: "completed" }] },
        { role: "assistant", text: "Shipped.", openedAt: 5, saidAt: 6, usage: { durationMs: 9000, costUsd: 1.2 } },
    ];
    expect(shareTranscript(rows, "messages").messages).toEqual([
        { role: "user", text: "ship it", sentAt: 1 },
        { role: "assistant", text: "Shipped.", openedAt: 5, saidAt: 6 },
    ]);
    const { messages } = shareTranscript(rows, "everything");
    expect(messages).toHaveLength(5);
    expect(messages[1]).toMatchObject({ noticeCode: { code: "landed" } });
    expect(messages[2]).toMatchObject({ backgroundJob: { label: "deploy" } });
    // How long it took is the turn's; what it cost is the account's.
    expect(messages[4]?.usage).toEqual({ durationMs: 9000 });
});

test("a prompt says who composed it where that was the sandbox, and never who signed in to type one", () => {
    const rows: TranscriptRow[] = [
        { role: "user", text: "ship it", speaker: { kind: "person", email: "ada@acme.dev", name: "Ada" } },
        { role: "user", text: "The build failed.", speaker: { kind: "sandbox", source: "ci" }, errand: "ci-fix" },
        { role: "user", text: "go on", speaker: { kind: "program", token: "ada's script" } },
    ];
    for (const detail of ["messages", "everything"] as const) {
        expect(shareTranscript(rows, detail).messages).toEqual([
            { role: "user", text: "ship it" },
            { role: "user", text: "The build failed.", speaker: { kind: "sandbox" }, errand: "ci-fix" },
            { role: "user", text: "go on" },
        ]);
    }
});

// The record holds it as the prompt it was, address, person and how to answer it included.
test("another sandbox's words are its own, by the name it goes by and nothing else of it", () => {
    const task = { task: "Cut the film.\n\nThen send it.", hops: 0, replyTo: "studio" };
    for (const origin of [{ label: "studio", address: "studio.example.com" }, { label: "studio", address: "studio.example.com", person: "ada@acme.dev" }]) {
        const { messages } = shareTranscript([{ role: "user", text: sandboxTaskPrompt({ ...task, ...origin }), sentAt: 7 }], "messages");
        expect(messages).toMatchObject([{ role: "notice", openedAt: 7, agentWords: { from: "studio", title: "studio", sandbox: { sent: "task" } } }]);
        expect(agentWordsBody(messages[0]?.agentWords?.sent ?? "")?.said).toBe("Cut the film.\n\nThen send it.");
        expect(JSON.stringify(messages)).not.toMatch(/studio\.example|acme\.dev|contacts send/u);
    }
});

// An image entry only ever copies an actual image, and a silently wrong picture is worse than a missing one.
test("nothing but an image is published as one, and two pictures of one name stay apart", () => {
    const { messages, pictures } = shareTranscript(showing(read(".env"), read("a/shot.png"), read("b/shot.png"), read("a/shot.png")), "everything");
    expect(pictures).toEqual([
        { source: "a/shot.png", published: "files/1-shot.png" },
        { source: "b/shot.png", published: "files/2-shot.png" },
    ]);
    expect(messages[0]?.tools?.[0]?.content).toEqual([read("files/1-shot.png"), read("files/2-shot.png"), read("files/1-shot.png")]);
});

test("a page the agent showed goes under a name of its own, without its source, and not once it was redrawn", () => {
    const stored = `${RECORDS}/pages/c1/a1b2c3d4e5.r0.html`;
    const { messages, pages } = shareTranscript(
        [
            { role: "assistant", text: "", page: { id: "a1b2c3d4e5", title: "Old", path: stored.replace("r0", "r9"), superseded: true } },
            { role: "assistant", text: "", page: { id: "a1b2c3d4e5", title: "Revenue", path: stored, measured: 300, source: "reports/q3.html" } },
        ],
        "messages",
    );
    expect(messages.map((message) => message.page)).toEqual([{ id: "a1b2c3d4e5", title: "Revenue", path: "files/page-1.html", measured: 300 }]);
    expect(pages).toEqual([{ source: stored, published: "files/page-1.html" }]);
});
