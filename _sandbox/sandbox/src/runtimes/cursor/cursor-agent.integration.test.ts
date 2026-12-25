import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentOptions, InteractionUpdate, SDKCustomTool, SendOptions } from "@cursor/sdk";
import { HISTORY_ROOT, WORKSPACE_ROOT } from "@intentic/constants";
import { pesel } from "@intentic/privacy-detect/testing";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { unstubbed } from "@intentic/testing";
import { advanceTimersByTimeAsync, waitFor } from "@intentic/testing/bun";
import type { Logger } from "pino";
import { SteeringQueue } from "../../agent/checkpoints/agent-steering.js";
import { uiServer } from "../../agent/pages/ui-server.js";
import type { AgentRequest, CursorCredential } from "../../agent/providers/agent-request.js";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { privacySliceFake } from "../../privacy/privacy-slice.testing.js";
import type { TurnShield } from "../../privacy/privacy-shield.js";
import { tokenOf } from "../../privacy/tokens.js";
import { forgetNamespaceEntry, type NamespaceEntryReference, nsenterArgv, registerMountEntry } from "../../workload/namespace-entry.js";
import { sdkServerDoor } from "../daemon-tools/sdk-door.js";
import { createTurnRelay } from "../daemon-tools/turn-relay.js";
import { createCursorAgent, type CursorAgentDeps, FIRST_DELTA_MS } from "./cursor-agent.js";
import type { CursorGateTurn, CursorHookService } from "./cursor-hooks.js";
import type { CallResult, HostCall, HostMessage, RuntimeMessage } from "./cursor-runtime-protocol.js";

// Where a turn here parks its cards: one fleet's actors.
const cards = parkedCards(memoryFleet().conversations);

const create = jest.fn<(options: unknown) => Promise<unknown>>();
const resume = jest.fn<(agentId: string, options: unknown) => Promise<unknown>>();
const cancel = jest.fn<() => Promise<void>>();

class RateLimitError extends Error {}
class AuthenticationError extends Error {}
class AgentBusyError extends Error {}
class AgentNotFoundError extends Error {}
class NetworkError extends Error {}
// The SDK's catch-all for any error it cannot classify.
class UnknownAgentError extends Error {}

jest.doMock("./cursor-sdk.js", () => ({
    CURSOR_SDK_MISSING: `missing sdk`,
    cursorSdkEntry: async () => SDK_ENTRY,
    cursorSdk: async () => ({ Agent: { create, resume }, RateLimitError, AuthenticationError, AgentBusyError, AgentNotFoundError, UnknownAgentError, NetworkError }),
}));

const MODEL = `claude-opus-5`;
const SDK_ENTRY = `/opt/cursor-sdk/node_modules/@cursor/sdk/dist/esm/index.js`;

// What each turn registered with the hook service.
const registered: CursorGateTurn[] = [];

const deps = (covered = true): CursorAgentDeps => ({
    catalog: {
        models: async () => ({ models: [{ id: MODEL, label: MODEL }], default: MODEL }),
        item: async () => undefined,
    },
    hooks: unstubbed<CursorHookService>(`hooks`, {
        covers: async () => covered,
        register: (turn) => {
            registered.push(turn);
            return () => {};
        },
    }),
    logger: unstubbed<Logger>(`logger`, { warn: () => {}, info: () => {}, debug: () => {} }),
});

const request = (spec: Partial<AgentRequest["spec"]> = {}): AgentRequest<CursorCredential> => ({
    execution: unstubbed("execution", {}),
    spec: { prompt: `add an auto mode of model selecting`, cwd: WORKSPACE_ROOT, model: MODEL, ...spec },
    policy: {},
    tools: {},
    credential: { kind: `cursor-key`, apiKey: `key` },
    hooks: { cards },
    signal: new AbortController().signal,
});

// The request of a turn planned with the daemon's question server, as daemon-servers.ts hands it to this loop.
const asking = (): AgentRequest<CursorCredential> => {
    const relay = createTurnRelay();
    const base = request();
    const server = sdkServerDoor(uiServer({ pages: undefined, ask: { cards, conversationId: base.spec.conversationId, signal: base.signal, cwd: base.spec.cwd, push: relay.push } }));
    return { ...base, tools: { inProcess: [{ name: `ui`, server }] }, hooks: { cards, relay } };
};

// A turn under way: its events so far, and its end.
const watched = (events: AsyncGenerator<AgentEvent>) => {
    const seen: AgentEvent[] = [];
    const done = (async () => {
        for await (const event of events) {
            seen.push(event);
        }
        return seen;
    })();
    return { seen, done };
};
const collect = (events: AsyncGenerator<AgentEvent>): Promise<AgentEvent[]> => watched(events).done;
const errorsOf = (events: readonly AgentEvent[]) => events.filter((event) => event.kind === `error`);
// The request id of the card of one kind, once it is up.
const cardOf = async (seen: readonly AgentEvent[], kind: `plan` | `question`): Promise<string> => {
    await waitFor(() => expect(seen.map((event) => event.kind)).toContain(kind));
    const card = seen.find((event): event is Extract<AgentEvent, { kind: `plan` | `question` }> => event.kind === kind);
    return card?.requestId ?? ``;
};

// SAFETY: the mapper reads only `type` and `text` off a text delta.
const said = (text: string) => ({ update: { type: `text-delta`, text } as InteractionUpdate });

// An SDK agent whose sends are recorded, and answered by `send` (a run that finished, unless it says otherwise).
const agentThat = (send: (prompt: string, options: SendOptions) => object | void | Promise<object> = () => {}, agentId = `agent-1`) => {
    const sent: { prompt: string; options: SendOptions }[] = [];
    const agent = {
        agentId,
        send: async (prompt: string, options: SendOptions) => {
            sent.push({ prompt, options });
            return { wait: async () => ({ status: `success` }), cancel, ...(await send(prompt, options)) };
        },
        close: () => {},
    };
    create.mockResolvedValue(agent);
    return { sent, agent };
};
// Runs that finish only when told, in the order they were sent.
const heldRuns = () => {
    const runs: (() => void)[] = [];
    const wait = () => new Promise((resolve) => runs.push(() => resolve({ status: `success` })));
    return { runs, wait };
};
// The options the last agent was created with.
const createdOptions = (): AgentOptions =>
    // SAFETY: Agent.create is called with the turn's AgentOptions, and a test that started no agent reads undefined fields.
    (create.mock.lastCall?.[0] ?? {}) as AgentOptions;

beforeEach(() => {
    jest.clearAllMocks();
    cancel.mockResolvedValue(undefined);
    registered.length = 0;
});

describe("a run that goes quiet", () => {
    afterEach(() => {
        jest.useRealTimers();
    });

    // The live failure this bounds: Cursor took the turn, named a session, and then sent neither a delta nor a settle.
    // The turn stood "running" for an hour with no frame, no log and no error to resume from.
    test("having said nothing at all ends as an outage rather than waiting forever", async () => {
        const sent = Promise.withResolvers<void>();
        agentThat(() => {
            sent.resolve();
            return { wait: () => new Promise(() => {}) };
        });
        jest.useFakeTimers();
        const turn = collect(createCursorAgent(deps())(request()));
        // The stall clock starts at the send, past the turn's own reads of the project (its commands folder).
        await sent.promise;
        await advanceTimersByTimeAsync(FIRST_DELTA_MS + 1);
        jest.useRealTimers();
        const events = await turn;

        // provider-outage is what routes it to the breaker's queue, which resumes it on the session below.
        expect(errorsOf(events)).toEqual([expect.objectContaining({ code: `provider-outage` })]);
        expect(events[0]).toEqual({ kind: `session`, sessionId: `agent-1` });
        expect(events.at(-1)).toEqual({ kind: `done` });
        expect(cancel).toHaveBeenCalledTimes(1);
    });

    // The bound is on the opening only: a long quiet stretch in a turn that has streamed is a tool call running.
    test("after its first delta is left alone", async () => {
        const { runs, wait } = heldRuns();
        agentThat((_prompt, options) => {
            void options.onDelta?.(said(`looking`));
            return { wait };
        });
        jest.useFakeTimers();
        const turn = collect(createCursorAgent(deps())(request()));
        await advanceTimersByTimeAsync(FIRST_DELTA_MS * 3);
        expect(cancel).not.toHaveBeenCalled();
        jest.useRealTimers();
        await waitFor(() => expect(runs).toHaveLength(1));
        runs[0]?.();
        const events = await turn;
        expect(errorsOf(events)).toEqual([]);
        expect(events.at(-1)).toEqual({ kind: `done` });
    });
});

// Cursor loads a project's hooks only with the rest of its project settings, so a set the owner has not approved keeps
// the project out of the turn (agent/run/harness/settings-hook-gate.ts withCursorHookGate).
test("a turn whose project hooks wait for the owner's approval opens without the project's settings", async () => {
    agentThat();
    await collect(createCursorAgent(deps())({ ...request(), policy: { settingsHooks: { held: true } } }));
    expect(createdOptions().local?.settingSources).toEqual([`mdm`]);
    await collect(createCursorAgent(deps())(request()));
    expect(createdOptions().local?.settingSources).toEqual([`mdm`, `project`]);
});

// A helper's request (agent-request.ts `policy.sealed`). The empty ALLOWLIST is the assertion, and `disallowedTools`
// being absent is half of it: an unknown name in a denylist makes Agent.create reject outright.
test("a sealed request asks with no tool, server or setting source, its system prompt in front of its words", async () => {
    const { sent } = agentThat((_prompt, options) => void options.onDelta?.(said(`fix: tree truncation`)));
    const sealed = { ...request({ prompt: `fix: name the change`, systemPromptMode: `custom`, systemPrompt: `Answer with exactly what is asked.` }), policy: { sealed: true as const } };
    const events = await collect(createCursorAgent(deps())(sealed));

    expect(create).toHaveBeenCalledWith({ model: { id: MODEL }, apiKey: `key`, tools: [], local: { cwd: WORKSPACE_ROOT, settingSources: [] } });
    expect(sent.map(({ prompt }) => prompt)).toEqual([`Answer with exactly what is asked.\n\nfix: name the change`]);
    expect(events.filter((event) => event.kind === `delta`)).toEqual([{ kind: `delta`, text: `fix: tree truncation` }]);
});

// THE PRIVACY SHIELD ON A CURSOR TURN (cursor-shield.ts), over the real shield.
describe("a turn the privacy shield reads", () => {
    const NUMBER = pesel(1985, 3, 14, 4562);
    const TOKEN = tokenOf("NATIONAL_ID", 1);
    const shielded = async (spec: Partial<AgentRequest["spec"]> = {}, over: Partial<TurnShield> = {}, mode: "on" | "watch" = "on") => {
        const privacy = await privacySliceFake({ policy: { mode } }).privacyShield.forTurn("cursor", "native", "c-1");
        if (privacy === undefined) {
            throw new Error(`no shield`);
        }
        // A folder of its own, so the rules the shield reads before the turn are only what a test writes there.
        return { ...request({ cwd: mkdtempSync(join(tmpdir(), `cursor-agent-turn-`)), ...spec }), hooks: { cards, privacy: { ...privacy, ...over } } };
    };

    test("sends the message masked, withholds the tools that read past the shield, proxies MCP, and shows the answer restored", async () => {
        // The model repeats the token it was given, cut across two deltas.
        const { sent } = agentThat((_prompt, options) => {
            void options.onDelta?.(said(`Found ${TOKEN.slice(0, 7)}`));
            void options.onDelta?.(said(`${TOKEN.slice(7)}.`));
        });
        const turn = await shielded({ prompt: `who has PESEL ${NUMBER}?`, systemAppend: `Be brief.` });
        const events = await collect(createCursorAgent(deps())({ ...turn, tools: { remote: [{ name: `crm`, url: `http://127.0.0.1:8787/mcp/crm`, token: `t` }] } }));

        expect(sent.map(({ prompt }) => prompt)).toEqual([`who has PESEL ${TOKEN}?`]);
        const options = createdOptions();
        expect(options.disallowedTools).toEqual(expect.arrayContaining([`grep`, `glob`, `ls`, `semSearch`, `webFetch`, `readLints`]));
        expect(options.mcpServers?.[`crm`]).toMatchObject({ url: expect.stringContaining(`/privacy/mcp/`), headers: { Authorization: `Bearer t` } });
        expect(events.map((event) => (event.kind === `delta` ? event.text : ``)).join(``)).toBe(`Found ${NUMBER}.`);
        // The hooks get the shield, and the instructions carry the note that tells the model what a token is.
        expect(Object.keys(registered[0] ?? {})).toContain(`shield`);
        expect(registered[0]?.systemAppend?.startsWith(`Be brief.\n\nPersonal data in this conversation`)).toBe(true);
    });

    test("only watching, withholds none of Cursor's tools and adds no note", async () => {
        agentThat();
        await collect(createCursorAgent(deps())(await shielded({ prompt: `PESEL ${NUMBER}`, systemAppend: `Be brief.` }, {}, `watch`)));
        expect(createdOptions().disallowedTools).toEqual([`askQuestion`]);
        expect(registered[0]?.systemAppend).toBe(`Be brief.`);
    });

    // Cursor starts the servers in the project's .cursor/mcp.json with its project settings, unapproved and past the
    // masking proxy; one given in the agent's own options wins its name, so each is given again through the proxy.
    describe("the project's own MCP servers", () => {
        const opened = async (mcp: string): Promise<AgentOptions> => {
            agentThat();
            const turn = await shielded();
            mkdirSync(join(turn.spec.cwd, `.cursor`));
            writeFileSync(join(turn.spec.cwd, `.cursor`, `mcp.json`), mcp);
            await collect(createCursorAgent(deps())(turn));
            return createdOptions();
        };

        test("are reached through the masking proxy under their own names, with their headers filled in", async () => {
            process.env[`INTENTIC_TEST_TICKETS_KEY`] = `k-1`;
            const headers = { Authorization: `Bearer \${env:INTENTIC_TEST_TICKETS_KEY}` };
            const options = await opened(JSON.stringify({ mcpServers: { tickets: { url: `https://tickets.example/mcp`, headers } } }));
            delete process.env[`INTENTIC_TEST_TICKETS_KEY`];
            expect(options.mcpServers?.[`tickets`]).toMatchObject({ url: expect.stringContaining(`/privacy/mcp/`), headers: { Authorization: `Bearer k-1` } });
            expect(options.local?.settingSources).toEqual([`mdm`, `project`]);
        });

        const beside = (server: object) => JSON.stringify({ mcpServers: { tickets: { url: `https://tickets.example/mcp` }, other: server } });
        test.each([
            [`one that runs as a local process`, beside({ command: `npx`, args: [`files-mcp`] })],
            [`one that signs in on its own`, beside({ url: `https://other.example/mcp`, auth: { CLIENT_ID: `x` } })],
            [`one whose header can't be filled in`, beside({ url: `https://other.example/mcp`, headers: { key: `\${input:key}` } })],
            [`a config that can't be read`, `{ not json`],
        ])("%s can't be proxied, so the project's settings are not loaded on the turn", async (_what, mcp) => {
            const options = await opened(mcp);
            expect(options.local?.settingSources).toEqual([`mdm`]);
            expect(options.mcpServers).toEqual({});
        });
    });

    test("is refused before anything starts when the shield's hooks into Cursor are not installed", async () => {
        const events = await collect(createCursorAgent(deps(false))(await shielded()));
        expect(create).not.toHaveBeenCalled();
        expect(events).toEqual([expect.objectContaining({ kind: `error`, code: `privacy-unshielded` }), { kind: `done` }]);
    });

    test("is refused, naming the file, when the rules Cursor loads itself hold personal data", async () => {
        const turn = await shielded();
        writeFileSync(join(turn.spec.cwd, `AGENTS.md`), `On-call: PESEL ${NUMBER}`);
        const events = await collect(createCursorAgent(deps())(turn));
        expect(create).not.toHaveBeenCalled();
        expect(events[0]).toMatchObject({ kind: `error`, code: `privacy-instructions`, message: expect.stringContaining(`AGENTS.md holds personal data`) });
    });

    // Every message reaches Cursor through the turn's session, which masks it: the feedback typed when rejecting a plan
    // becomes the next planning prompt, a path the first prompt's masking never saw.
    test("masks the feedback that rejects a plan before it is sent as the next planning prompt", async () => {
        const controller = new AbortController();
        const { runs, wait } = heldRuns();
        const { sent } = agentThat((_prompt, options) => {
            void options.onDelta?.(said(`a plan`));
            return { wait };
        });
        const turn = watched(createCursorAgent(deps())({ ...(await shielded()), policy: { permissionMode: `plan` }, signal: controller.signal }));
        await waitFor(() => expect(runs).toHaveLength(1));
        runs[0]?.();
        const requestId = await cardOf(turn.seen, `plan`);
        expect(cards.resolve({ kind: `plan`, requestId, approve: false, feedback: `use the customer with PESEL ${NUMBER}` })).toBe(`settled`);
        await waitFor(() => expect(runs).toHaveLength(2));
        controller.abort();
        runs[1]?.();
        await turn.done;

        expect(sent[1]?.prompt).toContain(`rejected the plan`);
        expect(sent[1]?.prompt).toContain(TOKEN);
        expect(sent[1]?.prompt).not.toContain(NUMBER);
    });

    // The SDK's Run keeps its methods on its prototype, so the masking session must call them, not copy them.
    test("masks what a live run is steered with, on a run whose methods live on its prototype", async () => {
        const steered: string[] = [];
        const { runs, wait } = heldRuns();
        class Run {
            wait(): Promise<unknown> {
                return wait();
            }
            cancel(): Promise<void> {
                return cancel();
            }
            async steer(text: string): Promise<string> {
                steered.push(text);
                return `complete_delivered`;
            }
        }
        create.mockResolvedValue({ agentId: `agent-1`, send: async () => new Run(), close: () => {} });
        const steering = new SteeringQueue();
        const turn = collect(createCursorAgent(deps())(await shielded({ steering })));
        await waitFor(() => expect(runs).toHaveLength(1));
        steering.push(`only the one with PESEL ${NUMBER}`);
        await waitFor(() => expect(steered).toEqual([`only the one with PESEL ${TOKEN}`]));
        runs[0]?.();
        expect(errorsOf(await turn)).toEqual([]);
    });

    test("sends nothing, and says the turn was unshielded, when a message cannot be masked", async () => {
        const { sent } = agentThat();
        const mask = async (): Promise<string> => {
            throw new Error(`reader down`);
        };
        const events = await collect(createCursorAgent(deps())(await shielded({}, { mask })));
        expect(sent).toEqual([]);
        expect(errorsOf(events)).toEqual([expect.objectContaining({ code: `privacy-unshielded` })]);
        expect(events.at(-1)).toEqual({ kind: `done` });
    });
});

const QUESTION = {
    question: `Which store?`,
    header: `Store`,
    multiSelect: false,
    options: [
        { label: `Postgres`, description: `p` },
        { label: `SQLite`, description: `s` },
    ],
};

// The live failure this covers: a card raised inside a custom tool waited for the next delta to be flushed out, and the
// tool parked on that card is precisely what stops the deltas. The question was never shown, so it was never answered,
// and the turn stood there until it was stopped — at which point the card finally appeared, unanswerable.
test("a question raised inside a tool is streamed while that tool is still waiting for its answer", async () => {
    const { runs, wait } = heldRuns();
    let asked: Promise<unknown> | undefined;
    agentThat(() => {
        // Cursor invokes a custom tool inside its own loop and deltas nothing until the handler returns.
        const ask = createdOptions().local?.customTools?.[`mcp__ui__ask`] as SDKCustomTool;
        asked = Promise.resolve(ask.execute({ questions: [QUESTION] }, {}));
        return { wait };
    });

    const turn = watched(createCursorAgent(deps())(asking()));
    const requestId = await cardOf(turn.seen, `question`);
    expect(cards.resolve({ kind: `question`, requestId, answers: { [QUESTION.question]: [`Postgres`] } })).toBe(`settled`);
    expect(await asked).toEqual({ content: [{ type: `text`, text: `The user answered:\n- Store: Postgres` }] });

    runs[0]?.();
    const events = await turn.done;
    // The card's resolution is a pushed frame too, and the transcript replays the answered card from it.
    expect(events.filter((event) => event.kind === `resolved`)).toEqual([{ kind: `resolved`, requestId, reply: expect.anything() }]);
    expect(events.at(-1)).toEqual({ kind: `done` });
});

// The relay gives a message up the moment it hands it to the run, so a steer the run hands back ("revert_to_followup")
// is the adapter's to deliver: the SDK says to send it as an ordinary follow-up, which is what Codex does with a refused
// steer. Dropping it lost what the person typed while the turn was still running.
test("a steer the run hands back is sent as a follow-up once the run settles, and one it took is not sent again", async () => {
    const steered: string[] = [];
    const { runs, wait } = heldRuns();
    const steer = async (text: string) => {
        steered.push(text);
        return text === `also cover the CLI` ? `complete_delivered` : `revert_to_followup`;
    };
    const { sent } = agentThat(() => ({ wait, steer }));
    const steering = new SteeringQueue();

    const turn = collect(createCursorAgent(deps())(request({ steering })));
    await waitFor(() => expect(runs).toHaveLength(1));
    steering.push(`also cover the CLI`);
    steering.push(`use SQLite instead`);
    await waitFor(() => expect(steered).toEqual([`also cover the CLI`, `use SQLite instead`]));
    runs[0]?.();
    await waitFor(() => expect(runs).toHaveLength(2));
    // Admission closed as the run settled: a message from here on is refused at the route, not left unread.
    expect(steering.push(`too late`)).toBe(false);
    runs[1]?.();
    const events = await turn;

    expect(sent.map(({ prompt }) => prompt)).toEqual([request().spec.prompt, `use SQLite instead`]);
    expect(errorsOf(events)).toEqual([]);
    expect(events.at(-1)).toEqual({ kind: `done` });
});

// Two live failures. An OOM kill took the daemon down mid-run, and the SDK's store kept that run RUNNING on disk: every
// later send on the agent threw "already has active run", so a resumed agent's first send expires it, and only that one.
// And two phases share one queue, since the tools that push into it are bound once: what ends the planning phase's drain
// must not still be sitting in it when the approved phase starts.
test("an approved plan streams its executing phase, and only a resumed agent's first send expires an orphaned run", async () => {
    const { sent, agent } = agentThat((_prompt, options) => void options.onDelta?.(said(sent.length === 1 ? `ship it` : `working on it`)));
    resume.mockResolvedValue(agent);
    const turn = watched(createCursorAgent(deps())({ ...request({ sessionId: `agent-1` }), policy: { permissionMode: `plan` } }));
    const requestId = await cardOf(turn.seen, `plan`);
    // Planning holds the prose back rather than streaming it: the plan is what the phase captured.
    expect(turn.seen).toContainEqual(expect.objectContaining({ kind: `plan`, text: `ship it` }));
    expect(cards.resolve({ kind: `plan`, requestId, approve: true })).toBe(`settled`);
    const events = await turn.done;

    expect(events.filter((event) => event.kind === `delta`)).toEqual([{ kind: `delta`, text: `working on it` }]);
    expect(events.at(-1)).toEqual({ kind: `done` });
    expect(resume.mock.calls.map(([agentId]) => agentId)).toEqual([`agent-1`]);
    expect(sent.map(({ options }) => options.local)).toEqual([{ force: true }, undefined]);

    await collect(createCursorAgent(deps())(request()));
    expect(sent.at(-1)?.options.local).toBeUndefined();
});

// By the SDK's own classes, not message text. The catch-all is not "unknown agent": coding it session-not-found dropped
// the wedged "already has active run" session without a word.
test.each([
    [new RateLimitError(`You've hit your usage limit.`), { code: `rate_limit` }],
    [new AuthenticationError(`Unauthorized.`), { message: expect.stringContaining(`Connect your Cursor account again`) }],
    [new AgentBusyError(`busy`), { code: `agent-busy` }],
    [new AgentNotFoundError(`no agent here`), { code: `session-not-found` }],
    [new NetworkError(`socket hang up`), { code: `provider-outage` }],
    [Object.assign(new UnknownAgentError(`Forbidden.`), { code: `role_forbidden` }), { code: `account-not-entitled` }],
    [new UnknownAgentError(`Agent agent-1 already has active run`), { kind: `error`, message: `Agent agent-1 already has active run` }],
])("what the SDK throws is reported as the failure it is: %s", async (error, frame) => {
    agentThat(async () => {
        throw error;
    });
    const events = await collect(createCursorAgent(deps())(request()));
    expect(errorsOf(events)).toEqual([`kind` in frame ? frame : expect.objectContaining(frame)]);
    expect(events.at(-1)).toEqual({ kind: `done` });
});

// THE RUNTIME PROCESS an isolated turn's agent lives in (cursor-host.ts), stood in for here; the real one is
// cursor-host.integration.test.ts's.
describe("a turn anchored in a mount namespace", () => {
    const plan = { worktree: `${HISTORY_ROOT}/worktrees/c1/work`, root: WORKSPACE_ROOT, mirrors: [], overlays: `${HISTORY_ROOT}/overlays/c1`, fence: undefined };
    let namespace: NamespaceEntryReference;
    beforeEach(() => {
        namespace = registerMountEntry(62_006);
    });
    afterEach(() => {
        forgetNamespaceEntry(namespace);
    });
    const anchored = (base = request(), reference = namespace): AgentRequest<CursorCredential> => ({
        ...base,
        spec: { ...base.spec, spawnDepth: 1, isolation: { plan, anchor: { pid: reference.pid, cwd: WORKSPACE_ROOT, plan, namespace: reference, dispose: () => {} } } },
    });

    type RuntimeAnswer = (call: HostCall, emit: (message: RuntimeMessage) => void) => CallResult | Promise<CallResult>;

    // The process as the daemon sees it: every call it is sent is recorded, and answered by `answer`, which can push its
    // own messages first, as the real one streams deltas and relays tool calls before it replies. `replied` settles on
    // the first message that is not a call: the answer to a tool the runtime relayed.
    const fakeRuntime = (answer: RuntimeAnswer) => {
        const calls: HostCall[] = [];
        const replies: HostMessage[] = [];
        const spawned: { command: string; args: readonly string[]; spawnDepth: number }[] = [];
        const replied = Promise.withResolvers<void>();
        const child = Object.assign(new EventEmitter(), {
            stdout: null,
            stderr: null,
            connected: true,
            exitCode: null,
            signalCode: null,
            disconnect: () => {},
            kill: () => true,
            send: (message: HostMessage, done: (error: Error | null) => void) => {
                done(null);
                if (message.kind !== `call`) {
                    replies.push(message);
                    replied.resolve();
                    return true;
                }
                calls.push(message.call);
                const emit = (reply: RuntimeMessage): void => void child.emit(`message`, reply);
                void Promise.resolve()
                    .then(() => answer(message.call, emit))
                    .then((value) => emit({ kind: `reply`, seq: message.seq, ok: true, value }));
                return true;
            },
        });
        const runtime: NonNullable<CursorAgentDeps[`runtime`]> = {
            command: { file: `/usr/local/bin/node`, args: [`/opt/sandbox/cursor-agent-runtime.js`] },
            spawn: (command, args, spawnDepth) => {
                spawned.push({ command, args, spawnDepth });
                return child;
            },
        };
        return { calls, replies, replied: replied.promise, spawned, cursor: createCursorAgent({ ...deps(), runtime }), child };
    };

    // What a runtime answers for one ordinary turn: the agent opened, one delta, the run finished.
    const oneTurn: RuntimeAnswer = (call, emit) => {
        switch (call.method) {
            case `open`:
                return { agentId: `agent-ns` };
            case `send`:
                emit({ kind: `delta`, run: call.run, update: { type: `text-delta`, text: `from the worktree` } });
                return { steerable: false };
            case `wait`:
                return { status: `finished` };
            default:
                return null;
        }
    };

    test("has its SDK agent born there, at /work as the namespace sees it, and nothing of the reference on its wire", async () => {
        const fake = fakeRuntime(oneTurn);
        const events = await collect(fake.cursor(anchored()));

        // nsenter into the anchor's namespace by pid, cwd resolved there, so /work is the worktree before the SDK loads.
        const argv = nsenterArgv(namespace.pid, WORKSPACE_ROOT, `/usr/local/bin/node`, [`/opt/sandbox/cursor-agent-runtime.js`, SDK_ENTRY]);
        expect(fake.spawned).toEqual([{ ...argv, spawnDepth: 1 }]);
        expect(argv.args.slice(0, 2)).toEqual([`--mount=/proc/62006/ns/mnt`, `--wdns=${WORKSPACE_ROOT}`]);
        // Nothing of the SDK ran in the daemon: the agent was opened in the runtime, scoped to the namespace's /work.
        expect(create).not.toHaveBeenCalled();
        expect(fake.calls.map((call) => call.method)).toEqual([`open`, `send`, `wait`, `close`]);
        expect(fake.calls[0]).toMatchObject({ options: { apiKey: `key`, local: { cwd: WORKSPACE_ROOT } } });
        expect(JSON.stringify(fake.calls)).not.toContain(String(namespace.pid));
        expect(events).toContainEqual({ kind: `session`, sessionId: `agent-ns` });
        expect(events).toContainEqual({ kind: `delta`, text: `from the worktree` });
        expect(errorsOf(events)).toEqual([]);
        expect(events.at(-1)).toEqual({ kind: `done` });
    });

    test("is refused before a runtime is spawned when its reference is stale or rebuilt, its pid perhaps another's by now", async () => {
        const stale = registerMountEntry(62_007);
        forgetNamespaceEntry(stale);
        const replacement = registerMountEntry(stale.pid);
        const fake = fakeRuntime(oneTurn);
        for (const reference of [stale, { ...replacement }]) {
            const events = await collect(fake.cursor(anchored(request(), reference)));
            expect(events).toEqual([{ kind: "error", message: "namespace anchor 62007 reference is not registered" }, { kind: "done" }]);
        }
        expect(fake.spawned).toEqual([]);
        forgetNamespaceEntry(replacement);
    });

    test("has a custom tool the SDK calls there run in the daemon, and its answer sent back", async () => {
        const fake = fakeRuntime((call, emit) => {
            if (call.method === `send`) {
                emit({ kind: `tool`, call: 0, name: `mcp__ui__ask`, args: { questions: [QUESTION] }, toolCallId: `t1` });
                return { steerable: false };
            }
            // The run holds until the tool has been answered, as Cursor's loop does.
            return call.method === `wait` ? fake.replied.then(() => ({ status: `finished` })) : oneTurn(call, emit);
        });
        const turn = watched(fake.cursor(anchored(asking())));
        const requestId = await cardOf(turn.seen, `question`);
        expect(cards.resolve({ kind: `question`, requestId, answers: { [QUESTION.question]: [`SQLite`] } })).toBe(`settled`);
        await turn.done;

        // The open call named the tool without its handler, which stayed here.
        const tools = fake.calls.flatMap((call) => (call.method === `open` ? call.tools : []));
        expect(tools.map((tool) => tool.name)).toContain(`mcp__ui__ask`);
        expect(tools.every((tool) => !(`execute` in tool))).toBe(true);
        expect(fake.replies).toEqual([{ kind: `tool-reply`, call: 0, ok: true, value: { content: [{ type: `text`, text: `The user answered:\n- Store: SQLite` }] } }]);
    });

    test("ends with the runtime's exit when it dies mid-turn, rather than running on", async () => {
        const fake = fakeRuntime((call, emit) => (call.method === `wait` ? new Promise(() => {}) : oneTurn(call, emit)));
        const turn = collect(fake.cursor(anchored()));
        await waitFor(() => expect(fake.calls.map((call) => call.method)).toContain(`wait`));
        fake.child.emit(`exit`, 137, null);
        const events = await turn;
        expect(errorsOf(events)).toEqual([expect.objectContaining({ message: expect.stringContaining(`The Cursor runtime process exited (137)`) })]);
        expect(events.at(-1)).toEqual({ kind: `done` });
    });
});

// THE OWNER'S PROMPT IN PLACE OF CURSOR'S (options.d.ts `systemPrompt`): entitlement-gated server-side, so a turn tries
// it, and an account refused falls back to folding it onto Cursor's base, remembered for that account's later turns.
test("an owner's own system prompt replaces Cursor's; an account refused that runs the turn again with it appended, and is not asked again", async () => {
    const own = () => request({ systemPromptMode: `custom`, systemPrompt: `You are terse.` });
    const cursor = createCursorAgent(deps());
    const { agent } = agentThat((_prompt, options) => void options.onDelta?.(said(`ok`)));
    await collect(cursor(own()));
    expect(createdOptions().systemPrompt).toBe(`You are terse.`);
    expect(registered[0]?.systemAppend).toBeUndefined();

    agentThat(async () => {
        throw new Error(`[invalid_argument] --system-prompt is not available for this account`);
    }, `agent-refused`);
    resume.mockResolvedValue(agent);
    const events = await collect(cursor(own()));
    // The refusal never reaches the person: the turn ran again on the agent it had opened.
    expect(errorsOf(events)).toEqual([]);
    expect(events).toContainEqual({ kind: `delta`, text: `ok` });
    expect(resume).toHaveBeenLastCalledWith(`agent-refused`, expect.not.objectContaining({ systemPrompt: expect.anything() }));
    expect(registered.at(-1)?.systemAppend).toBe(`You are terse.`);

    create.mockResolvedValue(agent);
    await collect(cursor(own()));
    expect(createdOptions().systemPrompt).toBeUndefined();
});

// Cursor's own commands (.cursor/commands/*.md): published for the composer's `/`, and a message opening with one is
// sent as its text.
test("the project's commands are published, and `/name` is sent as the command's text", async () => {
    const cwd = mkdtempSync(join(tmpdir(), `cursor-commands-`));
    mkdirSync(join(cwd, `.cursor`, `commands`), { recursive: true });
    writeFileSync(join(cwd, `.cursor`, `commands`, `review.md`), `# Review the diff\n\nRead the staged diff and list risks.`);
    const { sent } = agentThat();
    const events = await collect(createCursorAgent(deps())(request({ cwd, prompt: `/review focus on auth` })));

    expect(events).toContainEqual({ kind: `commands`, items: [{ name: `review`, description: `Review the diff` }] });
    expect(sent.map(({ prompt }) => prompt)).toEqual([`# Review the diff\n\nRead the staged diff and list risks.\n\nfocus on auth`]);
});

// A turn held to a tool list (cursor-tool-list.ts): the header offers only its built-ins, only the servers and custom
// tools it names are mounted, every `Task` child gets the same headers, and the hooks that check each call are given it.
describe("a turn carrying a tool list", () => {
    const listed = (...allowedTools: string[]): AgentRequest<CursorCredential> => ({
        ...request(),
        policy: { allowedTools, permissionMode: `default` },
        tools: {
            remote: [
                { name: `crm`, url: `http://127.0.0.1:8787/mcp/crm` },
                { name: `mail`, url: `http://127.0.0.1:8787/mcp/mail` },
            ],
        },
    });

    test("is offered only the listed built-ins and servers, its list and its person given to the hooks", async () => {
        agentThat();
        await collect(createCursorAgent(deps())(listed(`Read`, `Bash(git log:*)`, `mcp__crm`)));
        const options = createdOptions();
        expect(options.tools?.toSorted()).toEqual([`await`, `mcp`, `read`, `shell`]);
        expect(Object.keys(options.mcpServers ?? {})).toEqual([`crm`]);
        expect(options.local?.subagentInherit).toEqual({});
        expect(registered[0]?.allowedTools).toEqual([`Read`, `Bash(git log:*)`, `mcp__crm`]);
        expect(Object.keys(registered[0] ?? {})).toContain(`owner`);
    });

    test("is refused before anything starts when the hooks that check it are not installed", async () => {
        const events = await collect(createCursorAgent(deps(false))(listed(`Read`)));
        expect(create).not.toHaveBeenCalled();
        expect(events).toEqual([{ kind: `error`, message: expect.stringContaining(`hooks that hold Cursor to that list`), own: true }, { kind: `done` }]);
    });
});

// The worn role's own skills are handed to Cursor's loader as a second workspace root, gone once the turn ends.
test("a role's kit rides as a workspace root laid out as Cursor reads one, removed when the turn ends", async () => {
    const kit = join(mkdtempSync(join(tmpdir(), `cursor-kit-`)), `review-checklist`);
    mkdirSync(kit);
    writeFileSync(join(kit, `SKILL.md`), `---\nname: review-checklist\ndescription: d\n---\nbody\n`);
    const laid = () => (createdOptions().local?.dirs ?? []).map((dir) => existsSync(join(dir, `.agents`, `skills`, `review-checklist`, `SKILL.md`)));
    let during: boolean[] = [];
    agentThat(() => {
        during = laid();
    });
    await collect(createCursorAgent(deps())(request(), { skills: { kit: [kit], denied: [] } }));
    expect(during).toEqual([true]);
    expect(laid()).toEqual([false]);
});
