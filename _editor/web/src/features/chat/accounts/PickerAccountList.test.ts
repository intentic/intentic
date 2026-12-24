// The picker's account list as a reader meets it: the row ticked is the account the chat is on (never the first one
// listed), the accounts that can take a turn come first, and one that can take none is dimmed with its reason
// legible. The reported bug: an org-disabled account listed first was ticked while the turn ran on another.
import "@intentic/testing/dom";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { type App, computed, createApp, h } from "vue";
import { IconStub } from "@intentic/ui/testing";
import type { TurnPick } from "../../../models/conversations/run/turnDefaults";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

// The provider's connected accounts, in the provider's own order, as the daemon lists them.
let listed: OauthAccount[] = [];
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc() }));
jest.doMock("../../../models/conversations/accounts/useChat-accounts", () => ({
    accountsOf: (provider: AgentProvider) => (provider === `claude` ? listed : []),
    refreshConnections: jest.fn(async () => {}),
    // Codex runs on the translator's subscriptions alone, as it does in a sandbox.
    subscriptionOnly: (provider: AgentProvider) => provider === `codex`,
}));
// A sandbox new enough to judge its own accounts, which is every one this list is drawn for.
jest.doMock("../../../models/providers/accountsOutdated", () => ({ accountsOutdated: computed(() => false) }));
const { default: PickerAccounts } = await import("./PickerAccounts.vue");
const { default: PickerStatus } = await import("./PickerStatus.vue");
const { endpointProviders, providerModels } = await import("../../../models/providers/providerCatalog");
const { providerAccounts, translatorAccounts } = await import("../../../models/providers/providerAccounts");

// An account as the daemon lists it: the facts the one rule judges (a seat mark, a reading), never a verdict.

const account = (id: string, facts: Partial<OauthAccount> = {}): OauthAccount => ({ id, label: `${id}@example.com`, connectedAt: 0, ...facts });

const room = (left: number): Partial<OauthAccount> => ({
    usage: {
        measuredAt: Date.now(),
        groups: [{ id: `plan`, gates: `all`, windows: [{ id: `plan:7d`, periodSeconds: 7 * 86_400, utilization: 100 - left, gates: `all` }] }],
    },
});
const SEATLESS: Partial<OauthAccount> = { seatRefusal: `Your organization has disabled Claude subscription access.` };
const SPENT: Partial<OauthAccount> = {
    usage: {
        measuredAt: Date.now(),
        groups: [{ id: `plan`, gates: `all`, windows: [{ id: `plan:7d`, periodSeconds: 7 * 86_400, utilization: 100, resetsAt: 1_900_000_000, gates: `all` }] }],
    },
};

let app: App | undefined;
const picks: string[] = [];
const credentials: [TurnPick, string | undefined][] = [];
const mount = (props: { account?: string; provider?: AgentProvider; model?: string; providerLocked?: boolean } = {}): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    // The list as the whole window holds it, which the tick reads (runServing) beside the rows drawn from accountsOf.
    providerAccounts.value = { ...providerAccounts.value, claude: listed };
    app = createApp({
        render: () =>
            h(PickerAccounts, {
                provider: `claude`,
                harness: `native`,
                model: `a-model`,
                ...props,
                onSelectAccount: (id: string) => picks.push(id),
                onSelectCredential: (pick: TurnPick, named: string | undefined) => credentials.push([pick, named]),
            }),
    });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(element);
    return element;
};

const rows = (element: HTMLElement): HTMLElement[] => [...element.querySelectorAll<HTMLElement>(`#picker-account-list button`)];
const nameOf = (row: HTMLElement): HTMLElement | null => row.querySelector<HTMLElement>(`[data-account-name]`);
const labelOf = (row: HTMLElement): string => nameOf(row)?.textContent?.trim() ?? ``;
const ticked = (element: HTMLElement): string[] =>
    rows(element)
        .filter((row) => row.dataset[`current`] === `true`)
        .map(labelOf);

beforeEach(() => {
    listed = [account(`work`, SEATLESS), account(`personal`, room(40)), account(`spare`, room(70))];
    picks.length = 0;
    credentials.length = 0;
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    endpointProviders.value = [];
    translatorAccounts.value = { codex: [], gemini: [], grok: [], kimi: [] };
});

it(`ticks the account a turn naming none runs on, says the runtime picked it, and never the first one listed`, () => {
    const element = mount();

    expect(ticked(element)).toEqual([`spare@example.com`]);
    const spare = rows(element).find((row) => labelOf(row) === `spare@example.com`)!;
    expect(spare.textContent).toContain(`Auto`);
    // Marked as the app marks a picked row, and only that row: its name marked for the pick's ink, no ground, and no
    // tick at its end to push its meter out of the column.
    expect(rows(element).filter((row) => row.classList.contains(`ui-row-select-on`)).map(labelOf)).toEqual([`spare@example.com`]);
    expect(rows(element).filter((row) => row.getAttribute(`aria-current`) === `true`).map(labelOf)).toEqual([`spare@example.com`]);
    expect(nameOf(spare)?.hasAttribute(`data-select-title`)).toBe(true);
    expect(element.querySelector(`[data-icon="check"]`)).toBeNull();
});

it(`says a lost sign-in in words where the row's description goes, never as an icon after its meter`, () => {
    listed = [account(`personal`, room(40)), account(`lapsed`, { ...room(60), needsReauth: true })];
    const element = mount();
    const lapsed = rows(element).find((row) => labelOf(row) === `lapsed@example.com`)!;

    expect(lapsed.querySelector(`.text-warning`)?.textContent).toContain(`Reconnect needed`);
    // The meter ends every row, so the meters read down one column.
    for (const row of rows(element)) {
        expect(row.lastElementChild?.querySelector(`.tabular-nums`)?.textContent).toMatch(/%$/);
    }
});

it(`draws the accounts that can take a turn first, the spent ones next, the ones a person has to fix last`, () => {
    listed = [
        account(`work`, SEATLESS),
        account(`drained`, SPENT),
        account(`personal`, room(40)),
        account(`unread`),
    ];
    const element = mount();

    expect(rows(element).map(labelOf)).toEqual([`personal@example.com`, `unread@example.com`, `drained@example.com`, `work@example.com`]);
});

it(`dims a row that can take no turn but keeps its reason legible, and says when a spent one reopens`, () => {
    listed = [account(`work`, SEATLESS), account(`drained`, SPENT), account(`personal`, room(40))];
    const element = mount();
    const row = (id: string): HTMLElement => rows(element).find((candidate) => labelOf(candidate) === `${id}@example.com`)!;

    expect(row(`work`).querySelector(`[data-account-name]`)?.className).toContain(`opacity-50`);
    expect(row(`work`).querySelector(`.text-warning`)?.textContent).toContain(`Your organization has disabled Claude subscription access.`);
    expect(row(`work`).querySelector(`.text-warning`)?.className).not.toContain(`opacity-50`);
    expect(row(`drained`).querySelector(`[data-account-name]`)?.className).toContain(`opacity-50`);
    expect(row(`drained`).textContent).toContain(`Allowance used up, reopens`);
    expect(row(`personal`).querySelector(`[data-account-name]`)?.className).not.toContain(`opacity-50`);
    // Dimmed, never disabled: picking one is an attempt on it.
    row(`work`).click();
    expect(picks).toEqual([`work`]);
});

it(`names the model's own pool when only that is spent, so the row never reads as the whole account used up`, () => {
    // The reported case: Fable's weekly slice at 100% while the weekly allowance for every model still had 16% left.
    const sliceSpent: Partial<OauthAccount> = {
        usage: {
            measuredAt: Date.now(),
            groups: [
                {
                    id: `plan`,
                    gates: `all`,
                    windows: [
                        { id: `plan:7d`, periodSeconds: 7 * 86_400, utilization: 84, resetsAt: 1_900_000_000, gates: `all` },
                        {
                            id: `plan:7d:fable`,
                            within: `plan:7d`,
                            periodSeconds: 7 * 86_400,
                            label: `Fable`,
                            utilization: 100,
                            resetsAt: 1_900_000_000,
                            gates: { models: [`Fable`] },
                        },
                    ],
                },
            ],
        },
    };
    listed = [account(`fable`, sliceSpent), account(`drained`, SPENT), account(`personal`, room(40))];
    const element = mount({ model: `claude-fable-5-2` });
    const row = (id: string): HTMLElement => rows(element).find((candidate) => labelOf(candidate) === `${id}@example.com`)!;

    expect(row(`fable`).textContent).toContain(`Fable allowance used up, reopens`);
    // An allowance every model spends is still the account's own.
    expect(row(`drained`).textContent).toContain(`Allowance used up, reopens`);
    expect(row(`drained`).textContent).not.toContain(`Fable`);
});

// The reported row: "radarsu@gmail.com" over "radarsu@gmail.com's Organization", the provider's name for a personal org.
it(`drops an organization that only restates its owner's address, and keeps a team's`, () => {
    listed = [
        account(`solo`, { ...room(40), email: `solo@example.com`, organization: `solo@example.com's Organization` }),
        account(`team`, { ...room(70), email: `team@example.com`, organization: `Acme` }),
    ];
    const element = mount();
    const row = (id: string): HTMLElement => rows(element).find((candidate) => labelOf(candidate) === `${id}@example.com`)!;

    expect(row(`solo`).textContent).not.toContain(`Organization`);
    expect(row(`team`).textContent).toContain(`Acme`);
});

// The reported bug (2026-12-24): a chat held on a spent account opened its picker on another one with room, which nobody
// had picked.
it(`keeps the tick on the account the chat is on, refused or spent, and marks none of the others as picked for it`, () => {
    const refused = mount({ account: `work` });
    expect(ticked(refused)).toEqual([`work@example.com`]);
    expect(refused.textContent).not.toContain(`Auto`);
    app?.unmount();

    listed = [account(`used`, SPENT), account(`spare`, room(70))];
    const spent = mount({ account: `used` });
    expect(ticked(spent)).toEqual([`used@example.com`]);
    const own = rows(spent).find((row) => row.dataset[`current`] === `true`)!;
    expect(own.textContent).toContain(`Allowance used up`);
    // Full ink on its name is what marks a picked row, so this one is not dimmed as the others that can't serve are.
    expect(nameOf(own)?.classList.contains(`opacity-50`)).toBe(false);
    expect(spent.textContent).not.toContain(`Auto`);
});

it(`ticks nothing for an account gone from the list, whose turn the daemon refuses`, () => {
    const element = mount({ account: `disconnected` });

    expect(ticked(element)).toEqual([]);
});

// A vendor's API key filed under the provider is picked as an account is (the owner, 2026-11-05): a row after the
// accounts, saying who bills it. To the daemon it is a provider of its own, so a pick between the two is a provider
// switch onto the same model, under the id the other one lists it by.
describe(`an API key beside the accounts`, () => {
    const KEY = `endpoint/anthropic`;
    beforeEach(() => {
        endpointProviders.value = [{ id: KEY, label: `anthropic`, kind: `endpoint`, beside: `claude` }];
        providerModels.value = {
            ...providerModels.value,
            claude: [{ value: `claude-opus-5`, label: `Claude Opus 5` }],
            [KEY]: [
                { value: `claude-opus-5-20260201`, label: `Claude Opus 5` },
                { value: `claude-sonnet-5-20260201`, label: `Claude Sonnet 5` },
            ],
        };
    });

    it(`lists the key after the accounts with who bills it, and picks it as a switch onto the same model`, () => {
        listed = [account(`personal`, room(40))];
        const element = mount({ model: `claude-opus-5` });

        expect(rows(element).map(labelOf)).toEqual([`personal@example.com`, `API key`]);
        expect(rows(element)[1]?.textContent).toContain(`Billed per token by Anthropic`);
        rows(element)[1]!.click();
        expect(credentials).toEqual([[{ provider: KEY, value: `claude-opus-5-20260201` }, undefined]]);
    });

    it(`on the key, ticks the key and picks an account as the sign-in it belongs to, named`, () => {
        listed = [account(`personal`, room(40)), account(`spare`, room(70))];
        const element = mount({ provider: KEY, model: `claude-opus-5-20260201` });

        expect(ticked(element)).toEqual([`API key`]);
        rows(element).find((row) => labelOf(row) === `spare@example.com`)!.click();
        expect(credentials).toEqual([[{ provider: `claude`, value: `claude-opus-5` }, `spare`]]);
        expect(picks).toEqual([]);
    });

    it(`holds a switch between the key and an account while a turn runs, as any provider switch waits`, () => {
        listed = [account(`personal`, room(40))];
        const element = mount({ providerLocked: true });

        expect(rows(element).find((row) => labelOf(row) === `API key`)?.hasAttribute(`disabled`)).toBe(true);
        expect(rows(element).find((row) => labelOf(row) === `personal@example.com`)?.hasAttribute(`disabled`)).toBe(false);
    });
});

// 2026-11-19 (shinobi-society): two ChatGPT Free sign-ins back from their monthly reset read 100% left under Sol, which only
// the Team account runs, and that one was spent: nothing on screen said why every Sol turn was refused.
describe(`a subscription whose plans differ by model`, () => {
    const FREE = [`gpt-6-luna`, `gpt-6.1-terra`];
    const monthly = (used: number) => ({
        measuredAt: Date.now(),
        groups: [{ id: `plan`, gates: `all` as const, windows: [{ id: `plan:1mo`, periodSeconds: 30 * 86_400, utilization: used, resetsAt: 1_900_000_000, gates: `all` as const }] }],
    });
    beforeEach(() => {
        translatorAccounts.value = {
            codex: [
                { name: `free-a.json`, label: `spam@example.com`, usage: monthly(0), models: FREE },
                { name: `free-b.json`, label: `me@example.com`, usage: monthly(0), models: FREE },
                { name: `team.json`, label: `team@example.com`, usage: monthly(100), models: [`gpt-6.2-sol`, ...FREE] },
            ],
            gemini: [],
            grok: [],
            kimi: [],
        };
    });

    const mountCodex = (model: string): HTMLElement => {
        const element = document.createElement(`div`);
        document.body.append(element);
        app = createApp({
            render: () => [h(PickerStatus, { provider: `codex`, harness: `native`, model }), h(PickerAccounts, { provider: `codex`, harness: `native`, model })],
        });
        app.component(`Icon`, IconStub);
        app.directive(`tooltip`, {});
        app.mount(element);
        return element;
    };
    const routed = (element: HTMLElement): HTMLElement[] => [...element.querySelectorAll<HTMLElement>(`#picker-routed-list > *`)];

    it(`sets the accounts whose plan lacks the model apart, last and quiet, with no meter claiming room for it`, () => {
        const element = mountCodex(`gpt-6.2-sol`);
        const [first, ...rest] = routed(element);

        expect(routed(element).map(labelOf)).toEqual([`team@example.com`, `spam@example.com`, `me@example.com`]);
        expect(first?.textContent).toContain(`Allowance used up, reopens`);
        for (const row of rest) {
            expect(row.textContent).toContain(`not on plan`);
            expect(row.querySelector(`[data-account-name]`)?.className).toContain(`opacity-50`);
            expect(row.querySelector(`.text-warning`)).toBeNull();
        }
        // One account runs Sol: nothing is spread.
        expect(element.textContent).not.toContain(`spread automatically`);
    });

    it(`draws every account as usual for a model all their plans include`, () => {
        const element = mountCodex(`gpt-6-luna`);

        expect(element.textContent).not.toContain(`not on plan`);
        expect(routed(element).map(labelOf).slice(0, 2)).toEqual([`spam@example.com`, `me@example.com`]);
        expect(element.textContent).toContain(`3 accounts, spread automatically`);
    });
});
