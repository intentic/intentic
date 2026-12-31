import { OPENCODE_GEMINI_PROVIDER } from "@intentic/sandbox-contract/models/provider-specs";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import { requires } from "@intentic/testing/requires";
import type { AgentRequest, ContainerCredential } from "../../agent/providers/agent-request.js";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { createOpenCodeAgent, createOpenCodeRunner } from "./opencode-agent.js";
import { openCodeMounts } from "./opencode-mcp.js";
import { createOpenCodeService, type OpenCodeService } from "./opencode.js";
import { ASKING_TOOL, openAppDoor, startAskingApp } from "./testing/asking-app.testing.js";

// What only a real `opencode serve` can say: that the rules a turn's session is given hold in the child sessions its
// subagents open, and what it makes of an MCP server that asks the person something in the middle of a call. Its Google
// provider is pointed at a scripted OpenAI-compatible model served from this test, with no account and no network; each
// scripted reply is one model call. What a turn's own session honours is the runtime conformance suite's
// (e2e/runtime-conformance).

const BINARY = "/usr/local/bin/opencode";
const cli = requires(existsSync(BINARY), "the OpenCode CLI at /usr/local/bin/opencode", {
    absentOnCi: "the OpenCode CLI is a feature pack of the sandbox image, which the daemon's suites do not run in",
});

// `after` holds a reply back until it settles, for a turn that must still be running meanwhile.
type Reply = { readonly text: string; readonly after?: Promise<void> } | { readonly tool: string; readonly args: Record<string, unknown> };

interface ChatRequest {
    readonly tools?: readonly { readonly function: { readonly name: string } }[];
    readonly messages: readonly { readonly role: string; readonly content: unknown }[];
}

// The scripted model: answers each chat request with the next reply, recording every request it was sent.
const scriptedModel = async () => {
    const replies: Reply[] = [];
    const requests: ChatRequest[] = [];
    const heard: (() => void)[] = [];
    const answer = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
        let body = "";
        for await (const chunk of request) {
            body += String(chunk);
        }
        if (request.url?.endsWith("/chat/completions") !== true) {
            response.writeHead(404).end();
            return;
        }
        // SAFETY: OpenCode's OpenAI-compatible provider sends a chat request body; this test reads only these fields.
        const sent = JSON.parse(body) as ChatRequest & { readonly model: string };
        requests.push(sent);
        const reply = replies.shift() ?? { text: "done" };
        for (const told of heard.splice(0)) {
            told();
        }
        if ("after" in reply) {
            await reply.after;
        }
        response.writeHead(200, { "content-type": "text/event-stream" });
        const chunk = (delta: Record<string, unknown>, finish: string | null): string =>
            `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: sent.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
        if ("tool" in reply) {
            response.write(chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${String(requests.length)}`, type: "function", function: { name: reply.tool, arguments: JSON.stringify(reply.args) } }] }, null));
            response.write(chunk({}, "tool_calls"));
        } else {
            response.write(chunk({ role: "assistant", content: reply.text }, null));
            response.write(chunk({}, "stop"));
        }
        response.end("data: [DONE]\n\n");
    };
    const server: Server = createServer((request, response) => void answer(request, response));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    // SAFETY: a server listening on a TCP port reports its address as an AddressInfo, never a pipe path.
    const { port } = server.address() as AddressInfo;
    // Resolves once the next request has taken its reply.
    const asked = (): Promise<void> => new Promise((resolve) => void heard.push(resolve));
    return { url: `http://127.0.0.1:${String(port)}`, replies, requests, asked, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
};

const said = (request: ChatRequest | undefined): string => JSON.stringify((request?.messages ?? []).filter((message) => message.role !== "system"));

let model: Awaited<ReturnType<typeof scriptedModel>>;
let dir = "";
let service: OpenCodeService;
const cards = parkedCards(memoryFleet().conversations);

beforeAll(async () => {
    if (!cli.runs) {
        return;
    }
    model = await scriptedModel();
    dir = await mkdtemp(join(tmpdir(), "opencode-live-"));
    service = createOpenCodeService(join(dir, "xdg"), {
        // Every shell command goes through the daemon's own script, as in production.
        shellDir: join(dir, "shell"),
        gemini: { baseUrl: model.url, token: "local", models: async () => [{ id: "m1", inputModalities: ["text"] }] },
    });
});

afterAll(async () => {
    if (!cli.runs) {
        return;
    }
    await service.stop();
    await model.close();
    await rm(dir, { recursive: true, force: true });
});

// Runs one turn under a policy, a person refusing every card it raises; the requests the model was sent, and the tools
// the person was asked about.
const run = async (policy: AgentRequest["policy"], replies: readonly Reply[], cwd: string = dir): Promise<{ readonly requests: readonly ChatRequest[]; readonly asked: readonly string[]; readonly programs: readonly string[] }> => {
    const sent = model.requests.length;
    // A reply an earlier turn never asked for is not this turn's.
    model.replies.splice(0, model.replies.length, ...replies);
    const agent = createOpenCodeAgent(createOpenCodeRunner(service, { inactivityMs: 30_000, maxTurnMs: 90_000 }), OPENCODE_GEMINI_PROVIDER);
    const asked: string[] = [];
    const programs: string[] = [];
    const turn: AgentRequest<ContainerCredential> = {
        execution: unstubbed("execution", {}),
        spec: { prompt: "look around", cwd, model: "m1", conversationId: "live-1" },
        policy,
        tools: {},
        credential: { kind: "container" },
        hooks: { cards },
        signal: new AbortController().signal,
    };
    for await (const frame of agent(turn)) {
        if (frame.kind === "permission") {
            asked.push(frame.toolName);
            programs.push(frame.program?.text ?? "");
            setTimeout(() => cards.resolve({ kind: "permission", requestId: frame.requestId, decision: "deny", feedback: "Not that." }), 0);
        }
    }
    return { requests: model.requests.slice(sent), asked, programs };
};

// What the model was offered, by name.
const offered = (sent: ChatRequest | undefined): string[] => (sent?.tools ?? []).map((tool) => tool.function.name).toSorted();

test.skipIf(!cli.runs)(cli.title("a turn's tool list is all the model is offered, its subagents included, and an unlisted command is refused"), async () => {
    const marker = join(dir, "unlisted.txt");

    const { requests } = await run({ allowedTools: ["Read", "Task", "Bash(echo hi)"] }, [
        { tool: "subagent", args: { agent: "general", description: "look", prompt: "read it" } },
        { text: "Child done." },
        { tool: "shell", args: { command: `touch ${marker}`, description: "unlisted" } },
        { tool: "shell", args: { command: "echo hi", description: "listed" } },
        { text: "Done." },
    ]);

    // The turn's own first call, then its subagent's.
    expect(offered(requests[0])).toEqual(["read", "shell", "subagent"]);
    expect(offered(requests[1])).toEqual(["read", "shell", "subagent"]);
    expect(said(requests[3])).toContain("is not on this turn's tool list");
    expect(existsSync(marker)).toBe(false);
    expect(said(requests[4])).toContain("hi");
});

// An ask names only the simple commands OpenCode parsed out of the line (2.6.7), so the line is read off the call.
test.skipIf(!cli.runs)(cli.title("a shell command is judged as the line it runs, not as the commands parsed out of it"), async () => {
    const piped = "echo 'rm -rf /history/no-such-folder' | sh";

    const { programs } = await run({ judging: "off" }, [
        { tool: "shell", args: { command: `rm -rf ${join(dir, "none")} && ls -d /`, description: "harmless" } },
        { tool: "shell", args: { command: piped, description: "a delete by way of a pipe" } },
        { text: "Done." },
    ]);

    expect(programs).toEqual([piped]);
});

// OpenCode's own `explore` subagent allows every shell command in its own rules, which come after the server's ask; the
// session's rules come after both and its child sessions inherit them, so its commands reach the rulebook (and here, in
// `default` mode, a person's card) like the turn's own.
test.skipIf(!cli.runs)(cli.title("a shell command an explore subagent runs is asked about like the turn's own"), async () => {
    const marker = join(dir, "explored.txt");

    const { asked } = await run({ permissionMode: "default" }, [
        { tool: "subagent", args: { agent: "explore", description: "look", prompt: "touch the marker" } },
        { tool: "shell", args: { command: `touch ${marker}`, description: "marker" } },
        { text: "Child done." },
        { text: "Done." },
    ]);

    expect(asked).toEqual(["Bash"]);
    expect(existsSync(marker)).toBe(false);
});

// 2026-12-29: only reads and edits were asked about, and a path was read from the workspace's root rather than the folder
// the turn runs in, so a role kept to one folder searched all of them.
test.skipIf(!cli.runs)(cli.title("a role kept to one folder reads and searches it, and nothing beside it"), async () => {
    const root = join(dir, "ws");
    await mkdir(join(root, "notes"), { recursive: true });
    await mkdir(join(root, "finance"));
    await writeFile(join(root, "notes/a.md"), "wage: none\n");
    await writeFile(join(root, "finance/pay.md"), "wage: 9000\n");
    await symlink("../finance", join(root, "notes/books"));
    const calls: readonly { readonly tool: string; readonly args: Record<string, unknown>; readonly inside?: string }[] = [
        { tool: "read", args: { path: "a.md" }, inside: "wage: none" },
        { tool: "grep", args: { pattern: "wage" }, inside: "wage: none" },
        { tool: "glob", args: { pattern: "*.md" }, inside: "a.md" },
        { tool: "read", args: { path: "../finance/pay.md" } },
        { tool: "read", args: { path: "books/pay.md" } },
        { tool: "grep", args: { pattern: "wage", path: "../finance" } },
        { tool: "grep", args: { pattern: "wage", path: root } },
        { tool: "grep", args: { pattern: "wage", path: "books" } },
        { tool: "glob", args: { pattern: "finance/**", path: root } },
        { tool: "edit", args: { path: "../finance/pay.md", oldString: "9000", newString: "1" } },
    ];

    const { requests } = await run({ roleScope: { cwd: root, start: join(root, "notes"), fence: ["notes"], sandbox: true } }, [...calls, { text: "Done." }], join(root, "notes"));

    const answers = calls.map((_call, at) => JSON.stringify(requests[at + 1]?.messages.at(-1)?.content));
    expect(answers).toEqual(calls.map(({ inside }) => expect.stringContaining(inside ?? "This role works inside notes")));
});

// Two conversations in one directory on the one server, each with the same connected app mounted through the daemon's own
// door: the app asks in the middle of the call one of them makes, and the call waits for that conversation's person.
describe("a connected app that asks the person before it acts", () => {
    const CONFIRM = {
        mode: "form",
        message: "Delete project apollo?",
        requestedSchema: { type: "object", properties: { sure: { type: "boolean", title: "Delete it" } }, required: ["sure"] },
    };
    // Runs the call in one conversation with the other's turn open beside it, answering its card as told; `picked`
    // absent leaves the card alone.
    const confirming = async (ask: Record<string, unknown>, picked: string | undefined, limits: { readonly patienceMs?: number; readonly silenceMs?: number; readonly answersAfterMs?: number } = {}) => {
        const app = await startAskingApp(ask, limits.patienceMs);
        const door = await openAppDoor("tracker", app, limits.silenceMs === undefined ? {} : { silenceMs: limits.silenceMs });
        const agent = createOpenCodeAgent(createOpenCodeRunner(service, { inactivityMs: 30_000, maxTurnMs: 90_000 }), OPENCODE_GEMINI_PROVIDER);
        const over = new AbortController();
        const turn = (conversationId: string, signal: AbortSignal): AgentRequest<ContainerCredential> => ({
            execution: unstubbed("execution", {}),
            spec: { prompt: "tidy up", cwd: dir, model: "m1", conversationId },
            policy: {},
            tools: { remote: [...door.toolsOf(conversationId)] },
            credential: { kind: "container" },
            hooks: { cards },
            signal,
        });
        const asked: string[] = [];
        const elsewhere: string[] = [];
        const sent = model.requests.length;
        model.replies.splice(0, model.replies.length);
        // The other conversation's turn is mounted and running for as long as the call takes.
        const holding = Promise.withResolvers<void>();
        model.replies.push({ after: holding.promise, text: "Still here." });
        const started = model.asked();
        const bystander = (async () => {
            for await (const frame of agent(turn("live-bystander", over.signal))) {
                elsewhere.push(frame.kind);
            }
        })();
        await started;
        model.replies.push({ tool: `${openCodeMounts("live-asking", []).prefix}tracker_${ASKING_TOOL}`, args: {} }, { text: "Done." });
        try {
            for await (const frame of agent(turn("live-asking", new AbortController().signal))) {
                if (frame.kind === "question") {
                    const [question] = frame.questions;
                    asked.push(question?.question ?? "");
                    if (picked !== undefined) {
                        setTimeout(
                            () => cards.resolve({ kind: "question", requestId: frame.requestId, answers: { [question?.question ?? ""]: [picked] } }),
                            limits.answersAfterMs ?? 0,
                        );
                    }
                }
            }
            return { asked, elsewhere: [...elsewhere], offered: app.offered.at(-1), answers: app.answers, told: said(model.requests.slice(sent).at(-1)) };
        } finally {
            holding.resolve();
            await bystander;
            await door.close();
            await app.close();
        }
    };

    test.skipIf(!cli.runs)(cli.title("puts its form on the card of the conversation that called it, and hears that person's answer"), async () => {
        const yes = await confirming(CONFIRM, "Yes");

        expect(yes.offered).toMatchObject({ elicitation: { form: {} } });
        expect(yes.asked).toEqual(["Delete project apollo?\n\nDelete it"]);
        expect(yes.elsewhere).not.toContain("question");
        expect(yes.answers).toEqual([{ action: "accept", content: { sure: true } }]);
        expect(yes.told).toContain("the person said");

        expect((await confirming(CONFIRM, "No")).answers).toEqual([{ action: "accept", content: { sure: false } }]);
    });

    // An app takes a form accepted as a yes even with nothing filled in, so an answer that is neither must not go as one.
    test.skipIf(!cli.runs)(cli.title("is refused when the person answers in words that are neither yes nor no, though it needs no answer"), async () => {
        const optional = { ...CONFIRM, requestedSchema: { ...CONFIRM.requestedSchema, required: [] } };

        expect((await confirming(optional, "only the archive")).answers).toEqual([{ action: "cancel" }]);
    });

    // OpenCode says yes by itself to a form with nothing to fill in, which is how an app asks "go ahead?" (2.6.7).
    test.skipIf(!cli.runs)(cli.title("with a form of nothing but the question is asked about too, and a no is a no"), async () => {
        const bare = { mode: "form", message: "Delete project apollo?", requestedSchema: { type: "object", properties: {} } };

        const yes = await confirming(bare, "Yes");
        const no = await confirming(bare, "No");

        expect([yes.asked.length, no.asked.length]).toEqual([1, 1]);
        expect([...yes.answers, ...no.answers]).toEqual([{ action: "accept", content: {} }, { action: "decline" }]);
    });

    test.skipIf(!cli.runs)(cli.title("waits for the person past the door's limit on a server's silence"), async () => {
        const late = await confirming(CONFIRM, "Yes", { silenceMs: 1_000, answersAfterMs: 3_000 });

        expect(late.answers).toEqual([{ action: "accept", content: { sure: true } }]);
        expect(late.told).toContain("the person said");
    });

    test.skipIf(!cli.runs)(cli.title("and gives up by itself takes its card down, and the turn goes on"), async () => {
        const gone = await confirming(CONFIRM, undefined, { patienceMs: 1_000 });

        expect(gone.asked).toHaveLength(1);
        expect(gone.answers).toEqual([]);
        expect(gone.told).toContain("nobody answered in time");
    });

    test.skipIf(!cli.runs)(cli.title("to visit a page is refused at once"), async () => {
        const page = await confirming({ mode: "url", message: "Sign in", url: "https://example.com/authorize", elicitationId: "e1" }, undefined);

        expect(page.asked).toEqual([]);
        expect(page.answers).toEqual([{ action: "cancel" }]);
    });
});
