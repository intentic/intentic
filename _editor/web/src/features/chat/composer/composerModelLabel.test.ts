// What the composer's model control says. A chat with nothing that could answer says so and names no vendor nobody chose;
// a model somebody did pick is named, with its lock, so a pick from the list visibly takes.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { computed, ref } from "vue";
import { setDaemonRoutes } from "../../../client/sandbox/useDaemonRoutes";
import { noteHarnessAccountsRead } from "../../../models/providers/computer/computerHarnesses";

// The AI accounts the reader is held to (Access ▸ People); undefined is every one.
const aiKeys = ref<readonly string[] | undefined>(undefined);
const realMembers = { ...(await import("../../../client/sandbox/useMembers")) };
jest.doMock("../../../client/sandbox/useMembers", () => ({ ...realMembers, selfAiAccounts: () => computed(() => aiKeys.value) }));

const { composerModelReading, stillRunningOn } = await import("./composerModelLabel");
const { accountsLoaded, providerAccounts, translatorAccounts } = await import("../../../models/providers/providerAccounts");
const { acpProviders, endpointProviders, endpointsLoaded, nativeReady, perProvider, providerModels } = await import("../../../models/providers/providerCatalog");
const { advertisedLoops } = await import("../../../models/providers/offeredLoops");
const { turnDefaults } = await import("../../../models/conversations/run/turnDefaults");

const CHAT = { provider: `claude`, harness: `native`, model: `claude-opus-5`, auto: false } as const;
const OPUS = { value: `claude-opus-5`, label: `Claude Opus 5` };
const NAMED = { label: `Claude Opus 5`, unset: false };
const LOCKED = { label: `Claude Opus 5`, unset: true, locked: true } as const;
const NO_MODEL = { label: `No model`, unset: true };

const connectClaude = (): void => {
    providerAccounts.value = { ...providerAccounts.value, claude: [{ id: `acc-1`, label: `ada@acme.dev`, connectedAt: 0 }] };
};
const connectCodex = (): void => {
    translatorAccounts.value = { ...translatorAccounts.value, codex: [{ name: `chatgpt-ada`, label: `ada@acme.dev` }] };
};

beforeEach(() => {
    aiKeys.value = undefined;
    providerAccounts.value = perProvider(() => []);
    translatorAccounts.value = { codex: [], grok: [], kimi: [], gemini: [] };
    acpProviders.value = [];
    endpointProviders.value = [];
    accountsLoaded.value = true;
    endpointsLoaded.value = true;
    providerModels.value = { ...perProvider(() => []), claude: [OPUS] };
    turnDefaults.provider.value = undefined;
    advertisedLoops.value = undefined;
});

// Before the reads land, an empty account list means "haven't asked": calling it unconnected for that frame is a flicker.
it(`names the model until the reads confirm nothing here can answer, and again once an account does`, () => {
    accountsLoaded.value = false;
    expect(composerModelReading(CHAT)).toEqual(NAMED);
    accountsLoaded.value = true;
    expect(composerModelReading(CHAT)).toEqual(NO_MODEL);
    expect(composerModelReading({ ...CHAT, auto: true })).toEqual(NO_MODEL);
    connectClaude();
    expect(composerModelReading(CHAT)).toEqual(NAMED);
    expect(composerModelReading({ ...CHAT, auto: true })).toEqual({ label: `Auto`, unset: false });
});

// A model picked while nothing is connected left the pill on the same words; a started chat whose key was removed under
// it read "No model" over a turn still running on Opus (2026-11-06).
it(`names a picked or running model, locked, while its provider is not connected`, () => {
    turnDefaults.provider.value = `claude`;
    expect(composerModelReading(CHAT)).toEqual(LOCKED);

    turnDefaults.provider.value = undefined;
    connectCodex();
    providerModels.value = { ...providerModels.value, "endpoint/anthropic": [OPUS] };
    expect(composerModelReading({ ...CHAT, provider: `endpoint/anthropic` })).toEqual(LOCKED);
});

it(`locks a model on a connected provider that is not shared with the reader`, () => {
    connectClaude();
    connectCodex();
    aiKeys.value = [`codex:chatgpt-ada`];
    expect(composerModelReading(CHAT)).toEqual({ ...LOCKED, withheld: true });
    // With nothing of theirs at all, a chat on the app's own floor names no vendor, as with nothing connected.
    translatorAccounts.value = { ...translatorAccounts.value, codex: [] };
    expect(composerModelReading(CHAT)).toEqual(NO_MODEL);
});

// A pick made while a reply runs is for the next message; the reply keeps the model it was sent under.
it.each([
    [`Claude Haiku 4.5`, { streaming: true, sentModel: `claude-haiku-4-5` }],
    [undefined, { streaming: false, sentModel: `claude-haiku-4-5` }],
    [undefined, { streaming: true, sentModel: `claude-opus-5` }],
    [undefined, { streaming: true, sentModel: undefined }],
])(`says a running reply is still on %s for %o`, (named, turn) => {
    providerModels.value = { ...providerModels.value, claude: [OPUS, { value: `claude-haiku-4-5`, label: `Claude Haiku 4.5` }] };
    expect(stillRunningOn(CHAT, turn)).toBe(named);
});

// The same model through another loop is another run; the default loop, or one no longer offered, goes unsaid.
it(`names the loop after the model only where it runs on another than the provider's default`, () => {
    accountsLoaded.value = false;
    providerModels.value = { ...providerModels.value, codex: [{ value: `gpt-5.6`, label: `GPT-5.6` }] };
    const codex = { provider: `codex`, harness: `claude-code`, model: `gpt-5.6`, auto: false } as const;
    expect(composerModelReading(codex).label).toBe(`GPT-5.6 · Claude Code`);
    expect(composerModelReading({ ...codex, harness: `native` }).label).toBe(`GPT-5.6`);
    // Claude's own loop is Claude Code.
    expect(composerModelReading({ ...CHAT, harness: `claude-code` }).label).toBe(`Claude Opus 5`);
    advertisedLoops.value = { codex: [`codex`] };
    expect(composerModelReading(codex).label).toBe(`GPT-5.6`);
});

it(`draws a signed-in Codex model unlocked on this computer even with no translator account`, () => {
    setDaemonRoutes([`agent.run`, `agents.list`, `providers.list`], undefined, `folder`);
    try {
        advertisedLoops.value = { claude: [`native`], codex: [`native`] };
        nativeReady.value = [`codex`];
        providerAccounts.value = { ...perProvider(() => []), codex: [{ id: `this-computer`, label: `Codex`, connectedAt: 1 }] };
        noteHarnessAccountsRead(`codex`);
        providerModels.value = { ...perProvider(() => []), codex: [{ value: `gpt-5.5`, label: `GPT-5.5` }] };

        expect(composerModelReading({ provider: `codex`, harness: `native`, model: `gpt-5.5`, auto: false })).toEqual({
            label: `GPT-5.5`,
            unset: false,
        });
        expect(composerModelReading(CHAT)).toEqual(LOCKED);
    } finally {
        setDaemonRoutes(undefined);
        resetSandboxScope();
    }
});
