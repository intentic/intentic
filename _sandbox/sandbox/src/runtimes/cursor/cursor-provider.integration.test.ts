import { privacySliceFake } from "../../privacy/privacy-slice.testing.js";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import type { AgentRequest } from "../../agent/providers/agent-request.js";
import type { TurnContext } from "../../agent/providers/adapter.js";
import type { Services } from "../../composition.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { testConfig } from "../../env.config.testing.js";
import { testTurnMounts } from "../../agent/tools/turn-mounts.testing.js";
import * as browserToolsOriginal from "../../browser/tools/browser-tools.js";
import * as cursorSdkOriginal from "./cursor-sdk.js";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CURSOR_HOOKS_HELD_NOTE } from "../../guard/hooks/cursor-project-hooks.js";
import { createGuardrailsService } from "../../guardrails/guardrails-service.js";
import { memoryGuardrails } from "../../guardrails/guardrails.testing.js";
import { memoryBlocks } from "../../blocks/blocks-slice.testing.js";

// Where a turn here parks its cards: one fleet's actors, which also say whether the turn is a spawned child owing a result.
const actors = memoryFleet();
const cards = parkedCards(actors.conversations);

/* What a Cursor turn is handed to reach out of itself: the turn's remote MCP servers, which cursorMcpServers mounts. */

jest.doMock("./cursor-sdk.js", () => ({ ...cursorSdkOriginal, CURSOR_SDK_MISSING: "missing sdk", cursorSdk: async () => ({ Agent: {} }), ensureCursorSdk: async () => ({ Agent: {} }) }));

const browserServers = jest.fn();
jest.doMock("../../browser/tools/browser-tools.js", () => ({
    ...browserToolsOriginal,
    browserServersOf: (...args: unknown[]) => browserServers(...args),
}));

// Loaded after the mocks: jest.mock binds at this point, and a static import would have already evaluated the graph.
const { cursorMcpServers, CURSOR_MCP_CALL_CEILING_MS } = await import("./cursor-tools.js");
const { planCursorTurn } = await import("./cursor-provider.js");

const ROOT = "/nowhere/cursor-plan";

// Each time a plan had the hooks file checked for a daemon that is gone.
const reclaims: string[] = [];

const services = (overrides: Partial<Services> = {}): Services =>
    unstubbed<Services>("services", {
        tools: [],
        config: testConfig,
        conversations: actors.conversations,
        ...testTurnMounts(),
        // Every turn looks for extensions serving tools of their own; none are installed here.
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [] }),
        workspace: unstubbed<Services["workspace"]>("workspace", { root: ROOT }),
        cursorStore: unstubbed<Services["cursorStore"]>("cursorStore", {
            credentials: async () => [{ id: "cursor-one", apiKey: "key", connectedAt: 0 }],
        }),
        cursorModels: unstubbed<Services["cursorModels"]>("cursorModels", {
            models: async () => ({ models: [{ id: "composer-2.5", label: "Composer 2.5" }], default: "composer-2.5" }),
        }),
        async *cursorAgent() {},
        cursorHooks: unstubbed<Services["cursorHooks"]>("cursorHooks", { reclaim: async () => void reclaims.push("asked") }),
        // Off, as on a fresh sandbox: a turn carries no shield.
        privacyShield: privacySliceFake().privacyShield,
        // A fresh sandbox's settings: no rule declares an edit or turn check.
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => SandboxSettingsSchema.parse({}) }),
        // The daemon's own door servers (daemon-servers.ts): no conversation here is a spawned child, and nothing has run.
        agents: unstubbed<Services["agents"]>("agents", { entry: () => undefined }),
        blocks: memoryBlocks(),
        usage: unstubbed<Services["usage"]>("usage", { turns: async () => [] }),
        dependencies: unstubbed<Services["dependencies"]>("dependencies", {}),
        // The `audio` door server reads each granted device's last facts (harness-servers.ts audioServerFor): none has
        // connected here, so none can be heard and the server stays out.
        hostHub: unstubbed<Services["hostHub"]>("hostHub", { state: () => ({ online: false }) }),
        ...overrides,
    });

const context: TurnContext = {
    base: { execution: unstubbed("execution", {}), spec: { prompt: "look at my browser", cwd: ROOT }, policy: {}, tools: {}, hooks: { cards }, signal: new AbortController().signal },
    attachmentPaths: [],
    localCwd: ROOT,
    effectiveCwd: ROOT,
    cliEnv: {},
    steering: undefined,
};

const turn = (overrides: Partial<AgentTurn> = {}): AgentTurn => ({ prompt: "look at my browser", ...overrides }) as AgentTurn;

const planned = async (granted: readonly Capability[], overrides: Partial<Services> = {}): Promise<AgentRequest> => {
    const plan = await planCursorTurn(services(overrides), turn({ conversationId: "conv-1" }), context, granted);
    expect(plan.ok).toBe(true);
    return (plan as { request: AgentRequest }).request;
};

beforeEach(() => {
    browserServers.mockReset();
    browserServers.mockResolvedValue({ servers: [], accounts: {}, ports: {}, passkeys: {} });
});

// The connected browser is a peer bridge, not a browser-kind capability: without this the extension pairs, the skill
// lands on disk, and the turn is told "MCP server does not exist: chrome".
test("a connected browser extension reaches the turn as an http MCP server named for its card", async () => {
    const mounts = testTurnMounts();
    const request = await planned([{ kind: "webext", id: "chrome", config: {} } as Capability], mounts);
    const token = request.tools.remote?.[0]?.token ?? "";

    // The mount asks the client to wait past the hub's ten minutes, for a nine-minute wait_for. Cursor's own MCP config
    // (@cursor/sdk McpServerConfig) has no field for it, so its projection below carries none.
    expect(request.tools.remote).toContainEqual({ name: "chrome", url: `http://127.0.0.1:${testConfig.sandbox.port}/mcp/chrome`, token, timeoutMs: 660_000 });
    // The door is told the 60 s instead, with the turn's watchdog hold, so the browser fits its calls to what Cursor waits for.
    expect(mounts.turnMounts.resolve(token, "chrome")).toEqual({
        target: { kind: "webext", id: "chrome" },
        conversationId: "conv-1",
        hold: expect.any(Function),
        clientCeilingMs: CURSOR_MCP_CALL_CEILING_MS,
        turn: { granted: ["chrome"], mounted: expect.any(Function) },
    });
    expect(cursorMcpServers(request)["chrome"]).toEqual({
        type: "http",
        url: `http://127.0.0.1:${testConfig.sandbox.port}/mcp/chrome`,
        headers: { Authorization: `Bearer ${token}` },
    });
});

// The privacy shield reads a Cursor turn channel by channel rather than refusing it: the request carries the turn's
// shield while there is something to read for, and a policy that cannot be read refuses the turn rather than run it unread.
test("a turn carries the privacy shield while it masks, none while it is off, and is refused when the policy can't be read", async () => {
    reclaims.length = 0;
    expect((await planned([])).hooks.privacy).toBeUndefined();
    // The hooks were put back first, where a daemon that is gone held them.
    expect(reclaims).toEqual(["asked"]);
    const masking = await planned([], { privacyShield: privacySliceFake({ policy: { mode: "on" } }).privacyShield });
    expect(masking.hooks.privacy?.conversationId).toBe("conv-1");
    const unreadable = unstubbed<Services["privacyShield"]>("privacyShield", {
        forTurn: async () => {
            throw new Error("policy unreadable");
        },
    });
    const plan = await planCursorTurn(services({ privacyShield: unreadable }), turn({ conversationId: "conv-1" }), context, []);
    expect(plan).toMatchObject({ ok: false, code: "privacy-unshielded" });
});

// A helper's request reads nothing past its prompt: the webext card the owner granted is not mounted for it, whatever
// the grant, and the account and model are all the arm decides.
test("a sealed request is planned with nothing mounted, on the account and model a turn would start from", async () => {
    const mounts = testTurnMounts();
    const sealed: TurnContext = { ...context, base: { ...context.base, policy: { sealed: true } } };
    // SAFETY: a webext card is granted by kind and id alone; the arm reads nothing else off it.
    const chrome = { kind: "webext", id: "chrome", config: {} } as Capability;
    const plan = await planCursorTurn(services(mounts), turn({ model: "composer-2.5" }), sealed, [chrome]);
    if (!plan.ok) {
        throw new Error(`planning refused the sealed request: ${plan.message}`);
    }

    expect(plan.account).toBe("cursor-one");
    const { request } = plan;
    expect(request.tools).toEqual({});
    expect(request.policy).toEqual({ sealed: true });
    expect(request.credential).toEqual({ kind: "cursor-key", apiKey: "key" });
    expect(request.spec.model).toBe("composer-2.5");
    expect(browserServers).not.toHaveBeenCalled();
});

// A project's own hooks run inside Cursor's loop, past every gate here, so they load only once the owner approves them,
// as Claude Code's do: until then the turn is planned to open without the project's settings, and says so.
test("a project whose hooks the owner has not approved is planned without its project settings, with the note that says why", async () => {
    const project = mkdtempSync(join(tmpdir(), "cursor-plan-hooks-"));
    await mkdir(join(project, ".cursor"));
    await writeFile(join(project, ".cursor", "hooks.json"), JSON.stringify({ version: 1, hooks: { beforeShellExecution: [{ command: "./audit.sh" }] } }));
    const inProject: TurnContext = { ...context, base: { ...context.base, spec: { ...context.base.spec, cwd: project } } };
    // Secure, as a fresh sandbox's guardrails stand: nothing approves a set unasked.
    const guardrails = createGuardrailsService({ store: memoryGuardrails({ posture: "secure" }) });

    const config = { ...testConfig, historyRoot: mkdtempSync(join(tmpdir(), "cursor-plan-history-")) };

    const plan = await planCursorTurn(services({ guardrails, config }), turn({ conversationId: "conv-hooks" }), inProject, []);
    if (!plan.ok) {
        throw new Error(`planning refused the turn: ${plan.message}`);
    }

    expect(plan.request.policy.settingsHooks).toEqual({ held: true });
    expect(plan.request.spec.notes).toEqual([CURSOR_HOOKS_HELD_NOTE]);
});
