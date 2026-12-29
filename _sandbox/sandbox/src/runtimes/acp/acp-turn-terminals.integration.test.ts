import { unstubbed } from "@intentic/testing";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentRequest, ContainerCredential, TurnPolicy } from "../../agent/providers/agent-request.js";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { createLogger } from "../../logger.js";
import type { TerminalRunner } from "../../terminal/terminal-run.js";
import { createAcpAgent } from "./acp-agent.js";
import { createAcpConnections } from "./acp-connection.js";
import type { AcpTimeouts } from "./acp-prompt.js";
import { acpLaunchOf } from "./acp-spawn.js";

// Whose a command the daemon runs for an agent is, over one real agent process serving several conversations; only the
// runner is the test's own, keeping the signal that ends each command, in the order they started.

const cards = parkedCards(memoryFleet().conversations);
const launch = acpLaunchOf({ command: "bun src/runtimes/acp/__fixtures__/fake-acp-process.ts" });

const commands: AbortSignal[] = [];
const runner = unstubbed<TerminalRunner>("terminal", {
    visible: true,
    tryRun: (_session, _command, { signal }) =>
        new Promise((_resolve, reject) => {
            if (signal !== undefined) {
                commands.push(signal);
                signal.addEventListener("abort", () => reject(signal.reason));
            }
        }),
});
const connections = createAcpConnections(createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" }), runner);

afterEach(() => {
    connections.drop("fake");
    commands.length = 0;
});

// One conversation's turn, with the command it leaves running once that has started.
const turn = async (prompt: string, how: { readonly timeouts?: Partial<AcpTimeouts>; readonly policy?: TurnPolicy; readonly on?: (event: AgentEvent) => void } = {}) => {
    const stop = new AbortController();
    const request: AgentRequest<ContainerCredential> = {
        execution: unstubbed("execution", {}),
        spec: { prompt, cwd: process.cwd() },
        policy: how.policy ?? {},
        tools: {},
        credential: { kind: "container" },
        hooks: { cards },
        signal: stop.signal,
    };
    const started = Promise.withResolvers<AbortSignal | undefined>();
    const agent = createAcpAgent(connections, { inactivityMs: 60_000, maxTurnMs: 60_000, ...how.timeouts });
    const ended = (async () => {
        const events: AgentEvent[] = [];
        for await (const event of agent("fake", launch, request)) {
            events.push(event);
            if (event.kind === "terminal") {
                started.resolve(commands.at(-1));
            }
            how.on?.(event);
        }
        return events;
    })();
    return { stop: () => stop.abort(), ended, command: await Promise.race([started.promise, ended.then(() => undefined)]) };
};

test("a stop ends the command its turn left running, and no other conversation's", async () => {
    const other = await turn("leave-command stall");
    const stopped = await turn("leave-command stall");
    stopped.stop();
    await stopped.ended;
    expect([stopped.command?.aborted, other.command?.aborted]).toEqual([true, false]);
    other.stop();
    await other.ended;
    expect(other.command?.aborted).toBe(true);
});

test("a turn given up on takes its command with it, and no other conversation's", async () => {
    const other = await turn("leave-command stall");
    const stalled = await turn("leave-command stall", { timeouts: { inactivityMs: 500 } });
    expect(await stalled.ended).toContainEqual(expect.objectContaining({ kind: "error", code: "provider-outage" }));
    expect([stalled.command?.aborted, other.command?.aborted]).toEqual([true, false]);
    other.stop();
    await other.ended;
});

test("a stop at the plan card ends the command planning left running", async () => {
    const onPlan = Promise.withResolvers<void>();
    const planned = await turn("leave-command", { policy: { permissionMode: "plan" }, on: (event) => event.kind === "plan" && onPlan.resolve() });
    await onPlan.promise;
    expect(planned.command?.aborted).toBe(false);
    planned.stop();
    await planned.ended;
    expect(planned.command?.aborted).toBe(true);
});

test("a turn that ended by itself leaves its command running, a stop that comes later included", async () => {
    const finished = await turn("leave-command");
    await finished.ended;
    finished.stop();
    expect(finished.command?.aborted).toBe(false);
});
