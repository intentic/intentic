// The picker's account list as a reader meets it: which row is ticked, and what a pick between a sign-in and its
// vendor's API key asks for.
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
    subscriptionOnly: () => false,
}));
// A sandbox new enough to judge its own accounts, which is every one this list is drawn for.
jest.doMock("../../../models/providers/accountsOutdated", () => ({ accountsOutdated: computed(() => false) }));
const { default: PickerAccounts } = await import("./PickerAccounts.vue");
const { endpointProviders, providerModels } = await import("../../../models/providers/providerCatalog");
const { providerAccounts } = await import("../../../models/providers/providerAccounts");

// An account as the daemon lists it: the facts the one rule judges (a seat mark, a reading), never a verdict.
const account = (id: string, facts: Partial<OauthAccount> = {}): OauthAccount => ({ id, label: `${id}@example.com`, connectedAt: 0, ...facts });

const room = (left: number): Partial<OauthAccount> => ({
    usage: {
        measuredAt: Date.now(),
        groups: [{ id: `plan`, gates: `all`, windows: [{ id: `plan:7d`, periodSeconds: 7 * 86_400, utilization: 100 - left, gates: `all` }] }],
    },
});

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
const labelOf = (row: HTMLElement): string => row.querySelector(`[data-account-name]`)?.textContent?.trim() ?? ``;
const ticked = (element: HTMLElement): string[] =>
    rows(element)
        .filter((row) => row.dataset[`current`] === `true`)
        .map(labelOf);

beforeEach(() => {
    picks.length = 0;
    credentials.length = 0;
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    endpointProviders.value = [];
});

// The reported bugs: an org-disabled account listed first was ticked while the turn ran on another; and a chat held on a
// spent account opened its picker on one with room, which nobody had picked (2026-12-24).
it.each([
    [`the account a turn naming none runs on, never the first listed`, undefined, [`spare@example.com`], true],
    [`the chat's own account, refused`, `work`, [`work@example.com`], false],
    [`the chat's own account, spent`, `used`, [`used@example.com`], false],
    [`nothing for an account gone from the list, whose turn the daemon refuses`, `disconnected`, [], false],
])(`ticks %s`, (_name, on, marked, auto) => {
    listed = [account(`work`, { seatRefusal: `Your organization has disabled access.` }), account(`used`, room(0)), account(`spare`, room(70))];
    const element = mount(on === undefined ? {} : { account: on });
    expect(ticked(element)).toEqual(marked);
    expect(element.textContent?.includes(`Auto`)).toBe(auto);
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
