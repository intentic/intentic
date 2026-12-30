import { accountsLoaded, providerAccounts, translatorAccounts } from "../../../providers/providerAccounts";
import { endpointsLoaded, perProvider } from "../../../providers/providerCatalog";
import { turnDefaults } from "../../run/turnDefaults";
import { Conversation } from "../conversation";
import { alsoStart, dressAs, dropStart, holdAgain, onlyStart, rowStart, STARTS_MAX, startOn, startOnly, startsOf, takesSeveral } from "./severalStarts";

const OPUS = { provider: `claude`, value: `claude-opus-5-5` } as const;
const SONNET = { provider: `claude`, value: `claude-sonnet-5` } as const;
const GPT = { provider: `codex`, value: `gpt-5-6` } as const;
const GROK = { provider: `grok`, value: `grok-4` } as const;
const GEMINI = { provider: `gemini`, value: `gemini-3-pro` } as const;

// A new chat its person put on Opus.
const chatOn = (pick: { readonly provider: string; readonly value: string } = OPUS): Conversation => {
    const chat = new Conversation();
    chat.selection.apply({ kind: `selectModel`, pick });
    return chat;
};
const modelsOf = (chat: Conversation): readonly string[] => startsOf(chat).map(({ selection }) => selection.model.value);
const remembered = (): readonly unknown[] => [turnDefaults.provider.value, { ...turnDefaults.models.value }, turnDefaults.effort.value, turnDefaults.auto.value];

beforeEach(() => {
    accountsLoaded.value = true;
    endpointsLoaded.value = true;
    providerAccounts.value = { ...perProvider(() => []), claude: [{ id: `a1`, label: `Claude`, connectedAt: 1 }], grok: [{ id: `g1`, label: `Grok`, connectedAt: 1 }] };
    translatorAccounts.value = { codex: [{ name: `ada`, label: `ada` }], grok: [], kimi: [], gemini: [{ name: `g`, label: `g` }] };
});
afterEach(() => {
    accountsLoaded.value = false;
    endpointsLoaded.value = false;
    providerAccounts.value = perProvider(() => []);
    translatorAccounts.value = { codex: [], grok: [], kimi: [], gemini: [] };
});

describe(`the chat's one model`, () => {
    it(`is the only start until another is added, and its row adds nothing`, () => {
        const chat = chatOn();
        expect(startsOf(chat)).toEqual([chat]);
        expect(rowStart(chat, OPUS)).toBe(`sole`);
        expect(rowStart(chat, GPT)).toBe(`add`);
    });

    it(`is all a plain pick leaves, and what the next new chat starts on, as before`, () => {
        const chat = chatOn();
        alsoStart(chat, GPT);
        startOnly(chat, SONNET);
        expect(modelsOf(chat)).toEqual([SONNET.value]);
        expect(turnDefaults.models.value[`claude`]).toBe(SONNET.value);
    });
});

describe(`a further model`, () => {
    it(`is a start of its own on the first one's settings, which its own change leaves alone`, () => {
        const chat = chatOn();
        chat.selection.apply({ kind: `setEffort`, effort: `high` });
        chat.selection.apply({ kind: `selectAccount`, account: `a1` });
        const sonnet = alsoStart(chat, SONNET)!;
        const gpt = alsoStart(chat, GPT)!;
        expect(modelsOf(chat)).toEqual([OPUS.value, SONNET.value, GPT.value]);
        // The hand-picked account goes with its own provider alone.
        expect([sonnet.selection.account.value, sonnet.selection.accountPicked.value, gpt.selection.account.value]).toEqual([`a1`, true, undefined]);
        expect(gpt.selection.effortPick.value).toBe(`high`);

        gpt.selection.apply({ kind: `setEffort`, effort: `low` });
        gpt.selection.apply({ kind: `setFast`, fast: true });
        expect([chat.selection.effortPick.value, chat.selection.fast.value]).toEqual([`high`, false]);
        expect(rowStart(chat, GPT)).toBe(`on`);
        expect(startOn(chat, GPT)).toBe(gpt);
    });

    it(`is never what the next new chat starts on, nor is anything picked for it`, () => {
        const chat = chatOn();
        const before = remembered();
        const gpt = alsoStart(chat, GPT)!;
        gpt.selection.apply({ kind: `setEffort`, effort: `low` });
        gpt.selection.apply({ kind: `selectModel`, pick: GROK });
        dropStart(chat, chat);
        expect(remembered()).toEqual(before);
        expect(startsOf(new Conversation())).toHaveLength(1);
    });

    it(`is refused past the most one message starts, and for a model already in the set`, () => {
        const chat = chatOn();
        expect(alsoStart(chat, OPUS)).toBeUndefined();
        [SONNET, GPT, GROK].forEach((pick) => alsoStart(chat, pick));
        expect(startsOf(chat)).toHaveLength(STARTS_MAX);
        expect(rowStart(chat, GEMINI)).toBe(`full`);
        expect(alsoStart(chat, GEMINI)).toBeUndefined();
        // One in the set is taken out as ever.
        expect(rowStart(chat, GPT)).toBe(`on`);
    });

    it(`answers Auto, or a model nobody signed in to, rather than standing beside it`, () => {
        const auto = chatOn();
        auto.selection.apply({ kind: `setAuto`, auto: true });
        expect(rowStart(auto, OPUS)).toBe(`add`);
        expect(alsoStart(auto, GPT)).toBe(auto);
        expect(modelsOf(auto)).toEqual([GPT.value]);

        const unconnected = chatOn({ provider: `kimi`, value: `kimi-k3` });
        expect(alsoStart(unconnected, GPT)).toBe(unconnected);
        expect(modelsOf(unconnected)).toEqual([GPT.value]);
    });

    it(`takes the chat's own place when that is taken out, settings and all, and the last one stays`, () => {
        const chat = chatOn();
        const gpt = alsoStart(chat, GPT)!;
        gpt.selection.apply({ kind: `setEffort`, effort: `low` });
        gpt.selection.apply({ kind: `setFast`, fast: true });
        dropStart(chat, chat);
        expect(modelsOf(chat)).toEqual([GPT.value]);
        expect([chat.selection.effortPick.value, chat.selection.fast.value]).toEqual([`low`, true]);
        dropStart(chat, chat);
        expect(modelsOf(chat)).toEqual([GPT.value]);
    });

    it(`counts once where the chat came onto its model since`, () => {
        const chat = chatOn();
        alsoStart(chat, SONNET);
        chat.selection.apply({ kind: `displaceModel`, model: SONNET.value });
        expect(modelsOf(chat)).toEqual([SONNET.value]);
    });
});

describe(`a chat that takes one model`, () => {
    it.each([
        [`one with something said in it`, (chat: Conversation) => void chat.transcript.append({ role: `user`, text: `hi` })],
        [`one the sandbox holds`, (chat: Conversation) => void (chat.registered.value = true)],
        [`one in the shared folder`, (chat: Conversation) => void (chat.isolated.value = false)],
        [`one with a workflow armed`, (chat: Conversation) => void (chat.workflowId.value = `review`)],
        [`one with a loop armed`, (chat: Conversation) => void (chat.loopId.value = `nightly`)],
    ])(`is %s, whatever was picked before`, (_what, turn) => {
        const chat = chatOn();
        alsoStart(chat, GPT);
        turn(chat);
        expect(takesSeveral(chat)).toBe(false);
        expect(startsOf(chat)).toEqual([chat]);
        expect(alsoStart(chat, SONNET)).toBeUndefined();
    });

    it(`is one whose id says what it is about`, () => {
        expect(takesSeveral(new Conversation(`home-abc`))).toBe(false);
    });
});

it(`dresses a start in what the composer holds beside the model, and remembers its picks again from then`, () => {
    const chat = chatOn();
    const gpt = alsoStart(chat, GPT)!;
    chat.selection.apply({ kind: `set`, picks: { actsAs: `reviewer`, startIn: `shop`, modePick: `plan` } });
    chat.runner.value = `r1`;
    chat.autoLandDraft.value = false;
    chat.privateDraft.value = true;
    chat.title.value = `Compare`;
    dressAs(gpt, chat);
    expect([gpt.selection.actsAs.value, gpt.selection.startIn.value, gpt.selection.modePick.value, gpt.runner.value]).toEqual([`reviewer`, `shop`, `plan`, `r1`]);
    expect([gpt.autoLandDraft.value, gpt.privateDraft.value, gpt.title.value, gpt.selection.model.value]).toEqual([false, true, `Compare`, GPT.value]);
    gpt.selection.apply({ kind: `selectModel`, pick: { provider: `codex`, value: `gpt-6` } });
    expect(turnDefaults.models.value[`codex`]).toBe(`gpt-6`);
});

it(`holds a start turned away as it was before its words went, and lets the whole set go`, () => {
    const chat = chatOn();
    const gpt = alsoStart(chat, GPT)!;
    onlyStart(chat);
    expect(startsOf(chat)).toEqual([chat]);
    gpt.draft.value = `compare these`;
    gpt.title.value = `compare these`;
    holdAgain(chat, gpt);
    expect(modelsOf(chat)).toEqual([OPUS.value, GPT.value]);
    expect(gpt.draft.value).toBe(``);
    expect(gpt.title.value).toBeNull();
});
