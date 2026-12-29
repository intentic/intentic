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
import { createOpenCodeService, type OpenCodeService } from "./opencode.js";

// What only a real `opencode serve` can say: that the rules a turn's session is given hold in the child sessions its
// subagents open. Its Google provider is pointed at a scripted OpenAI-compatible model served from this test, with no
// account and no network; each scripted reply is one model call. What a turn's own session honours is the runtime
// conformance suite's (e2e/runtime-conformance).

const BINARY = "/usr/local/bin/opencode";
const cli = requires(existsSync(BINARY), "the OpenCode CLI at /usr/local/bin/opencode", {
    absentOnCi: "the OpenCode CLI is a feature pack of the sandbox image, which the daemon's suites do not run in",
});

type Reply = { readonly text: string } | { readonly tool: string; readonly args: Record<string, unknown> };

interface ChatRequest {
    readonly tools?: readonly { readonly function: { readonly name: string } }[];
    readonly messages: readonly { readonly role: string; readonly content: unknown }[];
}

// The scripted model: answers each chat request with the next reply, recording every request it was sent.
const scriptedModel = async () => {
    const replies: Reply[] = [];
    const requests: ChatRequest[] = [];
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
    return { url: `http://127.0.0.1:${String(port)}`, replies, requests, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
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
const run = async (policy: AgentRequest["policy"], replies: readonly Reply[], cwd: string = dir): Promise<{ readonly requests: readonly ChatRequest[]; readonly asked: readonly string[] }> => {
    const sent = model.requests.length;
    // A reply an earlier turn never asked for is not this turn's.
    model.replies.splice(0, model.replies.length, ...replies);
    const agent = createOpenCodeAgent(createOpenCodeRunner(service, { inactivityMs: 30_000, maxTurnMs: 90_000 }), OPENCODE_GEMINI_PROVIDER);
    const asked: string[] = [];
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
            setTimeout(() => cards.resolve({ kind: "permission", requestId: frame.requestId, decision: "deny", feedback: "Not that." }), 0);
        }
    }
    return { requests: model.requests.slice(sent), asked };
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
