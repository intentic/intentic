import "@intentic/testing/dom";
import type { Mock } from "bun:test";
import { computed, h, nextTick, reactive, ref } from "vue";
import * as vueRouterOriginal from "vue-router";
import type { RowStart } from "../../../models/conversations/session/picks/severalStarts";
import { mounting } from "../../../testing/mounting";
import { RouterLinkStub } from "../../../testing/routerLinkStub";

// Catalogs are daemon-owned and refreshed on open; mocked to no-ops so the mount reflects only seeded state.
jest.doMock(`../../../models/conversations/accounts/useChat-catalog`, () => ({
    loadAllProviderModels: () => Promise.resolve(),
    loadProviderModels: () => Promise.resolve(),
}));
jest.doMock(`../../../models/conversations/accounts/useChat-accounts`, () => ({ refreshConnections: () => Promise.resolve() }));
// The runtime-health probe is the daemon's; silent here, which is its own "not probed yet" state.
jest.doMock(`../../../models/sandbox/useSandboxVersion`, () => ({ useSandboxVersion: () => ({ pairIssue: () => undefined }) }));
jest.doMock(`vue-router`, () => ({
    ...vueRouterOriginal,
    useRouter: () => ({ push: jest.fn() }) as never,
    RouterLink: RouterLinkStub as never,
}));

// The AI accounts the reader is held to (Access ▸ People); undefined is every one, as for an owner.
const aiKeys = ref<readonly string[] | undefined>(undefined);
const realMembers = { ...(await import("../../../client/sandbox/useMembers")) };
jest.doMock(`../../../client/sandbox/useMembers`, () => ({ ...realMembers, selfAiAccounts: () => computed(() => aiKeys.value) }));

const { accountsLoaded, providerAccounts, setCapacitySnapshot, setProviderCapacity, translatorAccounts } = await import("../../../models/providers/providerAccounts");
const { acpProviders, endpointProviders, endpointsLoaded, perProvider, providerModels } = await import("../../../models/providers/providerCatalog");
const { default: ModelPicker } = await import("./ModelPicker.vue");
const { activeSandboxId } = await import("../../../app/storage/activeSandbox");
const { page, toInside } = await import("../../../lib/routes/links");
const { browsingCatalog } = await import("../../../models/providers/loadBrowsingCatalog");
const { NATIVE_PROVIDERS } = await import("@intentic/sandbox-contract/models/provider-specs");

const mount = mounting();
type Pick = { readonly provider?: string; readonly model?: string };
const open = async (props: Pick & { readonly helperJobs?: boolean; readonly lines?: boolean; readonly latest?: boolean } = {}): Promise<HTMLElement> => {
    const element = mount(() => h(ModelPicker, { provider: `claude`, model: `claude-opus-4-6`, ...props }));
    await nextTick();
    return element;
};

// Provider names in section order, read off each header's first span, since a header also carries the price chip.
const headings = (element: HTMLElement): string[] =>
    [...element.querySelectorAll(`[role="presentation"] > span:first-child`)].map((node) => node.textContent?.trim() ?? ``);
const rows = (element: HTMLElement): HTMLButtonElement[] => [...element.querySelectorAll<HTMLButtonElement>(`[role="option"]`)];
const names = (element: HTMLElement): (string | null)[] => rows(element).map((row) => row.getAttribute(`aria-label`));
const row = (element: HTMLElement, label: string): HTMLButtonElement => rows(element).find((candidate) => candidate.textContent?.includes(label))!;
const button = (element: HTMLElement, label: string): HTMLButtonElement | undefined =>
    [...element.querySelectorAll<HTMLButtonElement>(`button`)].find((candidate) => candidate.textContent?.trim() === label);
const search = async (element: HTMLElement, text: string): Promise<void> => {
    const field = element.querySelector(`input`)!;
    field.value = text;
    field.dispatchEvent(new Event(`input`));
    await nextTick();
};

const connectClaude = (): void => {
    providerAccounts.value = { ...providerAccounts.value, claude: [{ id: `acct-1`, label: `Claude`, connectedAt: 0 }] };
};
const connectCodex = (): void => {
    translatorAccounts.value = { ...translatorAccounts.value, codex: [{ name: `chatgpt-ada`, label: `ada@acme.dev` }] };
};
const browsing = (models: Readonly<Record<string, readonly { value: string; label: string }[]>>): void => {
    browsingCatalog.snapshots.value = NATIVE_PROVIDERS.flatMap((provider) => {
        const listed = models[provider] ?? [];
        return listed.length === 0 ? [] : [{ provider, verifiedAt: Date.now(), models: listed.map((entry) => ({ id: entry.value, label: entry.label })) }];
    });
};
const oneModel = (label: string) => [{ value: label.toLowerCase().replaceAll(` `, `-`), label }];

beforeEach(() => {
    jest.spyOn(browsingCatalog, `refresh`).mockResolvedValue(undefined);
    aiKeys.value = undefined;
    // Nothing connected and both reads answered: what a first-time reader sees.
    accountsLoaded.value = true;
    endpointsLoaded.value = true;
    providerAccounts.value = perProvider(() => []);
    translatorAccounts.value = { codex: [], grok: [], kimi: [], gemini: [] };
    acpProviders.value = [];
    endpointProviders.value = [];
    providerModels.value = {
        ...perProvider(() => []),
        claude: oneModel(`Claude Opus 4 6`),
        codex: oneModel(`GPT 5 6`),
        grok: oneModel(`Grok 4`),
        kimi: oneModel(`Kimi K3`),
        gemini: oneModel(`Gemini 3 Pro`),
    };
    browsing(providerModels.value);
    browsingCatalog.clock.value = Date.now();
});

afterEach(() => {
    accountsLoaded.value = false;
    endpointsLoaded.value = false;
    setCapacitySnapshot({ providers: [] });
    jest.restoreAllMocks();
    browsingCatalog.snapshots.value = [];
});

it(`leads a first reader to connecting, the free sign-in first, and drops both once a model runs`, async () => {
    // The sandbox a link is made in while no route names one (lib/routes/links.ts `here`).
    activeSandboxId.value = `sb-1`;
    const connectFirst = (element: HTMLElement): Element | null => element.querySelector(`[data-picker-connect-first]`);
    const first = await open();
    expect(connectFirst(first)?.getAttribute(`href`)).toBe(toInside(`sb-1`, page.sandboxSettings(`models`)));
    // Claude leads as the selected provider; the sign-in that costs nothing comes ahead of the paid ones.
    expect(headings(first).slice(0, 2)).toEqual([`Claude Code`, `Google`]);
    expect(first.textContent).toContain(`Free · Google sign-in`);

    connectClaude();
    const connected = await open();
    expect(connectFirst(connected)).toBeNull();
    expect(headings(connected)).toEqual([`Claude Code`]);
    // Folded is not gone: a reader who types a provider's model still finds it.
    await search(connected, `gemini`);
    expect(names(connected)).toEqual([expect.stringContaining(`Gemini 3 Pro`)]);
});

// Every account can read full of room while the provider itself fails every turn.
it(`says on its lane that a provider the daemon reports down is failing, and when it is tried again`, async () => {
    connectClaude();
    setProviderCapacity({ provider: `claude`, seq: 1, judgedAt: Date.now(), accounts: [], refusals: [], degraded: { cause: `outage`, retryAt: Date.now() + 300_000 } });
    const lanes = [...(await open()).querySelectorAll(`[role="radiogroup"] button`)].map((lane) => lane.getAttribute(`aria-label`));
    expect(lanes).toContain(`Claude Code · Active · Claude Code is failing requests · The sandbox tries it again in about 5 min`);
});

it(`opens its cursor on the picked model, and on the best match while searching`, async () => {
    browsing({ claude: [...oneModel(`Claude Sonnet 5`), ...oneModel(`Claude Opus 4 6`)] });
    const element = await open({ model: `claude-sonnet-5` });
    const cursor = (): string | null | undefined => element.querySelector(`[role="option"].ui-row-cursor`)?.getAttribute(`aria-label`);

    // Not the row the list leads with, so resting on the first row would miss it.
    expect(names(element)[0]).toContain(`Opus`);
    expect(cursor()).toContain(`Sonnet`);
    await search(element, `opus`);
    expect(cursor()).toContain(`Opus`);
    await search(element, ``);
    expect(cursor()).toContain(`Sonnet`);
});

it(`puts the current SWE Flash above the older Slow model for an equal search match`, async () => {
    providerAccounts.value = { ...providerAccounts.value, devin: [{ id: `devin-1`, label: `Devin`, connectedAt: 0 }] };
    providerModels.value = {
        ...providerModels.value,
        devin: [
            { value: `swe-1.6-slow`, label: `SWE-1.6 Slow` },
            { value: `swe-2-flash-medium`, label: `SWE-2 Flash Medium` },
        ],
    };
    const element = await open({ provider: `devin`, model: `swe-2-flash-medium` });

    await search(element, `swe`);

    expect(names(element)).toEqual([`SWE-2 Flash Medium, current model`, `SWE-1.6 Slow`]);
    expect(element.querySelector(`[role="option"].ui-row-cursor`)?.getAttribute(`aria-label`)).toContain(`SWE-2 Flash Medium`);
});

// Google meters its Claude, its Neon and its Flash apart. The lane opened on every model with nothing left, above the ones
// that ran, and a press on one of those waits for its allowance.
describe(`a provider whose models run out apart`, () => {
    const resetsAt = Math.round(Date.now() / 1000) + 24 * 3_600;
    const spent = (...models: string[]) => ({
        id: models[0]!,
        label: models[0]!,
        gates: { models },
        windows: [{ id: `${models[0]}:7d`, periodSeconds: 7 * 86_400, utilization: 100, resetsAt, gates: { models } }],
    });
    const connectGoogle = (...models: string[]): void => {
        translatorAccounts.value = {
            ...translatorAccounts.value,
            gemini: [{ name: `g`, label: `Google`, usage: { measuredAt: Date.now(), groups: [spent(...models)] } }],
        };
        providerModels.value = {
            ...providerModels.value,
            gemini: [`Claude Opus 5.5`, `Gemini 4 Neon`, `Gemini Helium`, `Gemini 3.8 Flash`].map((label) => oneModel(label)[0]!),
        };
    };
    const labels = (element: HTMLElement): (string | undefined)[] => names(element).map((name) => name?.split(`, `)[0]);
    const cursor = (element: HTMLElement): string | null | undefined => element.querySelector(`[role="option"].ui-row-cursor`)?.getAttribute(`aria-label`);
    const OUT = [`claude-opus-5.5`, `gemini-4-neon`];

    it(`lists what runs first, browsing and searching, and says when the rest is back`, async () => {
        connectGoogle(...OUT);
        const element = await open({ provider: `gemini`, model: `gemini-helium` });

        expect(labels(element)).toEqual([`Gemini Helium`, `Gemini 3.8 Flash`, `Claude Opus 5.5`, `Gemini 4 Neon`]);
        expect(names(element).map((name) => name!.includes(`Back at`))).toEqual([false, false, true, true]);
        await search(element, `gemini`);
        expect(labels(element)).toEqual([`Gemini Helium`, `Gemini 3.8 Flash`, `Gemini 4 Neon`]);
    });

    it(`opens its cursor on the first model that runs where the pick is the one that ran out`, async () => {
        connectGoogle(...OUT);
        expect(cursor(await open({ provider: `gemini`, model: `gemini-4-neon` }))).toContain(`Gemini Helium`);
        expect(cursor(await open({ provider: `gemini`, model: `gemini-3.8-flash` }))).toContain(`Gemini 3.8 Flash`);
    });

    it(`puts another provider's lane first once nothing of the conversation's own runs`, async () => {
        connectClaude();
        connectGoogle(...OUT);
        expect(headings(await open({ provider: `gemini`, model: `gemini-helium` }))).toEqual([`Google`, `Claude Code`]);
        connectGoogle(...OUT, `gemini-helium`, `gemini-3.8-flash`);
        expect(headings(await open({ provider: `gemini`, model: `gemini-helium` }))).toEqual([`Claude Code`, `Google`]);
    });
});

// A list whose entries may follow a line: "Opus" is one row, and which release that is today is said beside it.
it(`offers each line at its latest where a pick may follow one, and ticks the line rather than its release`, async () => {
    connectClaude();
    providerModels.value = {
        ...providerModels.value,
        claude: [
            { value: `claude-opus-5-6`, label: `Claude Opus 5.6` },
            { value: `claude-opus-5-5`, label: `Claude Opus 5.5` },
        ],
    };
    const model = `claude-opus-5-6`;
    const following = await open({ lines: true, latest: true, model });
    expect(names(following)).toEqual([`Claude Opus, Latest: Opus 5.6, current model`]);
    button(following, `Exact versions (2)`)!.click();
    await nextTick();
    expect(names(following)).toEqual([`Claude Opus, Latest: Opus 5.6, current model`, `Claude Opus 5.6`, expect.stringContaining(`Claude Opus 5.5`)]);

    // The same release, kept: its own row is ticked, and the line's is not.
    expect(names(await open({ lines: true, model }))).toEqual([`Claude Opus, Latest: Opus 5.6`, `Claude Opus 5.6, current model`]);
    // A chat runs one model, so the composer's list names releases alone.
    expect(names(await open({ model }))).toEqual([`Claude Opus 5.6, current model`]);
});

it(`refuses a helper-only model for a turn, saying why, and lets a helper job pick it`, async () => {
    connectClaude();
    providerModels.value = { ...providerModels.value, claude: [...oneModel(`Claude Opus 4 6`), { value: `tiny`, label: `Tiny`, helperOnly: `no-tool-calls` }] };
    const chat = await open();
    // Its name carries no tier, which files it with the flagships: refused here, it still comes last.
    expect(rows(chat).at(-1)?.textContent).toContain(`Tiny`);
    const forChat = row(chat, `Tiny`);
    expect(forChat.disabled).toBe(true);
    expect(forChat.textContent).toContain(`Helper jobs only: its server says it can't call tools`);
    expect(row(await open({ helperJobs: true }), `Tiny`).disabled).toBe(false);
});

it(`browses current models while disconnected, and switches to the connected account's own list`, async () => {
    browsing({ claude: oneModel(`Claude Opus 15`) });
    const element = await open();
    expect(names(element)).toEqual([expect.stringContaining(`Opus 15`)]);
    connectClaude();
    await nextTick();
    expect(names(element)).toEqual([expect.stringContaining(`Opus 4 6`)]);

    // With nothing current to browse, no row rather than a stale one.
    providerAccounts.value = { ...providerAccounts.value, claude: [] };
    browsing({});
    expect(names(await open())).toEqual([]);
});

// A person held to some AI accounts (Access ▸ People) used to see every connected model lit, and found out at Send.
describe(`for a person held to some AI accounts`, () => {
    beforeEach(() => {
        connectClaude();
        connectCodex();
    });

    it(`leads with what they can run, and refuses the rest wherever it is found, with no Connect beside it`, async () => {
        aiKeys.value = [`codex:chatgpt-ada`];
        const element = await open({ provider: `codex`, model: `gpt-5-6` });
        expect(headings(element)).toEqual([`Codex`]);
        button(element, `Models not shared with you`)!.click();
        await nextTick();
        expect(headings(element)[1]).toBe(`Claude Code`);
        expect([row(element, `GPT 5 6`).disabled, row(element, `Opus 4 6`).disabled]).toEqual([false, true]);
        expect([...element.querySelectorAll(`a`)].some((link) => link.textContent?.trim() === `Connect`)).toBe(false);

        // Searching, no lane header stands over the row to say why.
        await search(element, `opus`);
        expect(rows(element)[0]!.disabled).toBe(true);
        expect(rows(element)[0]!.textContent).toContain(`Not shared with you`);
    });

    it(`offers asking the owner, never connecting, when nothing connected is theirs`, async () => {
        aiKeys.value = [`endpoint/gone`];
        const element = await open();
        expect(element.querySelector(`[data-picker-nothing-shared]`)?.textContent).toContain(`Ask for access`);
        expect(element.querySelector(`[data-picker-connect-first]`)).toBeNull();
        expect(headings(element)).toEqual([]);
    });
});

// The account rows beside the open picker (Usage left) write the same pick, so the provider can change under the list.
describe(`a pick made beside the open list`, () => {
    let scrolled = 0;
    const pick = reactive({ provider: ``, model: `` });
    const following = async (): Promise<HTMLElement> => {
        connectClaude();
        connectCodex();
        Object.assign(pick, { provider: `claude`, model: `claude-opus-4-6` });
        scrolled = 0;
        // jsdom lays nothing out and scrolls nothing.
        Element.prototype.scrollTo = () => void (scrolled += 1);
        const element = mount(() => h(ModelPicker, { ...pick }));
        await nextTick();
        return element;
    };
    const toCodex = async (): Promise<void> => {
        Object.assign(pick, { provider: `codex`, model: `gpt-5-6` });
        await nextTick();
        await nextTick();
    };
    const picked = (element: HTMLElement): (string | undefined)[] =>
        [...element.querySelectorAll(`#model-picker-list .ui-row-select-on`)].map((node) => node.textContent?.trim());

    it(`leads the list with the new provider's lane from its top, past a filter or search that hid it`, async () => {
        const element = await following();
        [...element.querySelectorAll<HTMLElement>(`[role="radio"]`)].find((lane) => lane.getAttribute(`aria-label`)?.startsWith(`Claude Code`))!.click();
        await search(element, `opus`);

        await toCodex();
        expect(headings(element)).toEqual([`Codex`]);
        expect(picked(element)).toEqual([`GPT 5 6`]);
        expect(scrolled).toBe(1);
    });

    it(`stays where the pointer is for a pick made in the list itself`, async () => {
        const element = await following();
        row(element, `GPT 5 6`).click();
        await toCodex();
        expect(scrolled).toBe(0);
    });
});

// A new chat's list (ChatModelPicker), where a row's own mark adds its model to the ones the first message starts on.
describe(`a list that takes several`, () => {
    type Row = Readonly<Record<`provider` | `value`, string>>;
    const openSeveral = async (gpt: `add` | `full` = `add`) => {
        const starts = new Map<string, RowStart>([[`claude-opus-4-6`, `on`], [`gpt-5-6`, gpt], [`grok-4`, `on`]]);
        connectClaude();
        connectCodex();
        translatorAccounts.value = { ...translatorAccounts.value, grok: [{ name: `grok`, label: `grok` }] };
        const onAlso = jest.fn<(entry: Row) => void>();
        const onPick = jest.fn<(entry: Row) => void>();
        const element = mount(() =>
            h(ModelPicker, { provider: `claude`, model: `claude-opus-4-6`, startOf: ({ value }: Row) => starts.get(value) ?? `add`, onAlso, onPick }),
        );
        await nextTick();
        const mark = (label: string): HTMLButtonElement | null => row(element, label).parentElement!.querySelector<HTMLButtonElement>(`button[aria-pressed]`);
        const over = async (label: string): Promise<void> => {
            row(element, label).parentElement!.dispatchEvent(new MouseEvent(`mouseenter`));
            await nextTick();
        };
        return { element, onAlso, onPick, mark, over };
    };
    const asked = (called: Mock<(entry: Row) => void>): readonly string[] => called.mock.calls.map(([entry]) => entry.value);

    it(`adds from the row's own mark, a held click or Shift+Enter, while its plain press picks it alone`, async () => {
        const { element, onAlso, onPick, mark, over } = await openSeveral();
        // Shown on the row under the pointer alone; what is picked shows wherever the pointer is.
        expect([mark(`GPT`), mark(`Grok`)?.getAttribute(`aria-pressed`)]).toEqual([null, `true`]);
        await over(`GPT`);
        expect(mark(`GPT`)?.getAttribute(`aria-label`)).toBe(`Also start on GPT 5 6`);
        mark(`GPT`)!.click();
        row(element, `GPT`).dispatchEvent(new MouseEvent(`click`, { shiftKey: true, bubbles: true }));
        element.querySelector(`input`)!.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, shiftKey: true, bubbles: true }));
        expect([asked(onAlso), asked(onPick)]).toEqual([[`gpt-5-6`, `gpt-5-6`, `gpt-5-6`], []]);

        row(element, `GPT`).click();
        element.querySelector(`input`)!.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }));
        expect([asked(onAlso).length, asked(onPick)]).toEqual([3, [`gpt-5-6`, `gpt-5-6`]]);
    });

    it(`marks every model of the set, takes one out by its mark, and adds none past the most`, async () => {
        const { element, onAlso, mark, over } = await openSeveral(`full`);
        expect(names(element).filter((name) => name?.includes(`picked`))).toEqual([expect.stringContaining(`Grok 4, also picked`)]);
        expect(row(element, `Grok`).className).toContain(`ui-row-select-on`);
        mark(`Grok`)!.click();
        await over(`GPT`);
        expect(mark(`GPT`)?.getAttribute(`aria-disabled`)).toBe(`true`);
        mark(`GPT`)!.click();
        expect(asked(onAlso)).toEqual([`grok-4`]);
    });

    it(`offers nothing on a model nobody signed in to, and no marks at all in a list that takes one`, async () => {
        const { element, mark, over } = await openSeveral();
        await search(element, `gemini`);
        await over(`Gemini`);
        expect(mark(`Gemini`)).toBeNull();

        const single = await open();
        expect(single.querySelectorAll(`button[aria-pressed]`)).toHaveLength(0);
        row(single, `GPT`).parentElement!.dispatchEvent(new MouseEvent(`mouseenter`));
        await nextTick();
        expect(single.querySelectorAll(`button[aria-pressed]`)).toHaveLength(0);
    });
});
