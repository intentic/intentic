import { agent as acpAgent, client, methods, type RequestPermissionResponse } from "@agentclientprotocol/sdk/unstable";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { unstubbed } from "@intentic/testing";
import { stubEnv } from "@intentic/testing/bun";
import { usageLedger } from "@intentic/acp-events/usage";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { UNKNOWN_OUTCOME } from "../../agent/run/held/asked-again.js";
import type { AgentRequest, ContainerCredential, TurnPolicy } from "../../agent/providers/agent-request.js";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { createAcpAgent } from "./acp-agent.js";
import type { AcpConnections } from "./acp-connection.js";
import { sharesItsProcess } from "./acp-held.js";
import { acpLogs, type HeldAgent, heldAcp, LAUNCH, type Message, pastIn, refusalOf } from "./acp-held.testing.js";
import { turnAwaited } from "./acp-held-connection.js";
import { leftRunning } from "./acp-held-terminals.js";
import { admittedPrograms } from "./acp-permissions.js";
import { routeSessions, type SessionRouting, type TurnHooks } from "./acp-routing.js";
import type { TerminalCommand } from "./acp-terminal.js";

// An ACP agent that outlived its daemon: what its logs say about going on with it, and what it and the next daemon hear of
// each other. The whole of it, on real processes, is e2e/held-acp.e2e.test.ts's.

const OPENED = [
    { id: 0, method: "initialize", params: {} },
    { id: 1, method: "session/new", params: {} },
    { id: 2, method: "session/prompt", params: { sessionId: "s1", prompt: [{ type: "text", text: "go" }] } },
];
const SAID = [
    { id: 0, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } },
    { id: 1, result: { sessionId: "s1" } },
];
const OVER = { id: 2, result: { stopReason: "end_turn" } };
const says = (text: string): object => ({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });

const PUSH = "git push --force origin main";
// Agents number what they ask from 0 as the client does, so an ask has the number of a request the client made.
const asks = (id: number, command = PUSH): object => ({
    id,
    method: "session/request_permission",
    params: {
        sessionId: "s1",
        toolCall: { toolCallId: "c1", kind: "execute", title: command, rawInput: { command } },
        options: [
            { optionId: "once", name: "Allow once", kind: "allow_once" },
            { optionId: "no", name: "Reject", kind: "reject_once" },
        ],
    },
});
const picked = (id: number, optionId: string): object => ({ id, result: { outcome: { outcome: "selected", optionId } } });
const creates = (id: number, command = PUSH): object => ({ id, method: "terminal/create", params: { sessionId: "s1", command: "bash", args: ["-c", command] } });
const terminal = (method: string, id: number, terminalId = "acpterm-1"): object => ({ id, method: `terminal/${method}`, params: { sessionId: "s1", terminalId } });
const noted = (call: number, id = "acpterm-1"): object => ({ terminal: { id, call } });

const cards = parkedCards(memoryFleet().conversations);
const request = ({ held }: Pick<HeldAgent, "held">, policy: TurnPolicy = {}, signal = new AbortController().signal): AgentRequest<ContainerCredential> => ({
    execution: unstubbed("execution", {}),
    spec: { prompt: "go", cwd: WORKSPACE_ROOT, conversationId: "c1", held },
    policy,
    tools: {},
    credential: { kind: "container" },
    hooks: { cards },
    signal,
});

// The turn to its end; `on` hears each frame as it comes.
const turnOf = async (agent: HeldAgent, policy: TurnPolicy = {}, on: (event: AgentEvent) => Promise<void> | void = () => undefined, signal?: AbortSignal): Promise<AgentEvent[]> => {
    const run = createAcpAgent(agent.connections, { inactivityMs: 60_000, maxTurnMs: 60_000 });
    const events: AgentEvent[] = [];
    for await (const event of run("fake", LAUNCH, request(agent, policy, signal))) {
        events.push(event);
        await on(event);
    }
    return events;
};

const words = (events: readonly AgentEvent[]): string => events.map((event) => (event.kind === "delta" ? event.text : "")).join("");
const answersTo = (heard: readonly Message[], id: number): Message[] => heard.filter((message) => message["method"] === undefined && message.id === id);

test.each([
    ["no prompt yet", acpLogs(OPENED.slice(0, 2)), "had not been told its prompt"],
    ["stopped", acpLogs([...OPENED, { method: "session/cancel", params: { sessionId: "s1" } }]), "being stopped"],
    ["dead in its turn", acpLogs(OPENED, [...SAID, asks(2)], { ended: true }), "gone before its turn was over"],
    ["a plan approved, or checks its turn ended on", acpLogs([...OPENED, { ...OPENED[2], id: 3 }], [...SAID, OVER]), "past its first prompt"],
    ["no word of which program it is", { ...acpLogs(OPENED, SAID), notes: [] }, "which program"],
])("an agent with %s is not gone on with, and why is said", (_what, logs, why) => {
    expect(refusalOf(logs)).toContain(why);
});

test("one that was over before it ended is, and says all it said to the next daemon with nothing said to it", async () => {
    const agent = heldAcp(acpLogs(OPENED, [...SAID, says("All "), says("done."), OVER], { ended: true }));
    const events = await turnOf(agent);
    expect(words(events)).toBe("All done.");
    expect(events.filter(({ kind }) => kind === "error")).toEqual([]);
    expect(agent.heard).toEqual([]);
});

test("one of another version is ended for the turn to run again, with why in the log", async () => {
    const agent = heldAcp({ ...acpLogs(OPENED, SAID), notes: [{ program: { args: ["acp"], version: "acp-agent@0.9.0" } }] });
    await expect(turnOf(agent)).rejects.toThrow("could not be opened");
    expect(agent.held.givenUp).toBe(true);
    expect(agent.heard).toEqual([]);
    expect(agent.warned).toContainEqual(expect.objectContaining({ why: "its program moved to another version meanwhile" }));
});

test("a stop reaches one that was taken over, once", async () => {
    const agent = heldAcp(acpLogs(OPENED, [...SAID, says("On it.")]), ({ method }, say) => {
        if (method === "session/cancel") {
            say({ id: 2, result: { stopReason: "cancelled" } });
        }
    });
    const stop = new AbortController();
    await turnOf(agent, {}, (event) => (event.kind === "delta" ? stop.abort() : undefined), stop.signal);
    expect(agent.heard.map(({ method }) => method)).toEqual(["session/cancel"]);
});

describe("a call that needs the daemon's word", () => {
    // Made while no daemon was there, or of the one that went: either way nobody has answered it.
    test.each([
        ["its permission asked for", [...SAID, says("Then "), asks(2)]],
        ["run in a terminal, which nobody was asked about", [...SAID, says("Then "), creates(2)]],
        // The next daemon hears this one while it still opens the session, with no turn there to put it to.
        ["heard before there is a turn", [SAID[0]!, asks(2), SAID[1]!, says("Then ")]],
    ])("%s, waits for a person at the next daemon, and its answer reaches the agent once", async (_what, said) => {
        const agent = heldAcp(acpLogs(OPENED, said), ({ id, method }, say) => {
            if (method === undefined && id === 2) {
                say(says("answered."), OVER);
            }
        });
        const events = await turnOf(agent, { permissionMode: "default" }, async (event) => {
            if (event.kind === "permission") {
                await new Promise((resolve) => setTimeout(resolve, 50));
                expect(agent.heard).toEqual([]);
                setTimeout(() => cards.resolve({ kind: "permission", requestId: event.requestId, decision: "deny" }), 0);
            }
        });
        expect(events.filter(({ kind }) => kind === "permission")).toMatchObject([{ program: { text: PUSH } }]);
        expect(words(events)).toBe("Then answered.");
        // Nothing was said to it twice, and the answer to the prompt was not taken for its own ask's.
        expect(agent.heard.map(({ method }) => method).filter((method) => method !== undefined)).toEqual([]);
        expect(answersTo(agent.heard, 2)).toHaveLength(1);
        expect(JSON.stringify(answersTo(agent.heard, 2))).not.toContain("once");
    });

    // The connection as a held turn's is, for an ask that comes before its turn is bound.
    const early = () => {
        const awaited = turnAwaited();
        const routing: SessionRouting = { turns: new Map(), abandoned: new Set(), models: new Map(), thoughts: new Map(), modes: new Map(), usage: usageLedger(), awaited: awaited.turn };
        const app = acpAgent({ name: "early" });
        let answered: string | undefined;
        app.onRequest(methods.agent.session.prompt, async ({ client: to }) => {
            const { outcome } = await to.request(methods.client.session.requestPermission, (asks(0) as { readonly params: Parameters<TurnHooks["permission"]>[0] }).params);
            answered = outcome.outcome === "selected" ? outcome.optionId : outcome.outcome;
            return { stopReason: "end_turn" };
        });
        const { agent } = routeSessions(client({ name: "daemon" }), routing).connect(app);
        const over = agent.request(methods.agent.session.prompt, { sessionId: "s1", prompt: [] });
        return { awaited, over, answered: () => answered };
    };

    test("made before the turn is bound to the new daemon, waits for that turn", async () => {
        const { awaited, over, answered } = early();
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(answered()).toBeUndefined();
        const permission = jest.fn(async (): Promise<RequestPermissionResponse> => ({ outcome: { outcome: "selected", optionId: "no" } }));
        awaited.bind({ onUpdate: () => undefined, permission });
        await over;
        expect([permission.mock.calls.length, answered()]).toEqual([1, "no"]);
    });

    test("is refused, never let through, once its turn is over and nobody will come", async () => {
        const { awaited, over, answered } = early();
        awaited.end();
        await over;
        expect(answered()).toBe("no");
    });
});

describe("a command the daemon runs for it", () => {
    test("that nobody knows of any more is said to be of unknown outcome, and never runs again", async () => {
        const agent = heldAcp(acpLogs(OPENED, [...SAID, creates(0)], { notes: [noted(0)] }), ({ id, method }, say) => {
            if (method === undefined && id === 0) {
                say(OVER);
            }
        });
        const events = await turnOf(agent);
        expect(events.filter(({ kind }) => kind === "error" || kind === "permission")).toEqual([]);
        expect(JSON.stringify(answersTo(agent.heard, 0))).toContain(UNKNOWN_OUTCOME);
    });

    test("and whose terminal it has is over, with the same said in what it printed", async () => {
        const agent = heldAcp(acpLogs([...OPENED, { id: 0, result: { terminalId: "acpterm-1" } }], [...SAID, creates(0), terminal("wait_for_exit", 1)], { notes: [noted(0)] }), ({ id, method }, say) => {
            if (method === undefined && id === 1) {
                say(terminal("output", 2));
            } else if (method === undefined && id === 2) {
                say(OVER);
            }
        });
        await turnOf(agent);
        expect(answersTo(agent.heard, 1)).toMatchObject([{ result: { exitCode: 1 } }]);
        expect(answersTo(agent.heard, 2)).toMatchObject([{ result: { output: UNKNOWN_OUTCOME } }]);
    });

    test("which it gave back is not there any more", () => {
        const { terminals } = pastIn(acpLogs([...OPENED, { id: 1, result: {} }, { id: 2, result: {} }], [...SAID, terminal("release", 1), terminal("kill", 2, "acpterm-2"), terminal("kill", 3, "acpterm-3")], { notes: [noted(0), noted(5, "acpterm-2"), noted(6, "acpterm-3")] }));
        expect(terminals.map(({ id, released, killed }) => [id, released, killed])).toEqual([["acpterm-1", true, false], ["acpterm-2", false, true], ["acpterm-3", false, false]]);
    });

    test("is admitted once for each time a person allowed it, by whichever daemon", () => {
        const admittedBy = (told: readonly object[], said: readonly object[], notes: readonly unknown[] = []): boolean[] => {
            const admitted = admittedPrograms(WORKSPACE_ROOT);
            const past = pastIn(acpLogs([...OPENED, ...told], [...SAID, ...said], { notes }));
            past.admit(admitted);
            past.admit(admitted);
            return [admitted.take(PUSH, undefined), admitted.take(PUSH, undefined)];
        };
        expect(admittedBy([picked(0, "once")], [asks(0)])).toEqual([true, false]);
        // Refused, still open, or already run by the daemon that allowed it, heard of or not.
        expect(admittedBy([picked(0, "no")], [asks(0)])).toEqual([false, false]);
        expect(admittedBy([], [asks(0)])).toEqual([false, false]);
        expect(admittedBy([picked(0, "once"), { id: 1, result: { terminalId: "acpterm-1" } }], [asks(0), creates(1)], [noted(1)])).toEqual([false, false]);
        expect(admittedBy([picked(0, "once")], [asks(0), creates(1)], [noted(1)])).toEqual([false, false]);
        // Asked to run and not begun: it is the next daemon's to run, and was allowed.
        expect(admittedBy([picked(0, "once")], [asks(0), creates(1)])).toEqual([true, false]);
    });
});

describe("the commands turns left running", () => {
    const command = (): TerminalCommand & { readonly stopped: () => boolean; readonly end: () => void } => {
        const { promise, resolve } = Promise.withResolvers<{ readonly code: undefined; readonly output: string }>();
        let stopped = false;
        return { ended: promise, stop: () => (stopped = true), stopped: () => stopped, end: () => resolve({ code: undefined, output: "" }) };
    };

    test("end once their conversation has been idle for as long as a warm process is kept, or with their agent", () => {
        jest.useFakeTimers();
        try {
            const left = leftRunning(1_000);
            const [one, other] = [command(), command()];
            left.idle("fake", "s1", [one]);
            left.idle("fake", "s2", [other]);
            jest.advanceTimersByTime(900);
            left.busy("s1");
            jest.advanceTimersByTime(200);
            expect([one.stopped(), other.stopped()]).toEqual([false, true]);
            left.idle("fake", "s1", []);
            jest.advanceTimersByTime(900);
            expect(one.stopped()).toBe(false);
            left.drop("another");
            expect(one.stopped()).toBe(false);
            left.drop("fake");
            expect(one.stopped()).toBe(true);
        } finally {
            jest.useRealTimers();
        }
    });
});

describe("whose turns share their agent's process", () => {
    const asked = (loads: boolean | Error): { readonly connections: AcpConnections; readonly times: () => number } => {
        let times = 0;
        const connections: AcpConnections = {
            acquire: async () => {
                throw new Error("not here");
            },
            drop: () => undefined,
            resumes: async () => {
                times += 1;
                if (loads instanceof Error) {
                    throw loads;
                }
                return loads;
            },
        };
        return { connections, times: () => times };
    };
    const at = { id: "fake", launch: LAUNCH, cwd: WORKSPACE_ROOT };
    const turn = { base: { policy: {} } };

    test("those of an agent that cannot load a session, alone", async () => {
        stubEnv("INTENTIC_REBUILT_PARTS", "held-agents,held-engines");
        expect(await sharesItsProcess(asked(false).connections, at, turn)).toEqual({ unheld: true });
        expect(await sharesItsProcess(asked(true).connections, at, turn)).toEqual({});
        // One that does not start says why as its turn starts it.
        expect(await sharesItsProcess(asked(new Error("no such program")).connections, at, turn)).toEqual({});
    });

    test("and no agent is started to be asked where none is held, or for a turn that is not", async () => {
        const agent = asked(false);
        for (const parts of ["held-agents", "held-engines,-held-agents"]) {
            stubEnv("INTENTIC_REBUILT_PARTS", parts);
            expect(await sharesItsProcess(agent.connections, at, turn)).toEqual({});
        }
        stubEnv("INTENTIC_REBUILT_PARTS", "held-agents,held-engines");
        expect(await sharesItsProcess(agent.connections, at, { ...turn, takenOver: true })).toEqual({});
        expect(await sharesItsProcess(agent.connections, at, { base: { policy: { sealed: true } } })).toEqual({});
        expect(agent.times()).toBe(0);
    });
});
