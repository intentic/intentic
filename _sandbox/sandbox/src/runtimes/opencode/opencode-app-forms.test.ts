import type { OpenCodeClient, OpenCodeEvent } from "@opencode/client";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { unstubbed } from "@intentic/testing";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { Person, QuestionsAsk } from "../../agent/person/person.js";
import type { AgentTool } from "../../agent/tools/agent-tools.js";
import type { CommandGuard } from "../../guard/command-guard.js";
import { createTurnTaint } from "../../guard/turn-taint.js";
import { createOpenCodeRunner, type OpenCodeTurn } from "./opencode-agent.js";
import { FORM_UNRENDERABLE } from "./opencode-forms.js";
import type { EventOf } from "./opencode-frames.js";
import { openCodeMounts } from "./opencode-mcp.js";
import { createOpenCodeService, type OpenCodeService } from "./opencode.js";
import { eventSubscription } from "./testing/opencode-events.testing.js";
import { OPENCODE_XAI_PROVIDER } from "./xai-models.js";

// A form an MCP server raises while OpenCode calls it (elicitation/create). OpenCode cannot say which session's call
// asked, so it files the form under a session called `global` and names the server alone: on one `opencode serve`, with
// conversations sharing a directory, that name is all that says whose card it is. The service, its one event stream and
// the runner are the real ones; the server behind them is a fake client the test speaks for. Shapes as opencode 2.6.7
// sends them.

type FormInfo = EventOf<"form.created">["data"]["form"];

const TRACKER: AgentTool = { name: "tracker", url: "http://127.0.0.1:1/mcp/tracker", token: "turn-bearer" };
const AT = { headers: { "x-opencode-directory": encodeURIComponent(WORKSPACE_ROOT) } };

let serial = 0;
const stamp = () => {
    serial += 1;
    return { id: `evt_${String(serial)}`, created: serial };
};
const succeeded = (sessionID: string): OpenCodeEvent => ({
    ...stamp(),
    type: "session.execution.succeeded",
    durable: { aggregateID: sessionID, seq: serial, version: 1 },
    data: { sessionID },
});
const formOf = (id: string, server: string, fields?: FormInfo["fields"]): FormInfo => ({
    id,
    sessionID: "global",
    title: `${server} is requesting input`,
    metadata: { kind: "mcp-elicitation", server, message: "Delete project apollo?" },
    fields: fields ?? [{ key: "confirm", title: "Go ahead", description: "This cannot be undone", required: true, type: "boolean" }],
});
const raised = (form: FormInfo): OpenCodeEvent => ({ ...stamp(), type: "form.created", location: { directory: WORKSPACE_ROOT }, data: { form } });
const cancelled = (id: string): OpenCodeEvent => ({
    ...stamp(),
    type: "form.cancelled",
    location: { directory: WORKSPACE_ROOT },
    data: { id, sessionID: "global" },
});
const serverOf = (conversationId: string): string => `${openCodeMounts(conversationId, []).prefix}${TRACKER.name}`;

// How a form was answered, with the request it went out on.
type Settled = { readonly call: "reply" | "cancel"; readonly formID: string; readonly said: unknown; readonly options: unknown };

const fakeServer = () => {
    const queue: OpenCodeEvent[] = [{ id: "evt_connected", type: "server.connected", data: {} }];
    let ended = false;
    let wake = Promise.withResolvers<void>();
    const settled: Settled[] = [];
    const standing: FormInfo[] = [];
    const refuses = new Set<string>();
    let sessions = 0;
    const info = (id: string) => ({
        id,
        projectID: "p1",
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: 0, updated: 0 },
        location: { directory: WORKSPACE_ROOT },
    });
    const mounted = new Set<string>();
    const client = unstubbed<OpenCodeClient>("client", {
        event: unstubbed<OpenCodeClient["event"]>("client.event", {
            subscribe: eventSubscription((options) => {
                options?.signal?.addEventListener("abort", () => wake.resolve(), { once: true });
                return (async function* () {
                    while (options?.signal?.aborted !== true) {
                        const next = queue.shift();
                        if (next !== undefined) {
                            yield next;
                        } else if (ended) {
                            ended = false;
                            queue.unshift({ id: "evt_connected", type: "server.connected", data: {} });
                            return;
                        } else {
                            wake = Promise.withResolvers<void>();
                            await wake.promise;
                        }
                    }
                })();
            }),
        }),
        form: unstubbed<OpenCodeClient["form"]>("client.form", {
            list: async (input) => ({ location: { directory: input?.location?.directory ?? "" }, data: [...standing] }),
        }),
        mcp: unstubbed<OpenCodeClient["mcp"]>("client.mcp", {
            add: async ({ server }) => void mounted.add(server),
            remove: async ({ server }) => void mounted.delete(server),
            list: async () => ({
                location: { directory: WORKSPACE_ROOT },
                data: [...mounted].map((name) => ({ name, status: { status: "connected" as const } })),
            }),
        }),
        session: unstubbed<OpenCodeClient["session"]>("client.session", {
            create: async () => {
                sessions += 1;
                return info(`s${String(sessions)}`);
            },
            prompt: async ({ sessionID, text }) => ({
                id: `msg_${sessionID}`,
                sessionID,
                time: { created: 0 },
                type: "user",
                payload: { text },
                delivery: "queue",
            }),
            interrupt: async () => ({ interrupted: true }),
            remove: async () => {},
            log: () => (async function* () {})(),
            active: async () => ({ s1: { type: "running" }, s2: { type: "running" } }),
            form: unstubbed<OpenCodeClient["session"]["form"]>("client.session.form", {
                list: async () => [],
                reply: async ({ formID, answer }, options) => {
                    settled.push({ call: "reply", formID, said: answer, options });
                    if (refuses.has(formID)) {
                        throw new Error("InvalidAnswerError: Missing required form field: confirm");
                    }
                },
                cancel: async ({ formID, message }, options) => void settled.push({ call: "cancel", formID, said: message, options }),
            }),
        }),
        permission: unstubbed<OpenCodeClient["permission"]>("client.permission", { list: async () => [] }),
    });
    return {
        client,
        settled,
        standing,
        refuses,
        say: (...events: OpenCodeEvent[]): void => {
            queue.push(...events);
            wake.resolve();
        },
        // The stream drops and is opened again, whatever was said in between unheard.
        drop: (): void => {
            ended = true;
            wake.resolve();
        },
    };
};

let services: OpenCodeService[] = [];

afterEach(async () => {
    await Promise.all(services.map((service) => service.stop()));
    services = [];
});

const shared = () => {
    const server = fakeServer();
    const exited = Promise.withResolvers<string>();
    let running = true;
    const service = createOpenCodeService("/nonexistent/opencode-app-forms/xdg", {
        spawnServer: async () => ({
            url: "http://127.0.0.1:4100",
            headers: {},
            running: () => running,
            exited: exited.promise,
            kill: () => {
                running = false;
                exited.resolve("OpenCode's server exited (SIGTERM).");
            },
        }),
        makeClient: () => server.client,
    });
    services.push(service);
    return { server, service, runner: createOpenCodeRunner(service, { inactivityMs: 60_000, maxTurnMs: 120_000 }) };
};

const flush = async (): Promise<void> => {
    for (let turn = 0; turn < 40; turn += 1) {
        await Promise.resolve();
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
};

// One conversation's turn on the shared server: what its person was asked, answered when the test says.
const converse = (runner: ReturnType<typeof shared>["runner"], conversationId: string, overrides: Partial<OpenCodeTurn> = {}) => {
    const asked: QuestionsAsk[] = [];
    const frames: AgentEvent[] = [];
    const waiting: PromiseWithResolvers<Record<string, string[]> | undefined>[] = [];
    let ended = false;
    const person = unstubbed<Person>("person", {
        ask: async (ask, { push }) => {
            asked.push(ask);
            const requestId = `r${String(asked.length)}`;
            push({ kind: "question", requestId, questions: [...ask.questions] });
            const answer = Promise.withResolvers<Record<string, string[]> | undefined>();
            waiting.push(answer);
            ask.signal?.addEventListener("abort", () => answer.resolve(undefined), { once: true });
            const answers = await answer.promise;
            return { kind: "question", requestId, ...(answers === undefined ? { cancelled: true } : { answers }) };
        },
    });
    const turn: OpenCodeTurn = {
        prompt: "delete it",
        cwd: WORKSPACE_ROOT,
        agent: "build",
        provider: OPENCODE_XAI_PROVIDER,
        gate: unstubbed<CommandGuard>("gate", { enforcing: true }),
        taint: createTurnTaint(),
        mounts: openCodeMounts(conversationId, [TRACKER]),
        person,
        signal: new AbortController().signal,
        ...overrides,
    };
    const finished = (async () => {
        for await (const event of runner(turn)) {
            if (event.type === "intentic.frame") {
                frames.push(event.frame);
            }
        }
        ended = true;
    })();
    return {
        asked,
        frames,
        finished,
        ended: (): boolean => ended,
        answer: async (picked: string | undefined): Promise<void> => {
            const question = asked.at(-1)?.questions[0]?.question ?? "";
            waiting.at(-1)?.resolve(picked === undefined ? undefined : { [question]: [picked] });
            await flush();
        },
    };
};

// Long enough for the turn's servers to be mounted and its prompt to be out (a mount waits up to 300 ms for a rebuild).
const underWay = async (): Promise<void> => {
    await new Promise<void>((resolve) => setTimeout(resolve, 400));
    await flush();
};

test("an app's form goes on the card of the conversation whose server raised it, and only there, and is answered where it was raised", async () => {
    const { server, runner } = shared();
    const first = converse(runner, "chat-1");
    const second = converse(runner, "chat-2");
    await underWay();

    server.say(raised(formOf("frm_1", serverOf("chat-2"))));
    await flush();

    expect(first.asked).toEqual([]);
    expect(second.asked.map((ask) => ask.questions)).toEqual([
        [
            {
                question: "Delete project apollo?\n\nGo ahead: This cannot be undone",
                header: "tracker",
                multiSelect: false,
                options: [
                    { label: "Yes", description: "" },
                    { label: "No", description: "" },
                ],
            },
        ],
    ]);
    expect(second.frames.map((frame) => frame.kind)).toEqual(["question"]);
    expect(server.settled).toEqual([]);

    await second.answer("Yes");
    expect(server.settled).toEqual([{ call: "reply", formID: "frm_1", said: { confirm: true }, options: AT }]);
    server.say(succeeded("s1"), succeeded("s2"));
    await Promise.all([first.finished, second.finished]);
});

// Whatever the app asks, it asks it of a person in the middle of doing something: what answers a card for an owner who
// is away picks the first choice, which for "Delete / Keep" is the yes.
test("no app's form is one an away owner is answered for, a choice as little as a yes or no", async () => {
    const { server, runner } = shared();
    const chat = converse(runner, "chat-1");
    await underWay();
    const choice: FormInfo["fields"] = [
        {
            key: "what",
            title: "What now",
            type: "string",
            options: [
                { value: "delete", label: "Delete" },
                { value: "keep", label: "Keep" },
            ],
            custom: false,
        },
    ];

    server.say(raised(formOf("frm_1", serverOf("chat-1"))));
    await flush();
    await chat.answer("No");
    server.say(raised(formOf("frm_2", serverOf("chat-1"), choice)));
    await flush();
    await chat.answer("Keep");

    expect(chat.asked.map((ask) => ask.consent)).toEqual([true, true]);
    expect(server.settled.map(({ said }) => said)).toEqual([{ confirm: false }, { what: "keep" }]);
    server.say(succeeded("s1"));
    await chat.finished;
});

test("a form no running conversation's server raised is refused at once, where it was raised", async () => {
    const { server, runner } = shared();
    const chat = converse(runner, "chat-1");
    // A sealed request of the conversation mounts nothing, so it has no app that could ask, and nobody to put a card to.
    const sealed = converse(runner, "chat-3", { sealed: true });
    await underWay();

    server.say(raised(formOf("frm_1", serverOf("chat-2"))), raised(formOf("frm_2", "somebody-elses")), raised(formOf("frm_3", serverOf("chat-3"))));
    await flush();

    expect(server.settled).toEqual(["frm_1", "frm_2", "frm_3"].map((formID) => ({ call: "cancel", formID, said: FORM_UNRENDERABLE, options: AT })));
    expect([...chat.asked, ...sealed.asked]).toEqual([]);
    server.say(succeeded("s1"), succeeded("s2"));
    await Promise.all([chat.finished, sealed.finished]);
});

test("a page an app wants visited is refused at once rather than put on a card that cannot open it", async () => {
    const { server, runner } = shared();
    const chat = converse(runner, "chat-1");
    await underWay();

    server.say(raised(formOf("frm_1", serverOf("chat-1"), [{ key: "elicitation", type: "external", url: "https://example.com/authorize" }])));
    await flush();

    expect(server.settled).toEqual([{ call: "cancel", formID: "frm_1", said: FORM_UNRENDERABLE, options: AT }]);
    expect(chat.asked).toEqual([]);
    server.say(succeeded("s1"));
    await chat.finished;
});

test("a form raised while the stream was down is read back onto its own conversation's card, and one already on a card is not drawn twice", async () => {
    const { server, runner } = shared();
    const first = converse(runner, "chat-1");
    const second = converse(runner, "chat-2");
    await underWay();
    const open = formOf("frm_1", serverOf("chat-1"));
    server.say(raised(open));
    await flush();

    server.standing.push(open, formOf("frm_2", serverOf("chat-2")));
    server.drop();
    // The stream is opened again 250 ms after it dropped.
    await new Promise<void>((resolve) => setTimeout(resolve, 400));
    await flush();

    expect([first.asked.length, second.asked.length]).toEqual([1, 1]);
    await second.answer("Yes");
    await first.answer("No");
    expect(server.settled).toEqual([
        { call: "reply", formID: "frm_2", said: { confirm: true }, options: AT },
        { call: "reply", formID: "frm_1", said: { confirm: false }, options: AT },
    ]);
    server.say(succeeded("s1"), succeeded("s2"));
    await Promise.all([first.finished, second.finished]);
});

// An MCP server stops waiting by itself (its SDK's own limit is a minute), and OpenCode then cancels the form: left up,
// the card held the turn open for an answer nobody would read.
test("a form the app gave up on takes its card down, and the turn ends without it", async () => {
    const { server, runner } = shared();
    const chat = converse(runner, "chat-1");
    await underWay();
    server.say(raised(formOf("frm_1", serverOf("chat-1"))), succeeded("s1"));
    await flush();
    expect(chat.ended()).toBe(false);

    server.say(cancelled("frm_1"));
    await chat.finished;

    expect(server.settled).toEqual([]);
});

test("an answer OpenCode will not take leaves the form refused, not standing", async () => {
    const { server, runner } = shared();
    const chat = converse(runner, "chat-1");
    await underWay();
    server.refuses.add("frm_1");
    server.say(raised(formOf("frm_1", serverOf("chat-1"))));
    await flush();

    await chat.answer("only the archive");

    // Words of their own are neither the yes nor the no the app asked for.
    expect(server.settled.map(({ call, said, options }) => ({ call, said, options }))).toEqual([
        { call: "reply", said: { confirm: "only the archive" }, options: AT },
        { call: "cancel", said: expect.any(String), options: AT },
    ]);
    server.say(succeeded("s1"));
    await chat.finished;
});

test("a turn that fails with a form on its card takes the card down and refuses the form", async () => {
    const { server, runner } = shared();
    const chat = converse(runner, "chat-1");
    await underWay();
    server.say(raised(formOf("frm_1", serverOf("chat-1"))));
    await flush();

    server.say({
        ...stamp(),
        type: "session.execution.failed",
        durable: { aggregateID: "s1", seq: serial, version: 1 },
        data: { sessionID: "s1", error: { type: "unknown", message: "boom" } },
    });
    await chat.finished;
    await flush();

    expect(server.settled.map(({ call, formID }) => ({ call, formID }))).toEqual([{ call: "cancel", formID: "frm_1" }]);
});
