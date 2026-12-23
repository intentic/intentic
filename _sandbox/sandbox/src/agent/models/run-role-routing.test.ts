import { unstubbed } from "@intentic/testing";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import type { ProviderRefusal } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { homeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { NATIVE_PROVIDERS } from "@intentic/sandbox-contract/models/provider-specs";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { pino } from "pino";
import type { Services } from "../../composition.js";
import { claudeLimitRefusal } from "../providers/claude/claude-usage.testing.js";
import { routeTurn } from "../run/turn/turn-routing.js";
import { roleRunModel } from "./run-role-model.js";

// A job's turn names no model: its setup does, and where an entry names the account that pays (ModelPinSchema
// `account`), the turn carries that account. An entry whose account is spent or gone is stepped over to the next.

const JOB = `pipeline-fix`;
const WORK: ModelPin = { provider: `claude`, model: `claude-opus-5-5`, effort: `high`, account: `work` };
const ANY_SONNET: ModelPin = { provider: `claude`, model: `claude-sonnet-5` };

// Claude connected with the accounts given, each refused (spent) where `spent` names it; one setup holding `pins`, the
// job placed on it.
const services = (pins: readonly ModelPin[], accounts: readonly string[], spent: readonly string[] = []): Services => {
    const reopens = Math.floor(Date.now() / 1000) + 3_600;
    const refusals: ProviderRefusal[] = spent.map((account) => claudeLimitRefusal({ account, resetsAt: reopens, at: Date.now() - 60_000 }));
    return unstubbed<Services>(`services`, {
        logger: pino({ level: `silent` }),
        sandboxSettings: unstubbed<Services[`sandboxSettings`]>(`sandboxSettings`, {
            get: async () => SandboxSettingsSchema.parse({ modelSetups: [{ id: `setup-1`, name: `Fixes`, pins }], roleSetups: { [JOB]: `setup-1` } }),
        }),
        // SAFETY: every native provider is named, and the readiness record holds exactly those keys.
        providerReadiness: async () =>
            Object.fromEntries(NATIVE_PROVIDERS.map((provider) => [provider, provider === `claude`])) as Awaited<ReturnType<Services[`providerReadiness`]>>,
        capabilities: unstubbed<Services[`capabilities`]>(`capabilities`, { list: async () => [] }),
        // Claude's list alone: reading any other provider's is a read this turn never needed, and throws.
        providerCatalogs: unstubbed<Services[`providerCatalogs`]>(`providerCatalogs`, {
            claude: unstubbed<Services[`providerCatalogs`][`claude`]>(`providerCatalogs.claude`, {
                models: async () => ({
                    models: [
                        { id: `claude-opus-5-6`, label: `Claude Opus 5.6`, efforts: [`low`, `medium`, `high`] },
                        { id: `claude-opus-5-5`, label: `Claude Opus 5.5` },
                        { id: `claude-sonnet-5`, label: `Claude Sonnet 5` },
                    ],
                    default: `claude-opus-5-6`,
                }),
            }),
        }),
        roles: unstubbed<Services[`roles`]>(`roles`, { get: async () => undefined }),
        usage: unstubbed<Services[`usage`]>(`usage`, { turns: async () => [] }),
        claudeStore: unstubbed<Services[`claudeStore`]>(`claudeStore`, {
            // SAFETY: the routing reads an account's id and label alone (serviceability.ts nativeFacts); the rest is absent.
            list: async () => accounts.map((id) => ({ id, label: `${id}@acme.dev` })) as Awaited<ReturnType<Services[`claudeStore`][`list`]>>,
        }),
        claudeSeats: unstubbed<Services[`claudeSeats`]>(`claudeSeats`, { read: async () => ({}) }),
        accountUsage: unstubbed<Services[`accountUsage`]>(`accountUsage`, { read: async () => ({}) }),
        providerRefusals: unstubbed<Services[`providerRefusals`]>(`providerRefusals`, { onFile: async () => ({ claude: refusals }) }),
    });
};

const routed = (deps: Services) => routeTurn(deps, { prompt: `fix the pipeline`, job: JOB });

test("a job on an entry naming its account runs on that account, with the entry's model and knobs", async () => {
    const turn = await routed(services([WORK, ANY_SONNET], [`work`, `home`]));

    expect(turn).toMatchObject({ agent: `claude`, model: `claude-opus-5-5`, effort: `high`, account: `work` });
});

test("an entry naming no account leaves the account to the sandbox, as before", async () => {
    const turn = await routed(services([ANY_SONNET], [`work`, `home`]));

    expect(turn).toMatchObject({ agent: `claude`, model: `claude-sonnet-5` });
    expect(Object.hasOwn(turn, `account`)).toBe(false);
});

test("an entry whose account is spent is stepped over, though its siblings have room", async () => {
    const turn = await routed(services([WORK, ANY_SONNET], [`work`, `home`], [`work`]));

    expect(turn).toMatchObject({ agent: `claude`, model: `claude-sonnet-5` });
    expect(Object.hasOwn(turn, `account`)).toBe(false);
});

test("an entry whose account is no longer connected is stepped over", async () => {
    const turn = await routed(services([WORK, { ...ANY_SONNET, account: `home` }], [`home`]));

    expect(turn).toMatchObject({ agent: `claude`, model: `claude-sonnet-5`, account: `home` });
});

test("a turn that names its own account keeps it", async () => {
    const turn = await routeTurn(services([WORK], [`work`, `home`]), { prompt: `fix the pipeline`, job: JOB, account: `home` });

    expect(turn).toMatchObject({ model: `claude-opus-5-5`, account: `home` });
});

// An entry on the latest of its line (ModelPinSchema `latest`): the setup is not edited when a release lands.
test("an entry on the latest of its line runs the newest version listed, on its own account and an effort that version takes", async () => {
    const turn = await routed(services([{ ...WORK, effort: `xhigh`, latest: true }], [`work`, `home`]));

    expect(turn).toMatchObject({ agent: `claude`, model: `claude-opus-5-6`, effort: `high`, account: `work` });
    expect(Object.hasOwn(turn, `latest`)).toBe(false);
});

test("a role card's own list follows its line too", async () => {
    const deps = unstubbed<Services>(`services`, {
        ...services([ANY_SONNET], [`home`]),
        roles: unstubbed<Services[`roles`]>(`roles`, {
            get: async () => ({ id: `reviewer`, capabilities: [], models: [{ provider: `claude`, model: `claude-opus-5-5`, latest: true }] }),
        }),
    });

    expect(await roleRunModel(deps, `reviewer`)).toEqual({ provider: `claude`, model: `claude-opus-5-6` });
});

// (2026-12-23) A role is a job of its own (schemas/roles.ts roleJob): what its conversations open on is its setup.
describe(`a turn wearing a role`, () => {
    const OPUS: ModelPin = { provider: `claude`, model: `claude-opus-5-5`, effort: `high` };
    const wearing = (roleSetups: Record<string, string>): Services =>
        unstubbed<Services>(`services`, {
            ...services([ANY_SONNET], [`home`]),
            sandboxSettings: unstubbed<Services[`sandboxSettings`]>(`sandboxSettings`, {
                get: async () =>
                    SandboxSettingsSchema.parse({
                        modelSetups: [
                            { id: `setup-1`, name: `Fixes`, pins: [ANY_SONNET] },
                            { id: `setup-2`, name: `Reviews`, pins: [OPUS] },
                        ],
                        roleSetups,
                    }),
            }),
            roles: unstubbed<Services[`roles`]>(`roles`, { get: async (id: string) => (id === `reviewer` ? { id, capabilities: [] } : undefined) }),
        });

    test(`runs on the role's setup, ahead of the job it is for`, async () => {
        const turn = await routeTurn(wearing({ [JOB]: `setup-1`, "role-reviewer": `setup-2` }), { prompt: `review`, job: JOB, actsAs: `reviewer` });
        expect(turn).toMatchObject({ agent: `claude`, model: `claude-opus-5-5`, effort: `high` });
    });

    test(`runs on its job's setup while the role is on none, or gone`, async () => {
        const placed = { [JOB]: `setup-1`, "role-ghost": `setup-2` };
        expect(await routeTurn(wearing(placed), { prompt: `review`, job: JOB, actsAs: `reviewer` })).toMatchObject({ model: `claude-sonnet-5` });
        expect(await routeTurn(wearing(placed), { prompt: `review`, job: JOB, actsAs: `ghost` })).toMatchObject({ model: `claude-sonnet-5` });
    });

    test(`keeps the model it names, whatever setup the role is on`, async () => {
        const turn = await routeTurn(wearing({ "role-reviewer": `setup-2` }), { prompt: `review`, actsAs: `reviewer`, agent: `claude`, model: `claude-sonnet-5` });
        expect(turn).toMatchObject({ agent: `claude`, model: `claude-sonnet-5` });
    });
});

// A home conversation whose person was given a role wears it whatever the turn names (conversations/home/home-role.ts).
test("a turn into a guided assistant wears the role it was given, whatever it asked to wear", async () => {
    const members = unstubbed<Services[`members`]>(`members`, {
        list: async () => [
            { email: `bo@acme.dev`, tier: `guest` as const, agents: `home` as const, assistants: [`guide`] },
            { email: `cy@acme.dev`, tier: `guest` as const, agents: `home` as const },
        ],
    });
    const deps = { ...services([], []), members };
    const into = (email: string) => routeTurn(deps, { prompt: `hi`, conversationId: homeConversationId(email), agent: `claude`, actsAs: `full-access` });

    expect((await into(`bo@acme.dev`)).actsAs).toBe(`guide`);
    expect((await into(`cy@acme.dev`)).actsAs).toBe(`full-access`);
});
