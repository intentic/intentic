// An account pressed in Usage left, over a real selection (ComposerSelection): where the chat's next turn lands, what it
// asks the daemon to move, and when the press waits.
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { ResumeRouting } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { ConversationQueue } from "@intentic/sandbox-contract/schemas/agent";
import type { ContextUsage } from "@intentic/sandbox-contract/events/requests";
import type { TurnFact } from "@intentic/sandbox-contract/events/agent-events";
import { loopsOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { unstubbed } from "@intentic/testing";
import { computed, reactive, ref, shallowRef } from "vue";
import type { SessionRef } from "../run/turnRequest";

const { ComposerSelection } = await import("../session/composerSelection");
const { TranscriptView } = await import("../session/transcriptView");
type TranscriptHost = import("../session/transcriptView").TranscriptHost;
const { modelWith, pickSignIn: pickWith, signInOn, signInLock } = await import("./signInPick");
type PickingChat = import("./signInPick").PickingChat;
type SignIn = import("./signInPick").SignIn;
const { advertisedLoops } = await import("../../providers/offeredLoops");
const { providerAccounts, translatorAccounts } = await import("../../providers/providerAccounts");
const { perProvider, providerDefaultModel, providerModels, providerModelsState } = await import("../../providers/providerCatalog");
const { turnDefaults } = await import("../run/turnDefaults");

// The catalogs are the daemon's; `loads` is what a pick asked to be read.
const loads: string[] = [];
let onLoad: ((provider: string) => void) | undefined;
const pickSignIn = (chat: PickingChat, signIn: SignIn): Promise<void> =>
    pickWith(chat, signIn, async (provider) => {
        loads.push(provider);
        onLoad?.(provider);
    });

const account = (id: string, over: Partial<OauthAccount> = {}): OauthAccount => ({ id, label: `${id}@example.com`, connectedAt: 0, ...over });
const CLAUDE_SESSION: SessionRef = { id: `s-1`, provider: `claude`, account: `a1`, harness: `native` };

const chatOf = () => {
    const live = reactive({ streaming: false, generating: false, unspent: false });
    const transcript = new TranscriptView(() => undefined, unstubbed<TranscriptHost>(`transcriptHost`, {}));
    const box = ref<string | undefined>();
    const turn = { streaming: computed(() => live.streaming), generating: computed(() => live.generating), unspent: computed(() => live.unspent), moveTurn: () => false };
    const host = {
        conversationId: `c-1`,
        error: ref<string | null>(null),
        session: ref<SessionRef | undefined>(),
        registered: ref(false),
        activeModel: ref<string | null>(null),
        contextUsage: ref<ContextUsage | undefined>(),
        fastMode: ref<Extract<TurnFact, { kind: `fast_mode` }> | undefined>(),
        transcript,
        box,
        queue: shallowRef<ConversationQueue | undefined>(),
        turn,
        peek: ref(true),
    };
    const selection = new ComposerSelection(host);
    // Each pick told to the sandbox, as it then stood.
    const told: ResumeRouting[] = [];
    jest.spyOn(selection.teller, `tell`).mockImplementation(() => void told.push(selection.followRouting.value));
    return { live, host, told, chat: { selection, turn, box } };
};

beforeEach(() => {
    loads.length = 0;
    onLoad = undefined;
    advertisedLoops.value = { claude: loopsOf(`claude`), codex: loopsOf(`codex`), grok: loopsOf(`grok`) };
    providerAccounts.value = {
        ...perProvider(() => []),
        claude: [account(`a1`), account(`a2`)],
        grok: [account(`g1`, { variant: `grok-build` })],
    };
    translatorAccounts.value = { codex: [{ name: `chatgpt`, label: `gpt@example.com` }], grok: [], kimi: [], gemini: [] };
    providerModels.value = {
        ...perProvider(() => []),
        claude: [{ value: `claude-opus-5-5`, label: `Claude Opus 5.5` }, { value: `claude-sonnet-5`, label: `Claude Sonnet 5` }],
        codex: [{ value: `gpt-6`, label: `GPT-6` }],
        grok: [{ value: `grok-5`, label: `Grok 5` }],
    };
    providerDefaultModel.value = { ...perProvider(() => ``), claude: `claude-opus-5-5`, codex: `gpt-6`, grok: `grok-5` };
    providerModelsState.value = perProvider(() => `loaded`);
    turnDefaults.models.value = perProvider(() => ``);
    turnDefaults.harnesses.value = {};
    turnDefaults.provider.value = `claude`;
    turnDefaults.auto.value = false;
});

it(`moves among the provider's own accounts and leaves the model alone`, async () => {
    const { chat, host, told } = chatOf();
    chat.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-sonnet-5` } });
    host.session.value = CLAUDE_SESSION;
    host.registered.value = true;
    told.length = 0;

    expect(modelWith(chat, { provider: `claude`, account: `a2` })).toBeUndefined();
    await pickSignIn(chat, { provider: `claude`, account: `a2` });

    expect([chat.selection.model.value, signInOn(chat)]).toEqual([`claude-sonnet-5`, { provider: `claude`, account: `a2` }]);
    expect(told).toMatchObject([{ agent: `claude`, model: `claude-sonnet-5`, account: `a2` }]);
});

// An account belongs to its provider: told apart from the move to it, it was once pinned on the old provider's turn (2026-12-17).
it(`takes another provider's account with the model last picked there, and tells the sandbox the two as one`, async () => {
    turnDefaults.models.value = { ...turnDefaults.models.value, claude: `claude-sonnet-5` };
    const { chat, host, told } = chatOf();
    chat.selection.apply({ kind: `selectModel`, pick: { provider: `codex`, value: `gpt-6` } });
    host.session.value = { id: `s-2`, provider: `codex`, account: undefined, harness: `native` };
    host.registered.value = true;
    expect(signInOn(chat)).toEqual({ provider: `codex`, account: undefined });
    told.length = 0;

    expect(modelWith(chat, { provider: `claude`, account: `a2` })).toBe(`Claude Sonnet 5`);
    await pickSignIn(chat, { provider: `claude`, account: `a2` });

    expect([chat.selection.model.value, signInOn(chat)]).toEqual([`claude-sonnet-5`, { provider: `claude`, account: `a2` }]);
    expect(told.at(-1)).toMatchObject({ agent: `claude`, harness: `native`, model: `claude-sonnet-5`, account: `a2` });
    expect(told.filter((pick) => pick.account === `a2` && pick.agent !== `claude`)).toEqual([]);
});

it(`picks a subscription by its provider alone, naming none of the accounts it spreads turns over`, async () => {
    const { chat } = chatOf();
    await pickSignIn(chat, { provider: `codex`, account: undefined });
    expect([chat.selection.model.value, chat.selection.account.value, signInOn(chat)]).toEqual([`gpt-6`, undefined, { provider: `codex`, account: undefined }]);
});

it(`lands on the loop the sign-in belongs to`, async () => {
    const { chat } = chatOf();
    await pickSignIn(chat, { provider: `grok`, account: `g1` });
    expect([chat.selection.harness.value, signInOn(chat)]).toEqual([`vendor`, { provider: `grok`, account: `g1` }]);
});

it(`changes the loop on the provider the chat is already on, when the sign-in pressed is another loop's`, async () => {
    providerAccounts.value = { ...providerAccounts.value, grok: [account(`g0`), account(`g1`, { variant: `grok-build` })] };
    const { chat, live } = chatOf();
    await pickSignIn(chat, { provider: `grok`, account: `g0` });
    expect(chat.selection.harness.value).toBe(`native`);

    // A turn parked on a card lets an account go through, but not a loop: that retires the session the turn runs in.
    live.streaming = true;
    expect(signInLock(chat, { provider: `grok`, account: `g1` })).toBe(`Pick another account once this turn ends`);
    live.streaming = false;
    await pickSignIn(chat, { provider: `grok`, account: `g1` });
    expect([chat.selection.harness.value, signInOn(chat)]).toEqual([`vendor`, { provider: `grok`, account: `g1` }]);
});

// On Auto the account is part of what the reading picks, so no row is the chat's own; naming one answers for Auto.
it(`takes the chat off Auto, on the model it stood on`, async () => {
    const { chat } = chatOf();
    chat.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-sonnet-5` } });
    chat.selection.apply({ kind: `setAuto`, auto: true });
    expect(signInOn(chat)).toBeUndefined();
    expect(modelWith(chat, { provider: `claude`, account: `a2` })).toBe(`Claude Sonnet 5`);

    await pickSignIn(chat, { provider: `claude`, account: `a2` });
    expect([chat.selection.auto.value, chat.selection.model.value, signInOn(chat)]).toEqual([
        false,
        `claude-sonnet-5`,
        { provider: `claude`, account: `a2` },
    ]);
});

it(`waits for a live turn, a parked one only where the provider changes, and does nothing when pressed meanwhile`, async () => {
    const { chat, live } = chatOf();
    const own = { provider: `claude`, account: `a2` } as const;
    const other = { provider: `codex`, account: undefined } as const;
    expect([signInLock(chat, own), signInLock(chat, other)]).toEqual([undefined, undefined]);

    live.streaming = true;
    expect([signInLock(chat, own), signInLock(chat, other)]).toEqual([undefined, `Pick another provider once this turn ends`]);
    live.generating = true;
    expect(signInLock(chat, own)).toBe(`Pick another account once this turn ends`);

    const before = chat.selection.state.value;
    await pickSignIn(chat, own);
    await pickSignIn(chat, other);
    expect(chat.selection.state.value).toBe(before);
});

// Codex and Grok have no model to fall back on until their catalog answers: picked blank, the chat would keep a blank one.
it(`reads a provider's catalog first when nothing has named a model of its`, async () => {
    providerModels.value = { ...providerModels.value, codex: [] };
    providerDefaultModel.value = { ...providerDefaultModel.value, codex: `` };
    const { chat } = chatOf();
    onLoad = () => {
        providerModels.value = { ...providerModels.value, codex: [{ value: `gpt-6`, label: `GPT-6` }] };
        providerDefaultModel.value = { ...providerDefaultModel.value, codex: `gpt-6` };
    };
    expect(modelWith(chat, { provider: `codex`, account: undefined })).toBeUndefined();
    await pickSignIn(chat, { provider: `codex`, account: undefined });
    expect(loads).toContain(`codex`);
    expect([chat.selection.provider.value, chat.selection.model.value]).toEqual([`codex`, `gpt-6`]);
});

// The next message would be moved off the spent account (servingAccount); the chat is still on it, and its held turn waits
// there (2026-12-24).
it(`names the account a chat has run on once it is spent, not the one its next message would be moved to`, () => {
    providerAccounts.value = {
        ...providerAccounts.value,
        claude: [
            account(`a1`, {
                usage: { measuredAt: Date.now(), groups: [{ id: `plan`, gates: `all`, windows: [{ id: `plan:7d`, periodSeconds: 7 * 86_400, utilization: 100, gates: `all` }] }] },
            }),
            account(`a2`),
        ],
    };
    const { chat, host } = chatOf();
    host.registered.value = true;
    chat.selection.apply({ kind: `bindSession`, session: CLAUDE_SESSION });

    expect(chat.selection.servingAccount.value?.id).toBe(`a2`);
    expect(signInOn(chat)).toEqual({ provider: `claude`, account: `a1` });
});

it(`names no account for another sandbox's chat, which spends none of these`, () => {
    const { chat } = chatOf();
    chat.box.value = `sb-elsewhere`;
    expect(signInOn(chat)).toBeUndefined();
});

// Nothing of the turn has gone to its provider: the pick is that turn's own (TurnClient.moveTurn), so no row waits for it.
it(`waits for no turn nothing of which was sent`, async () => {
    const { chat, live } = chatOf();
    Object.assign(live, { streaming: true, generating: true });
    expect(signInLock(chat, { provider: `claude`, account: `a2` })).toBe(`Pick another account once this turn ends`);
    expect(signInLock(chat, { provider: `codex`, account: undefined })).toBe(`Pick another provider once this turn ends`);
    live.unspent = true;
    expect(signInLock(chat, { provider: `claude`, account: `a2` })).toBeUndefined();
    await pickSignIn(chat, { provider: `codex`, account: undefined });
    expect(chat.selection.provider.value).toBe(`codex`);
});
