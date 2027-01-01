import { methods } from "@agentclientprotocol/sdk/unstable";
import { unstubbed } from "@intentic/testing";
import { createLogger } from "../../logger.js";
import type { TerminalRunner } from "../../terminal/terminal-run.js";
import { type AcpConnection, createAcpConnections, type TurnHooks, withConnection } from "./acp-connection.js";
import { type AcpLaunch, acpLaunchOf } from "./acp-spawn.js";
import { type AcpTurnOptions, createAcpAgent } from "./acp-agent.js";
import type { AgentRequest, ContainerCredential } from "../../agent/providers/agent-request.js";
import { failureOn } from "./acp-session-setup.js";
import type { HeldTurn } from "./acp-held-connection.js";

// The pool over a real agent process; only the reaper's clock is the test's own.

const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });
const launch = acpLaunchOf({ command: "bun src/runtimes/acp/__fixtures__/fake-acp-process.ts" });
const connections = createAcpConnections(logger, unstubbed<TerminalRunner>("terminal", { visible: false }), { idleMs: 300_000, unheldMs: 80_000 });

const acquire = (): Promise<AcpConnection> => connections.acquire("fake", launch, process.cwd());

const openSession = async (connection: AcpConnection): Promise<string> =>
    (await connection.agent.request(methods.agent.session.new, { cwd: process.cwd(), mcpServers: [] })).sessionId;

// A turn's hooks answering every permission with one option, and keeping what the agent said.
const hooksOf = (optionId: string, said: string[] = []): TurnHooks => ({
    onUpdate: ({ update }) => {
        if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
            said.push(update.content.text);
        }
    },
    permission: async () => ({ outcome: { outcome: "selected", optionId } }),
});

beforeEach(() => {
    jest.useFakeTimers();
});

afterEach(() => {
    connections.drop("fake");
    jest.useRealTimers();
});

test("concurrent callers share one process, and one only probes used ends after the short grace, however the probe ended", async () => {
    const boom = withConnection(acquire(), async () => {
        throw new Error("boom");
    });
    const [connection] = await Promise.all([
        withConnection(acquire(), async (probed) => {
            probed.release(await openSession(probed));
            return probed;
        }),
        expect(boom).rejects.toThrow("boom"),
    ]);
    jest.advanceTimersByTime(79_000);
    expect(connection.alive()).toBe(true);
    jest.advanceTimersByTime(2_000);
    expect(connection.alive()).toBe(false);
});

test("a bound turn holds the process, and a conversation's session keeps it for the idle reap, whatever a probe does", async () => {
    const connection = await acquire();
    const session = await openSession(connection);
    connection.sessions.add(session);
    const unbind = connection.bindTurn(session, hooksOf("allow"));
    connection.letGo();
    await withConnection(acquire(), async (probed) => {
        expect(probed).toBe(connection);
        probed.release(await openSession(probed));
    });
    jest.advanceTimersByTime(1_000_000);
    expect(connection.alive()).toBe(true);
    unbind();
    jest.advanceTimersByTime(299_000);
    expect(connection.alive()).toBe(true);
    jest.advanceTimersByTime(2_000);
    expect(connection.alive()).toBe(false);
});

test("unbinding an older registration preserves the replacement turn's permission gate", async () => {
    const connection = await acquire();
    const retire = connection.bindTurn("same-session", hooksOf("allow"));
    const said: string[] = [];
    connection.bindTurn("same-session", hooksOf("deny", said));
    retire();
    await connection.agent.request(methods.agent.session.prompt, { sessionId: "same-session", prompt: [{ type: "text", text: "ask-permission" }] });
    expect(said).toEqual(["permission:deny"]);
});

// Claude Code's and Codex's adapters report each model call's tokens only to a client that says it takes them.
test("an agent is told its usage per model call is read, and it is counted with no turn bound", async () => {
    const connection = await acquire();
    const session = await openSession(connection);
    const response = await connection.agent.request(methods.agent.session.prompt, { sessionId: session, prompt: [{ type: "text", text: "meter" }] });
    expect(connection.usage.taken(session, response)).toMatchObject({ inputTokens: 100, outputTokens: 100, cacheReadTokens: 700, cacheCreationTokens: 200 });
});

// One warm process serves every conversation on the agent, so a turn that timed out must not take the others' turns down
// with it: the process ends only once no turn is left on it.
test("a session given up on mid-turn is refused what it asks, and the process lives while another turn is on it", async () => {
    const connection = await acquire();
    const prompt = (sessionId: string, text: string) => connection.agent.request(methods.agent.session.prompt, { sessionId, prompt: [{ type: "text", text }] });
    const replies: string[] = [];
    const unbindOther = connection.bindTurn("other-conversation", hooksOf("allow", replies));
    connection.bindTurn("stalled", hooksOf("allow"))();
    connection.abandon("stalled");

    expect(connection.alive()).toBe(true);
    // Unbound and not given up on, a late ask is auto-allowed; given up on, it is refused.
    expect(await prompt("never-bound", "ask-and-report")).toMatchObject({ stopReason: "end_turn" });
    expect(await prompt("stalled", "ask-and-report")).toMatchObject({ stopReason: "cancelled" });
    await prompt("other-conversation", "hello");
    expect(replies).toEqual(["Hi there"]);

    unbindOther();
    connection.abandon("other-conversation");
    expect(connection.alive()).toBe(false);
});

// The protocol says "ACP connection closed" of every death alike, so a turn memory killed read as one that stopped short and
// was sent again into the same short memory (child-death.ts runtimeKilled).
test.each([
    ["SIGKILL", "The agent exited (SIGKILL). stderr: no room left"],
    ["3", "The agent exited (3). stderr: no room left"],
])("an agent that ends mid-turn by %s is said to have, with its last words", async (by, said) => {
    jest.useRealTimers();
    const connection = await connections.acquire("fake", acpLaunchOf({ command: `bun src/runtimes/acp/__fixtures__/fake-acp-process.ts dies ${by}` }), process.cwd());
    const sessionId = await openSession(connection);
    const failure = await connection.agent.request(methods.agent.session.prompt, { sessionId, prompt: [{ type: "text", text: "go" }] }).catch((error: unknown) => error);
    expect(await failureOn(failure, connection)).toBe(said);
});

// An owner's own script refused by a port nothing listened on read as a fault of the sandbox's (2027-01-01).
test("a program that ends before it answers is the owner's to repair where they added it, and uncoded where we install it", async () => {
    jest.useRealTimers();
    const stillborn = acpLaunchOf({ command: "bun src/runtimes/acp/__fixtures__/fake-acp-process.ts stillborn 1" });
    const request = unstubbed<AgentRequest<ContainerCredential>>("request", {
        spec: { prompt: "hi", cwd: process.cwd() },
        policy: {},
        signal: new AbortController().signal,
    });
    const endingOf = (options: AcpTurnOptions) => Array.fromAsync(createAcpAgent(connections)("stillborn", stillborn, request, options));
    const [failed, done] = await endingOf({ ownersProgram: true });
    expect(failed).toEqual({
        kind: "error",
        code: "agent-program-stopped",
        own: true,
        message: "This agent's own program exited (1) as it started, before it could take the message. stderr: ConnectionRefusedError: nothing listens",
    });
    expect(done).toEqual({ kind: "done" });
    expect((await endingOf({}))[0]).toEqual({ kind: "error", message: expect.stringMatching(/^ACP initialize failed: .*nothing listens$/su) });
});

test("an agent the daemon ended is not said to have ended by itself", async () => {
    jest.useRealTimers();
    const connection = await acquire();
    expect(await connection.endedBy()).toBeUndefined();
    connection.kill();
    expect(await connection.endedBy()).toBeUndefined();
});

// Devin keeps a session to one process and turns any other away from it.
test("a held turn's process starts once the one before it has let go of their session", async () => {
    jest.useRealTimers();
    const exits: string[] = [];
    const turnNamed = (name: string, sessionId: string | undefined): HeldTurn => ({
        // SAFETY: a process started here stands in for the one a holder starts; the connection reads it as a child process.
        held: unstubbed<HeldTurn["held"]>("held", {
            spawn: ({ direct }) => {
                exits.push(`${name} starts`);
                const child = direct();
                child.once("exit", () => exits.push(`${name} gone`));
                return child as never;
            },
            note: async () => undefined,
            takeover: undefined,
        }),
        sessionId,
        conversationId: "c1",
        spawnDepth: 0,
    });
    const held = (turn: HeldTurn): Promise<AcpConnection> => connections.acquire("fake", launch satisfies AcpLaunch, process.cwd(), turn);
    const first = await held(turnNamed("first", undefined));
    const session = await openSession(first);
    first.bindTurn(session, hooksOf("allow"))();
    first.letGo();
    const second = await held(turnNamed("second", session));
    expect(exits).toEqual(["first starts", "first gone", "second starts"]);
    second.letGo();
});
