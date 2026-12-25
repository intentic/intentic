import { WORKSPACE_ROOT } from "@intentic/constants";
import { capabilitiesOf, HARNESSES, PROVIDERS } from "@intentic/sandbox-contract/models/agent-catalog";
import * as onPathOriginal from "../image/on-path.js";
import * as engineResolveOriginal from "../engines/engine-resolve.js";
import * as filesystemOriginal from "node:fs/promises";
import * as cursorSdkOriginal from "./cursor/cursor-sdk.js";
import { unstubbed } from "@intentic/testing";
import type { RuntimeDeps } from "./runtime-table.js";
import { AgentDomainRefusedError } from "../workload/agent-execution.js";
import { rootExecution } from "../workload/agent-execution.testing.js";
import { domainExecution } from "./execution.testing.js";

// Session probes exercise only fake stores/SDK/filesystem seams, never the ambient local session state.
const missing = Object.assign(new Error("missing session"), { code: "ENOENT" });
const piAccess = jest.fn<(path: unknown) => Promise<void>>(async () => {
    throw missing;
});
const cursorList = jest.fn<(input: { runtime: string; cwd: string }) => Promise<{ items: { agentId: string }[] }>>(async () => ({ items: [] }));
const cursorSdk = jest.fn(async () => ({ Agent: { list: cursorList } }));
jest.doMock("node:fs/promises", () => ({ ...filesystemOriginal, access: piAccess }));
jest.doMock("./cursor/cursor-sdk.js", () => ({ ...cursorSdkOriginal, cursorSdk }));
beforeEach(() => {
    jest.clearAllMocks();
    cursorSdk.mockImplementation(async () => ({ Agent: { list: cursorList } }));
});

// opencode's health checks whether the feature pack is installed on the machine running the suite (present locally,
// absent in CI); stubbed present so the tests only cover the credential logic.
jest.doMock("../engines/engine-resolve.js", async () => ({
    ...engineResolveOriginal,
    engineBinary: async () => "/usr/bin/opencode",
    engineReady: async () => true,
}));
jest.doMock("../image/on-path.js", async () => ({
    ...onPathOriginal,
    onPath: async () => true,
}));

const { RUNTIME_ADAPTERS } = await import("./runtime-table.js");
const ADAPTERS = RUNTIME_ADAPTERS.all;
// Runtimes whose own agent process holds the session: a constant yes that asks no daemon store or process.
const HELD_BY_THE_AGENT: ReadonlySet<string> = new Set(["acp", "devin", "kimi-cli", "grok-build", "muse"]);

// Counterpart to agent-catalog.test.ts: that file demands a capability record for every (provider, harness) pair, this
// one demands the runtime it names actually has an adapter. ACP ids are open-ended capability ids, not PROVIDERS.
test("every provider × harness pair, and an installed agent's id, resolves to the one adapter for its declared runtime", () => {
    for (const provider of [...PROVIDERS.map(({ value }) => value), "some-installed-agent"]) {
        for (const harness of HARNESSES) {
            expect(RUNTIME_ADAPTERS.for(provider, harness.value)?.runtime, `${provider}/${harness.value}`).toBe(capabilitiesOf(provider, harness.value).runtime);
        }
    }
    expect(new Set(ADAPTERS.map((adapter) => adapter.runtime)).size).toBe(ADAPTERS.length);
});

// Wrong store or wrong arguments loses a conversation's context without anything failing, so calls are recorded, not
// just counted, under a view of its own rather than the shared workspace. ACP is the exception, with the CLIs that speak
// it (Devin, Kimi, Grok Build) and Muse: they always answer yes, since the agent's own process resolves resume.
test.each([true, false])("each runtime is asked about a resume by its own session store (there: %p)", async (there) => {
    const asked: string[] = [];
    const answer = (question: string): boolean => {
        asked.push(question);
        return there;
    };
    const cwd = `${WORKSPACE_ROOT}/probe-view`;
    const stores = services({
        sessions: { exists: async (at: string, id: string) => answer(`claude:${at}:${id}`) },
        codexThreadExists: async (id: string) => answer(`codex:${id}`),
        openCode: { sessionExists: async (id: string, at: string) => answer(`opencode:${id}:${at}`) },
    });
    cursorList.mockImplementationOnce(async (input) => ({ items: answer(`cursor:${input.runtime}:${input.cwd}`) ? [{ agentId: "s-1" }] : [] }));
    piAccess.mockImplementationOnce(async (path) => {
        if (!answer(`pi:${String(path)}`)) {
            throw missing;
        }
    });
    const execution = rootExecution({ localCwd: cwd });
    try {
        for (const { runtime, holdsSession } of ADAPTERS) {
            const constant = HELD_BY_THE_AGENT.has(runtime);
            expect(await holdsSession(stores, "s-1", execution.context), runtime).toBe(constant || there);
        }
    } finally {
        execution.release();
    }
    // Twice is correct, not a duplicate: Grok and Gemini share one warm `opencode serve` and its session store, though
    // they're split for health and credentials.
    expect(asked.toSorted()).toEqual([`claude:${cwd}:s-1`, "codex:s-1", `cursor:local:${cwd}`, `opencode:s-1:${cwd}`, `opencode:s-1:${cwd}`, "pi:s-1"]);
});

test.each(["forged", "released", "stale"] as const)(
    "every session probe refuses %s authority before any store, SDK or filesystem access",
    async (kind) => {
        const execution = rootExecution({ localCwd: WORKSPACE_ROOT });
        const domain = kind === "stale" ? await domainExecution(64301) : undefined;
        if (kind === "released") {
            execution.release();
        }
        domain?.retire();
        const context = kind === "forged" ? { ...execution.context } : (domain?.context ?? execution.context);
        const unavailable = unstubbed<RuntimeDeps>("stores must not be consulted", {});
        try {
            for (const adapter of ADAPTERS) {
                const failed = adapter.holdsSession(unavailable, "s-1", context);
                await expect(failed).rejects.toBeInstanceOf(AgentDomainRefusedError);
                await expect(failed).rejects.toMatchObject({ code: "agent-domain-refused" });
            }
            expect(cursorSdk).not.toHaveBeenCalled();
            expect(cursorList).not.toHaveBeenCalled();
            expect(piAccess).not.toHaveBeenCalled();
        } finally {
            execution.release();
            domain?.release();
        }
    },
);

test("unplaced session stores and process-capable probes stay closed to issued unprivileged contexts", async () => {
    const execution = await domainExecution(64302);
    const unavailable = unstubbed<RuntimeDeps>("unplaced stores must not be consulted", {});
    // Claude Code's store is placed: the domain's HOME links the shared store the daemon reads (workload/domain/agent-home.ts).
    const exists = jest.fn(async () => true);
    const shared = unstubbed<RuntimeDeps>("services", { sessions: unstubbed<RuntimeDeps["sessions"]>("sessions", { exists }) });
    try {
        for (const adapter of ADAPTERS) {
            if (HELD_BY_THE_AGENT.has(adapter.runtime)) {
                // Its later loop still owns resume placement.
                await expect(adapter.holdsSession(unavailable, "s-1", execution.context)).resolves.toBe(true);
            } else if (adapter.runtime === "claude-code") {
                await expect(adapter.holdsSession(shared, "s-1", execution.context)).resolves.toBe(true);
                expect(exists).toHaveBeenCalledWith(execution.context.cwd, "s-1");
            } else {
                const failed = adapter.holdsSession(unavailable, "s-1", execution.context);
                await expect(failed).rejects.toBeInstanceOf(AgentDomainRefusedError);
                await expect(failed).rejects.toMatchObject({ code: "agent-domain-refused" });
                await expect(failed).rejects.toThrow("does not support unprivileged agent execution yet.");
            }
        }
        expect(cursorSdk).not.toHaveBeenCalled();
        expect(cursorList).not.toHaveBeenCalled();
        expect(piAccess).not.toHaveBeenCalled();
    } finally {
        execution.release();
    }
});

test("Cursor rechecks the execution lease after SDK resolution and before local session listing", async () => {
    const execution = rootExecution({ localCwd: `${WORKSPACE_ROOT}/probe-view` });
    cursorSdk.mockImplementationOnce(async () => {
        execution.release();
        return { Agent: { list: cursorList } };
    });
    try {
        await expect(
            RUNTIME_ADAPTERS.for("cursor", "native").holdsSession(unstubbed<RuntimeDeps>("services", {}), "s-1", execution.context),
        ).rejects.toMatchObject({ code: "agent-domain-refused" });
        expect(cursorList).not.toHaveBeenCalled();
    } finally {
        execution.release();
    }
});

// Health is a fact about configuration, stubbed here. The three-state distinction matters: a failed probe must answer
// "unknown", never "unavailable" (which greys a provider out on a blip).
const services = (overrides: Record<string, unknown>) =>
    ({
        config: { translator: { url: "", token: "" }, openaiApiKey: "", anthropicApiKey: "" },
        cliProxy: { accounts: async () => ({ codex: [] }) },
        claudeStore: { list: async () => [] },
        openCode: { connected: async () => false },
        capabilities: { list: async () => [] },
        workspace: { root: WORKSPACE_ROOT },
        probePiAgent: async () => ({ state: "active", detail: "Pi RPC · 1 model" }),
        ...overrides,
    }) as any;

const healthOf = async (runtime: string, overrides: Record<string, unknown> = {}) =>
    ADAPTERS.find((entry) => entry.runtime === runtime)!.health(services(overrides));

const boom = () => {
    throw new Error("network");
};
const keys = (config: Record<string, unknown>) => ({ translator: { url: "" }, anthropicApiKey: "", openaiApiKey: "", ...config });
const installed = (id: string) => ({ capabilities: { list: async () => [{ kind: "agent", id, config: { command: id } }] } });

test.each([
    ["claude-code", { config: keys({ anthropicApiKey: "sk-x" }) }, { claudeStore: { list: boom }, config: keys({}) }],
    ["codex", { config: keys({ openaiApiKey: "sk-x" }) }, { cliProxy: { accounts: boom }, config: keys({ translator: { url: "http://t" } }) }],
    ["opencode", { openCode: { connected: async () => true } }, { openCode: { connected: boom } }],
    ["acp", installed("a"), { capabilities: { list: boom } }],
    ["pi", installed("pi"), { capabilities: { list: boom } }],
])("%s is unavailable unconfigured, ready with its credential, and unknown when the probe cannot run", async (runtime, configured, broken) => {
    expect(await healthOf(runtime)).toMatchObject({ state: "unavailable", detail: expect.stringMatching(/\S/) });
    expect((await healthOf(runtime, configured)).state).toBe("ready");
    expect((await healthOf(runtime, broken)).state).toBe("unknown");
});

test("Pi's health is its own card's RPC model probe, so an unrelated agent, a rebuild or a sign-in cannot appear ready", async () => {
    expect((await healthOf("pi", installed("a"))).state).toBe("unavailable");
    const pending = { state: "pending", detail: "Sign in to Pi" };
    expect(await healthOf("pi", { ...installed("pi"), probePiAgent: async () => pending })).toMatchObject({ state: "unavailable", detail: pending.detail });
    expect((await healthOf("pi", { ...installed("pi"), probePiAgent: boom })).state).toBe("unknown");
});
