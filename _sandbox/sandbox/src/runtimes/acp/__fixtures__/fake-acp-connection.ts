import { type AgentApp, type AgentCapabilities, client, methods, PROTOCOL_VERSION } from "@agentclientprotocol/sdk/unstable";
import { type AcpDialect, plainReader } from "@intentic/acp-events/dialects";
import { usageLedger } from "@intentic/acp-events/usage";
import { opt } from "../../../opt.js";
import { type AcpConnection, childStopper, releaseSession } from "../acp-connection.js";
import { routeSessions, type SessionRouting } from "../acp-routing.js";

// A hand-built AcpConnection over the in-process composition, what acp-connection.ts produces from a spawned
// process, minus the process. Mirrors its per-session turn routing so the adapter under test is the real one.
export const fakeAcpConnection = (app: AgentApp, capabilities: AgentCapabilities = { loadSession: false }, dialect?: AcpDialect): AcpConnection => {
    const reader = dialect?.reader() ?? plainReader();
    const routing: SessionRouting = {
        turns: new Map(),
        abandoned: new Set(),
        models: new Map(),
        thoughts: new Map(),
        modes: new Map(),
        usage: usageLedger(),
        ...opt("dialect", dialect === undefined ? undefined : { speaks: dialect, reader }),
    };
    const { turns, abandoned } = routing;
    let dead = false;
    let terminals = 0;
    const conn = routeSessions(client({ name: "fake-client" }), routing)
        // terminal/create as the production connection admits it, minus tmux: the rulebook's word, then an id.
        .onRequest(methods.client.terminal.create, async ({ params }) => {
            const context = turns.get(params.sessionId)?.terminal;
            if (context === undefined) {
                throw new Error("no terminal is available for this session");
            }
            await context.admit(params);
            context.onCreate();
            return { terminalId: `term-${(terminals += 1)}` };
        })
        .connect(app);
    // The agent answers nothing else before this; what a test sends next is read after it.
    void conn.agent.request(methods.agent.initialize, { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { session: { tokenUsage: {} } } });
    const connection: AcpConnection = {
        agent: conn.agent,
        capabilities,
        alive: () => !dead,
        stderrTail: () => "",
        endedBy: async () => undefined,
        sessions: new Set<string>(),
        models: routing.models,
        thoughts: routing.thoughts,
        modes: routing.modes,
        usage: routing.usage,
        terminalExit: () => undefined,
        bindTurn: (sessionId, hooks) => {
            abandoned.delete(sessionId);
            turns.set(sessionId, hooks);
            return () => {
                if (turns.get(sessionId) === hooks) {
                    turns.delete(sessionId);
                }
            };
        },
        abandon: (sessionId) => {
            abandoned.add(sessionId);
            if (turns.size === 0) {
                dead = true;
            }
        },
        release: (sessionId) => void releaseSession(connection, sessionId, () => {}),
        letGo: () => {},
        kill: () => {
            dead = true;
        },
        dialect,
        reader,
        stopChildren: (sessionId) => stopChildren(sessionId),
    };
    const stopChildren = childStopper(connection, () => {});
    return connection;
};
