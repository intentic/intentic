import { experimentArm } from "@intentic/agent-context/experiments";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import type { RoutedAgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../../composition.js";
import { conversationAfter } from "../../../../conversations/registry/agents-store.testing.js";
import { opt } from "../../../../opt.js";
import { harnessGuidance, promptInputOf, type PromptRequest, terminalMounted } from "../../../prompt/system-prompt.js";
import type { TurnContext } from "../../../providers/adapter.js";
import * as harnessCredentialsOriginal from "../../../providers/harness-credentials.js";
import { EXPERIMENTS } from "../../decide/experiments.js";
import { planTurn, type TurnPlan } from "../turn-plan.js";
import { context, harnessServices, turn } from "../turn-plan.testing.js";

/* THE LEAN GUIDANCE, PLANNED END TO END: the arm drawn in planning reaches the block the Claude Code loop composes, and
   the block's size is stamped on both arms once the arm has composed it (turn-plan.ts). A turn a person reads along, or
   one on a model below the frontier, is out of the experiment and composes the block it always did. */

const credentials = jest.fn<(...args: unknown[]) => Promise<Record<string, unknown>>>();
jest.mock("../../../providers/harness-credentials.js", async () => ({
    ...harnessCredentialsOriginal,
    resolveHarnessCredentials: (...args: unknown[]) => credentials(...args),
}));
const browserServers = jest.fn();
jest.mock("../../../../browser/tools/browser-tools.js", () => ({
    ROUTED_BROWSER_SERVER: "browser",
    ANONYMOUS_BROWSER_SERVER: "web",
    browserServersOf: (...args: unknown[]) => browserServers(...args),
    prepareBrowserOwner: jest.fn(),
}));

beforeEach(() => {
    credentials.mockReset();
    credentials.mockResolvedValue({ ok: true, credentials: { oauthToken: "***", account: "acc-1" } });
    browserServers.mockReset();
    browserServers.mockResolvedValue({ servers: [], accounts: {}, ports: {}, passkeys: {} });
});

const SETTINGS = SandboxSettingsSchema.parse({ guidanceLean: true, guidanceLeanHoldout: 0.5 });
const OPUS = "claude-opus-5-5";

// A tree whose root draws each arm, so a fixture names its arm rather than a lucky id.
const rootIn = (arm: boolean): string =>
    Array.from({ length: 64 }, (_, index) => `lead-${index}`).find((id) => experimentArm(EXPERIMENTS.guidanceLean.salt, id, 0.5) === arm) ??
    "no lead draws that arm";
const LEAN_ROOT = rootIn(true);
// A child's id names the root that spawned it.
const KID_OF = "kid-of-";
const FULL_ROOT = rootIn(false);

const services = (): Services =>
    harnessServices({
        agents: unstubbed<Services["agents"]>("agents", {
            entry: (id) =>
                id.startsWith("lead-")
                    ? conversationAfter(4, { id, identity: { startedBy: "ada@example.com" } })
                    : conversationAfter(0, { id, identity: { startedBy: `agent:${id.slice(KID_OF.length)}` } }),
        }),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => SETTINGS }),
    });

const turnContext = (conversationId: string, spawnDepth?: number): TurnContext => ({
    ...context,
    base: { ...context.base, spec: { ...context.base.spec, conversationId, ...opt("spawnDepth", spawnDepth) } },
});

const planned = async (input: RoutedAgentTurn, at: TurnContext): Promise<Extract<TurnPlan, { readonly ok: true }>> => {
    const plan = await planTurn(services(), input, at);
    if (!plan.ok) {
        throw new Error(`the turn was refused: ${plan.code}`);
    }
    return plan;
};

// A child of `root`, spawned once, on `model`.
const child = (root: string, model: string): Promise<Extract<TurnPlan, { readonly ok: true }>> =>
    planned(turn({ conversationId: `${KID_OF}${root}`, unattended: true, model }), turnContext(`${KID_OF}${root}`, 1));

const blockOf = (request: PromptRequest): string => harnessGuidance(promptInputOf(request, terminalMounted(true))).join("\n\n");

test("a child on a frontier model draws its tree's arm, and the treated tree composes the lean block", async () => {
    const [lean, full] = await Promise.all([child(LEAN_ROOT, OPUS), child(FULL_ROOT, OPUS)]);

    expect(lean.request.spec.guidanceLean).toBe(true);
    expect(full.request.spec.guidanceLean).toBe(false);
    expect(blockOf(lean.request)).not.toContain("ONE response");
    expect(blockOf(lean.request)).not.toContain("TaskCreate");
    expect(blockOf(full.request)).toContain("ONE response");

    // Both arms stamp the block they composed, so the saving is read off what each sent.
    expect([lean.experiments.guidanceLeanArm, full.experiments.guidanceLeanArm]).toEqual([true, false]);
    const [leanChars = 0, fullChars = 0] = [lean.experiments.guidanceChars, full.experiments.guidanceChars];
    expect(leanChars).toBeGreaterThan(0);
    expect(leanChars).toBeLessThan(fullChars);
});

test("a turn a person reads along, and a child below the frontier, are out of the experiment with the full block", async () => {
    const person = await planned(turn({ conversationId: LEAN_ROOT, model: OPUS }), turnContext(LEAN_ROOT));
    const sonnet = await child(LEAN_ROOT, "claude-sonnet-5-5");

    for (const plan of [person, sonnet]) {
        expect(plan.request.spec.guidanceLean).toBeUndefined();
        expect(Object.keys(plan.experiments)).not.toContain("guidanceLeanArm");
        expect(Object.keys(plan.experiments)).not.toContain("guidanceChars");
        expect(blockOf(plan.request)).toContain("ONE response");
    }
});
