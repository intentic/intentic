import { setTimeout as sleep } from "node:timers/promises";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { unstubbed } from "@intentic/testing";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentRequest, MuseCredential } from "../../agent/providers/agent-request.js";
import { SteeringQueue } from "../../agent/checkpoints/agent-steering.js";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { createMuseAgent } from "./muse-agent.js";
import { MUSE_HELD } from "./muse-held.js";
import { heldFresh, heldMuse, type Message, museLogs, pastIn } from "./muse-held.testing.js";
import { fakeMuse, type FakeMuseOptions, museShellApproval } from "./muse-host.testing.js";

// A Muse that outlived its daemon: what its logs say about going on with it, and what it and the next daemon's client hear
// of each other. Its client is the real one, on the SDK's own connection; the whole program is e2e/held-engines.e2e.test.ts's.

const command = (id: number, method: string, commandId: string, params: object = {}): object => ({ jsonrpc: "2.0", id, method, params: { sessionId: "s1", ...params, commandId } });
const says = (text: string): object => ({ input: [{ type: "text", text }] });
const taken = (id: number, commandId: string, more: object = {}): object => ({ jsonrpc: "2.0", id, result: { commandId, status: "accepted", ...more } });
const refused = (id: number): object => ({ jsonrpc: "2.0", id, error: { code: -32030, message: "no turn is running", data: { kind: "commandRejected" } } });
const tells = (method: string, params: object): object => ({ jsonrpc: "2.0", method, params: { sessionId: "s1", turnId: "c-go", ...params } });

const OPENED = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    { jsonrpc: "2.0", method: "initialized" },
    { jsonrpc: "2.0", id: 2, method: "model/list", params: {} },
    command(3, "session/start", "c-open"),
    command(4, "session/setPermissionProfile", "c-profile", { profileId: ":ask-me" }),
    command(5, "turn/start", "c-go", says("go")),
];
const SAID = [
    { jsonrpc: "2.0", id: 1, result: { schema: { fingerprint: "sha256:other" } } },
    { jsonrpc: "2.0", id: 2, result: { models: [] } },
    { jsonrpc: "2.0", id: 3, result: { session: { sessionId: "s1", modelId: "muse-spark-1.2", permissionState: { profileId: null } } } },
    taken(4, "c-profile"),
    taken(5, "c-go", { turnId: "c-go" }),
    tells("turn/started", { commandId: "c-go" }),
];
const OVER = tells("turn/completed", { terminal: "completed" });

const CHOICES = [
    { choiceId: "allow_once", decision: "approved", scope: "once" },
    { choiceId: "abort", decision: "abort", scope: "once", acceptsFeedback: true },
];
const stage = (sourceIndex: number): object => ({ approvalId: "a1", availableChoices: CHOICES, currentRequirementId: { approvalId: "a1", sourceIndex } });
const REQUESTED = tells("approval/requested", {
    ...stage(0),
    toolName: "bash",
    rawArgs: JSON.stringify({ command: "touch x; echo y" }),
    subject: { kind: "shell", command: "touch x; echo y", workspaceRoot: WORKSPACE_ROOT },
});
const decides = (id: number, sourceIndex: number): object =>
    command(id, "approval/decide", `c-decide-${String(sourceIndex)}`, { approvalId: "a1", choiceId: "allow_once", requirementId: { approvalId: "a1", sourceIndex } });

const cards = parkedCards(memoryFleet().conversations);
const request = (spec: Partial<AgentRequest<MuseCredential>["spec"]>, policy: AgentRequest["policy"] = {}): AgentRequest<MuseCredential> => ({
    execution: unstubbed("execution", {}),
    spec: { prompt: "go", cwd: WORKSPACE_ROOT, conversationId: "c1", ...spec },
    policy,
    tools: {},
    credential: { kind: "muse", apiKey: "meta-key" },
    hooks: { cards },
    signal: new AbortController().signal,
});

const agent = createMuseAgent({ binary: async () => "/opt/muse/muse" });

// The turn to its end; `on` hears each frame as it comes.
const collect = async (turn: AsyncIterable<AgentEvent>, on: (event: AgentEvent) => Promise<void> | void = () => undefined): Promise<AgentEvent[]> => {
    const events: AgentEvent[] = [];
    for await (const event of turn) {
        events.push(event);
        await on(event);
    }
    return events;
};

// Answers what every turn asks of its host besides what a test is about.
const answersRest = ({ id, method }: Message, say: (...messages: readonly object[]) => void): void => {
    if (method === "usage/read") {
        say({ jsonrpc: "2.0", id, result: {} });
    }
};

const named = (heard: readonly Message[], method: string): Message[] => heard.filter((message) => message["method"] === method);

test.each([
    ["no prompt yet", museLogs(OPENED.slice(0, 5)), "had not been told its prompt"],
    ["stopped", museLogs([...OPENED, command(6, "turn/interrupt", "c-stop")]), "being stopped"],
    ["dead mid-turn", museLogs(OPENED, SAID, true), "gone before its turn was over"],
    ["a plan approved, or checks its turn ended on", museLogs([...OPENED, command(6, "turn/start", "c-more", says("Go ahead."))], [...SAID, OVER]), "past its first prompt"],
])("a Muse with %s is not gone on with, and why is said", (_what, from, why) => {
    expect((MUSE_HELD.past(from) as { readonly not: string }).not).toContain(why);
});

test("one that was over before it ended is", () => {
    expect(pastIn(museLogs(OPENED, [...SAID, OVER], true)).steered).toBe(0);
});

test("a steer it took is done with, one it refused is the client's still, and one asked twice for a busy Muse is one", () => {
    const steer = (id: number, text: string): object => command(id, "turn/steer", `c-${text}`, says(text));
    const past = pastIn(museLogs([...OPENED, steer(6, "a"), steer(7, "a"), steer(8, "b"), command(9, "turn/start", "c-later", says("b")), steer(10, "c")], [...SAID, refused(6), taken(7, "c-a"), refused(8)]));
    expect([past.steered, past.again]).toEqual([3, ["b", "c"]]);
    const under = past.commandIds();
    expect(["session/start", "turn/start", "turn/steer", "turn/start", "turn/steer", "turn/steer", "approval/decide"].map(under)).toEqual(["c-open", "c-go", "c-b", "c-later", "c-c", undefined, undefined]);
});

test("what a line of the client's says into the turn is told by its words", () => {
    const line = (method: string, text: string): string => JSON.stringify(command(9, method, "c", says(text)));
    expect(MUSE_HELD.says(line("turn/steer", "a"), ["a", "b"])).toBe(1);
    expect(MUSE_HELD.says(line("turn/steer", "a"), ["b"])).toBe(0);
    expect(MUSE_HELD.says(line("turn/start", "refused\n\na\n\nb"), ["a", "b", "c"])).toBe(2);
    expect(MUSE_HELD.says(line("turn/start", "Say ab"), ["a", "b"])).toBe(0);
    expect(MUSE_HELD.says(line("session/setModel", "a"), ["a"])).toBeUndefined();
});

test("an approval nobody answered waits for a person at the next daemon, and nothing lets its call run before", async () => {
    const { held, heard } = heldMuse(museLogs([...OPENED, { jsonrpc: "2.0", id: 1, result: {} }], [...SAID, tells("approval/request", { ...stage(0) }), REQUESTED]), (message, say) => {
        answersRest(message, say);
        if (message["method"] === "approval/decide") {
            const { commandId } = message["params"] as { readonly commandId: string };
            // Muse names the last stage once more as it settles.
            say(tells("approval/updated", stage(0)), { jsonrpc: "2.0", id: message.id, result: { commandId, status: "accepted" } }, tells("approval/resolved", { approvalId: "a1" }));
            say(tells("item/completed", { item: { itemId: "m1", kind: "agentMessage", status: "completed", turnId: "c-go", text: "Ran." } }), OVER);
        }
    });
    const events = await collect(agent(request({ held }, { permissionMode: "default" })), async (event) => {
        if (event.kind === "permission") {
            await sleep(50);
            expect(heard).toEqual([]);
            setTimeout(() => cards.resolve({ kind: "permission", requestId: event.requestId, decision: "once" }), 0);
        }
    });
    expect(events.filter(({ kind }) => kind === "permission" || kind === "error")).toMatchObject([{ kind: "permission", program: { text: "touch x; echo y" } }]);
    expect(events).toContainEqual({ kind: "delta", text: "Ran." });
    expect(named(heard, "approval/decide").map((message) => message["params"])).toMatchObject([{ approvalId: "a1", choiceId: "allow_once", requirementId: { sourceIndex: 0 } }]);
});

test("an approval answered in part goes on from the stage that is open, as its first one was answered", async () => {
    const { held, heard } = heldMuse(museLogs([...OPENED, decides(6, 0)], [...SAID, REQUESTED, tells("approval/updated", stage(1)), taken(6, "c-decide-0")]), (message, say) => {
        answersRest(message, say);
        if (message["method"] === "approval/decide") {
            say({ jsonrpc: "2.0", id: message.id, result: { status: "accepted" } }, OVER);
        }
    });
    const events = await collect(agent(request({ held }, { permissionMode: "default" })));
    expect(events.filter(({ kind }) => kind === "permission" || kind === "error")).toEqual([]);
    expect(named(heard, "approval/decide").map((message) => message["params"])).toMatchObject([{ choiceId: "allow_once", requirementId: { sourceIndex: 1 } }]);
});

test("what was settled is not asked or answered again, and an answer Muse refused is", async () => {
    const question = (userInputId: string): object =>
        tells("userInput/requested", { userInputId, questions: [{ id: "q", header: "Pick", question: "Which one?", options: [{ label: "Red" }, { label: "Blue" }], selection: { mode: "single" } }] });
    const settled = heldMuse(
        museLogs(
            [...OPENED, decides(6, 0), command(7, "userInput/answer", "c-q1", { userInputId: "q1", answers: [] })],
            [...SAID, REQUESTED, taken(6, "c-decide-0"), tells("approval/resolved", { approvalId: "a1" }), question("q1"), taken(7, "c-q1"), question("q2"), tells("userInput/settled", { userInputId: "q2" }), OVER],
        ),
        answersRest,
    );
    const events = await collect(agent(request({ held: settled.held }, { permissionMode: "default" })));
    expect(events.map(({ kind }) => kind)).not.toContain("permission");
    expect(events.map(({ kind }) => kind)).not.toContain("question");
    expect(settled.heard.map((message) => message["method"])).toEqual(["usage/read"]);
    expect(pastIn(museLogs([...OPENED, decides(6, 0)], [...SAID, REQUESTED, refused(6)])).decided.size).toBe(0);
});

test("a steer nobody took is said once: the one Muse refused in the next prompt, and the one it never heard into its turn", async () => {
    const steer = (id: number, text: string): object => command(id, "turn/steer", `c-${text}`, says(text));
    const { held, heard, say } = heldMuse(
        museLogs([...OPENED, steer(6, "a"), steer(7, "b"), steer(8, "c")], [...SAID, taken(6, "c-a"), refused(7)]),
        (message, sayNow) => {
            answersRest(message, sayNow);
            const { commandId } = (message["params"] ?? {}) as { readonly commandId: string };
            if (message["method"] === "turn/steer") {
                sayNow({ jsonrpc: "2.0", id: message.id, result: { commandId, status: "accepted" } }, OVER);
            } else if (message["method"] === "turn/start") {
                sayNow({ jsonrpc: "2.0", id: message.id, result: { commandId, status: "accepted", turnId: commandId } }, tells("turn/completed", { turnId: commandId, terminal: "completed" }));
            }
        },
        { waiting: ["d"] },
    );
    const steering = new SteeringQueue();
    held.hearSteers(steering);
    const turn = collect(agent(request({ held, steering })));
    await sleep(50);
    expect(heard).toEqual([]);
    say(taken(8, "c-c"));
    await turn;
    expect(heard.flatMap((message) => (message["params"] as { readonly input?: readonly [{ readonly text: string }] }).input?.map(({ text }) => `${String(message["method"])} ${text}`) ?? [])).toEqual(["turn/steer d", "turn/start b"]);
});

test("a held Muse is told its prompt only once it asks people about what it would not run itself", async () => {
    const fresh = async (options: FakeMuseOptions): Promise<{ readonly methods: readonly string[]; readonly events: readonly AgentEvent[] }> => {
        const muse = fakeMuse(options);
        const events = await collect(createMuseAgent({ open: muse.open, binary: async () => "/opt/muse/muse" })(request({ held: heldFresh() })));
        return { methods: muse.commands.map(({ method }) => method), events };
    };
    const asks = await fresh({ turns: [(turn) => turn.complete()] });
    expect(asks.methods).toEqual(["session/start", "session/setPermissionProfile", "turn/start"]);
    const cannot = await fresh({ profileRefused: true, turns: [(turn) => turn.complete()] });
    expect(cannot.methods).toEqual(["session/start", "session/setPermissionProfile"]);
    expect(cannot.events.filter(({ kind }) => kind === "error")).toHaveLength(1);
});

test("a held Muse's approval is answered once, though Muse names its last stage again as it settles", async () => {
    const decisions = async (held: boolean): Promise<number> => {
        const muse = fakeMuse({
            turns: [
                async (turn) => {
                    museShellApproval(turn, "a1", "touch x");
                    await turn.next("approval/decide");
                    turn.emit("approval/updated", { sessionId: turn.sessionId, approvalId: "a1", availableChoices: [{ choiceId: "allow_once", decision: "approved", scope: "once" }], currentRequirementId: { approvalId: "a1", sourceIndex: 0 } });
                    turn.complete();
                },
            ],
        });
        await collect(createMuseAgent({ open: muse.open, binary: async () => "/opt/muse/muse" })(request(held ? { held: heldFresh() } : {})));
        return muse.commands.filter(({ method }) => method === "approval/decide").length;
    };
    expect([await decisions(true), await decisions(false)]).toEqual([1, 2]);
});
