import type { AgentDomainPolicy } from "@intentic/sandbox-contract/schemas/settings";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { unstubbed } from "@intentic/testing";
import type { IsolationPlan } from "../../conversations/worktrees/isolation.js";
import {
    AgentDomainRefusedError, assertAgentExecution, assertAgentExecutionContext, createAgentExecutionService,
    type AgentExecutionContext,
} from "../../workload/agent-execution.js";
import { forgetNamespaceEntry, registerMountEntry, type NamespaceEntryReference } from "../../workload/namespace-entry.js";
import type { HarnessRequest } from "../../agent/run/harness/claude-code-runner.js";
import { claudeKeepable, type ClaudeWarmDeps } from "./claude-warm.js";
import { tokenDigest } from "../../privacy/gateway/current-credential.js";

// Pure refresh ownership. Anchors are issued registry references with fake PIDs; no namespace/process/file API runs.
const VIEW = "/pure-cache-view";
// The gateway a stored account's refresh goes through with the shield off, for its current token to stand in.
const RELAY = "http://127.0.0.1:8787/privacy/gateway/relay-session.sig";
const references: NamespaceEntryReference[] = [];
afterEach(() => { for (const reference of references.splice(0)) { forgetNamespaceEntry(reference); } });
const fixture = async (options: {
    readonly cwd?: string;
    readonly runtime?: ClaudeWarmDeps["agent"];
    readonly staleAnchor?: boolean;
    readonly credential?: HarnessRequest["credential"];
    readonly shield?: ClaudeWarmDeps["privacyShield"]["baseUrlFor"];
    readonly parent?: ClaudeWarmDeps["runnerParent"]["current"];
} = {}) => {
    let policy: AgentDomainPolicy = { agentDomain: "root" };
    const service = createAgentExecutionService(async () => policy);
    const admission = await service.admit();
    const oldNamespace = registerMountEntry(62820);
    references.push(oldNamespace);
    const plan: IsolationPlan = { root: VIEW, worktree: "/pure-cache-local", mirrors: [], overlays: "/pure-cache-overlays", fence: undefined };
    const oldDispose = jest.fn(() => forgetNamespaceEntry(oldNamespace));
    const oldAnchor = { pid: oldNamespace.pid, namespace: oldNamespace, cwd: VIEW, plan, dispose: oldDispose };
    const oldLease = service.acquire(admission, { localCwd: plan.worktree, isolation: { plan, anchor: oldAnchor } });
    const request: HarnessRequest = {
        execution: oldLease.context,
        spec: { cwd: options.cwd ?? VIEW, prompt: "old words", model: "unchanged-model", conversationId: "synthetic-conversation", isolation: { plan, anchor: oldAnchor } },
        policy: {}, tools: {}, hooks: { cards: unstubbed("cards", {}) },
        credential: options.credential ?? { kind: "claude-oauth", token: "synthetic-old-token" }, signal: new AbortController().signal,
    };
    const contexts: AgentExecutionContext[] = [];
    const finalized: AgentExecutionContext[] = [];
    const read = jest.fn(async () => ({ id: "synthetic-account", label: "synthetic account", connectedAt: 0, accessToken: "synthetic-fresh-token" }));
    const agent: ClaudeWarmDeps["agent"] = options.runtime ?? (async function* (refresh) {
        contexts.push(refresh.execution);
        assertAgentExecution(refresh.execution, refresh.spec);
        try {
            yield { kind: "delta", text: "ok" };
            yield { kind: "done" };
        } finally {
            assertAgentExecution(refresh.execution, refresh.spec);
            finalized.push(refresh.execution);
        }
    });
    const deps = unstubbed<ClaudeWarmDeps>("warm", {
        agentExecution: service, agent,
        // The shield off unless a test says otherwise: the refresh goes to the provider as it is.
        privacyShield: unstubbed<ClaudeWarmDeps["privacyShield"]>("privacyShield", { baseUrlFor: options.shield ?? (async () => undefined), gatewayUrl: async () => RELAY }),
        claudeStore: unstubbed<ClaudeWarmDeps["claudeStore"]>("claudeStore", { read }),
        runnerParent: (options.parent === undefined ? {} : { current: options.parent }),
    });
    const dispose = jest.fn();
    const anchor = jest.fn(async () => {
        const namespace = registerMountEntry(62821);
        references.push(namespace);
        dispose.mockImplementation(() => forgetNamespaceEntry(namespace));
        if (options.staleAnchor) { forgetNamespaceEntry(namespace); }
        return { pid: namespace.pid, namespace, cwd: VIEW, plan, dispose };
    });
    const replay = claudeKeepable(deps, { request, account: "synthetic-account", sessionId: "synthetic-session", anchor });
    if (replay === undefined) { throw new Error("the synthetic subscription request must be keepable"); }
    oldLease.release();
    service.close(admission);
    return { deps, service, request, replay, oldDispose, dispose, contexts, finalized, read, anchor, setPolicy: (next: AgentDomainPolicy) => { policy = next; } };
};

const collect = async (frames: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> => {
    const result: AgentEvent[] = [];
    for await (const event of frames) { result.push(event); }
    return result;
};

test.each(["complete", "return"] as const)("a cache refresh owns fresh authority through runtime finalization on %s", async (ending) => {
    const turn = await fixture();
    expect(() => assertAgentExecutionContext(turn.request.execution)).toThrow("Agent execution context is not registered or has been released.");
    expect(turn.oldDispose).toHaveBeenCalledTimes(1);
    const frames = turn.replay.send(new AbortController().signal)[Symbol.asyncIterator]();
    try {
        expect(await frames.next()).toEqual({ done: false, value: { kind: "delta", text: "ok" } });
        const context = turn.contexts[0]!;
        expect(context).not.toBe(turn.request.execution);
        expect(() => assertAgentExecutionContext(context)).not.toThrow();
        expect(turn.dispose).not.toHaveBeenCalled();
        if (ending === "return") { await frames.return?.(); }
        else {
            expect(await frames.next()).toEqual({ done: false, value: { kind: "done" } });
            expect(() => assertAgentExecutionContext(context)).not.toThrow();
            expect(await frames.next()).toEqual({ done: true, value: undefined });
        }
        expect(turn.finalized).toEqual([context]);
        expect(turn.dispose).toHaveBeenCalledTimes(1);
        expect(() => assertAgentExecutionContext(context)).toThrow("Agent execution context is not registered or has been released.");
        expect(turn.anchor).toHaveBeenCalledTimes(1);
    } finally { await frames.return?.(); }
});

test("a synchronous refresh runtime factory failure still releases its new placement", async () => {
    const failure = new Error("synthetic refresh runtime construction failure");
    const contexts: AgentExecutionContext[] = [];
    const turn = await fixture({ runtime: (request) => { assertAgentExecution(request.execution, request.spec); contexts.push(request.execution); throw failure; } });
    await expect(collect(turn.replay.send(new AbortController().signal))).rejects.toBe(failure);
    expect(turn.dispose).toHaveBeenCalledTimes(1);
    expect(contexts).toHaveLength(1);
    expect(() => assertAgentExecutionContext(contexts[0]!)).toThrow("Agent execution context is not registered or has been released.");
});

test("a refresh acquisition refusal cleans its own anchor and never dispatches the runtime", async () => {
    const turn = await fixture({ staleAnchor: true });
    await expect(collect(turn.replay.send(new AbortController().signal))).rejects.toMatchObject({ code: "agent-domain-refused" });
    expect(turn.dispose).toHaveBeenCalledTimes(1);
    expect(turn.contexts).toEqual([]);
    expect(turn.anchor).toHaveBeenCalledTimes(1);
});

test("a changed protected policy refuses refresh before credential reads, root anchor creation or runtime", async () => {
    const turn = await fixture();
    turn.setPolicy({ agentDomain: "unprivileged" });
    await expect(collect(turn.replay.send(new AbortController().signal))).rejects.toBeInstanceOf(AgentDomainRefusedError);
    expect(turn.read).not.toHaveBeenCalled();
    expect(turn.anchor).not.toHaveBeenCalled();
    expect(turn.contexts).toEqual([]);
    expect(turn.dispose).not.toHaveBeenCalled();
});

test("a captured replay never makes its released original request a new authority", async () => {
    const turn = await fixture();
    expect(() => claudeKeepable(turn.deps, { request: turn.request, account: "synthetic-account", sessionId: "synthetic-session", anchor: turn.anchor }))
        .toThrow("Agent execution context is not registered or has been released.");
    expect(turn.anchor).not.toHaveBeenCalled();
    expect(turn.read).not.toHaveBeenCalled();
});

test("a refresh retains a role's subfolder inside its admitted view", async () => {
    const sent: HarnessRequest[] = [];
    const turn = await fixture({
        cwd: `${VIEW}/child`,
        async *runtime(refresh) {
            assertAgentExecution(refresh.execution, refresh.spec);
            sent.push(refresh);
            yield { kind: "done" };
        },
    });
    expect(await collect(turn.replay.send(new AbortController().signal))).toEqual([{ kind: "done" }]);
    expect(sent.map((request) => [request.execution.cwd, request.spec.cwd])).toEqual([[VIEW, `${VIEW}/child`]]);
    expect(turn.dispose).toHaveBeenCalledTimes(1);
});

test("a runner's refresh resolves its Claude credential at the parent, not its empty local store", async () => {
    const turn = await fixture({
        parent: {
            resolve: async () => ({ ok: true, credentials: { oauthToken: "lent-token", account: "synthetic-account" } }),
        },
    });
    expect(await collect(turn.replay.send(new AbortController().signal))).toEqual([{ kind: "delta", text: "ok" }, { kind: "done" }]);
    expect(turn.read).not.toHaveBeenCalled();
});

test.each(["forged", "escaped cwd"] as const)("replay capture refuses %s authority before storing a recipe", async (kind) => {
    const service = createAgentExecutionService(async () => ({ agentDomain: "root" }));
    const admission = await service.admit();
    const lease = service.acquire(admission, { localCwd: VIEW });
    const request: HarnessRequest = {
        execution: kind === "forged" ? { mode: "root", cwd: VIEW } : lease.context,
        spec: { cwd: kind === "escaped cwd" ? `${VIEW}-other` : VIEW, prompt: "old words" },
        policy: {}, tools: {}, hooks: { cards: unstubbed("cards", {}) },
        credential: { kind: "claude-oauth", token: "synthetic-token" }, signal: new AbortController().signal,
    };
    const deps = unstubbed<ClaudeWarmDeps>("warm", {});
    const anchor = jest.fn<Parameters<typeof claudeKeepable>[1]["anchor"]>();
    try {
        expect(() => claudeKeepable(deps, { request, account: "synthetic-account", sessionId: "synthetic-session", anchor }))
            .toThrow(kind === "forged" ? "Agent execution context is not registered or has been released." : "Agent request placement does not match its admitted execution context.");
        expect(anchor).not.toHaveBeenCalled();
    } finally { lease.release(); service.close(admission); }
});


// A refresh resends the session the CLI keeps on disk, every value in it as it really is, so it goes where a turn would:
// through the shield's gateway while the shield says so, decided when the refresh goes, not when the turn ran.
describe("a refresh and the privacy shield", () => {
    const GATEWAY = "http://127.0.0.1:8787/privacy/gateway/refresh-session.sig";
    const sentWith = async (options: Parameters<typeof fixture>[0]) => {
        const seen: HarnessRequest[] = [];
        const turn = await fixture({ ...options, async *runtime (refresh) { seen.push(refresh); yield { kind: "done" }; } });
        const events = await collect(turn.replay.send(new AbortController().signal));
        return { events, seen, turn };
    };

    test("with the shield on, the refresh goes through its gateway, named for the turn's conversation", async () => {
        const asked: unknown[] = [];
        const { seen } = await sentWith({ shield: async (session) => { asked.push(session); return GATEWAY; } });
        expect(seen.map((refresh) => refresh.credential)).toEqual([{ kind: "claude-oauth", token: "synthetic-fresh-token", gateway: GATEWAY }]);
        expect(asked).toEqual([
            {
                provider: "claude",
                upstream: "https://api.anthropic.com",
                conversationId: "synthetic-conversation",
                relay: { account: "synthetic-account", held: tokenDigest("synthetic-fresh-token") },
            },
        ]);
        // Attached to no conversation all the same: only the shield is told whose session it is.
        expect(seen[0]?.spec.conversationId).toBeUndefined();
    });

    test("the shield turned off since the turn sends the refresh past it, on the gateway that keeps its token current", async () => {
        const { seen } = await sentWith({ credential: { kind: "claude-oauth", token: "synthetic-old-token", gateway: "http://127.0.0.1:8787/privacy/gateway/turn-session.sig" } });
        expect(seen.map((refresh) => refresh.credential)).toEqual([{ kind: "claude-oauth", token: "synthetic-fresh-token", relay: RELAY }]);
    });

    test("a policy that cannot be read refuses the refresh rather than sending it unshielded", async () => {
        const { events, seen, turn } = await sentWith({ shield: async () => { throw new Error("synthetic unreadable policy"); } });
        expect(seen).toEqual([]);
        expect(events).toEqual([{ kind: "error", message: "The privacy shield's policy could not be read, so the cache was not refreshed. synthetic unreadable policy" }]);
        expect(turn.anchor).not.toHaveBeenCalled();
    });
});
