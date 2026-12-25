// SETTINGS ▸ MESSAGES ON ITS TWO SIDES: Simple draws the card, the directory switch and whoever is blocked, and says in one
// line each what Advanced holds that waits on the reader, which a press opens; Advanced draws every group.
import type { S2sAttestationRow, S2sContact, S2sDomainClaim, S2sListingView, S2sMe } from "@intentic/sandbox-contract/schemas/s2s";
import type { S2sListedOn } from "@intentic/sandbox-contract/schemas/s2s-listing";
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { IconStub } from "@intentic/ui/testing";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { type App, computed, createApp, h, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import type { MessagesApi } from "../../../models/messages/messagesApi";

jest.doMock(`../../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({ active: computed(() => ({ id: `s1`, name: `ada`, tier: `owner` })), activeSandboxId: ref(`s1`), reachable: ref(true) }),
}));

const { default: SandboxMessages } = await import("./SandboxMessages.vue");
const { MESSAGES_API } = await import("../../../models/messages/messagesApi");
const { queryClient } = await import("../../../lib/queryPersistence");
const { storedDetail } = await import("../../../parts/sandbox/detailLevel");

const claim = (domain: string, verified: boolean): S2sDomainClaim => ({ domain, verified, record: { name: `_intentic.${domain}`, value: `v=isk1` }, claimedAt: 1 });
const me = (domains: readonly S2sDomainClaim[]): S2sMe => ({
    document: {
        v: 1,
        sandbox: `sbx-ada`,
        name: `Ada's translations`,
        host: `ada.intentic.app`,
        domains: domains.filter((each) => each.verified).map((each) => each.domain),
        keys: { ed25519: `k`, mldsa65: `k`, x25519: `k`, mlkem768: `k` },
        fingerprint: `isk1:${`a`.repeat(52)}`,
        protocols: [`s2s/1`],
        issuedAt: 1,
        sig: { ed25519: `s`, mldsa65: `s` },
    },
    domains: [...domains],
    recovery: false,
    previousKeys: 0,
});
const vouch = (id: string, published: boolean): S2sAttestationRow => ({ id, attestation: { v: 1, type: `badge-${id}` }, acceptedAt: 1, verified: published, published });
const LISTED: S2sListingView = {
    listing: { listed: true, description: `Translations.`, keywords: [`polish`], languages: [`en`], offers: [`message`] },
    card: null,
    directory: { state: `listed` },
};

interface World {
    readonly domains?: readonly S2sDomainClaim[];
    readonly vouches?: readonly S2sAttestationRow[];
    readonly platforms?: readonly S2sListedOn[];
    readonly contacts?: readonly S2sContact[];
}

// A press lands on its card by scrolling the pane there, which jsdom has no way to do.
Element.prototype.scrollTo = jest.fn();

let app: App | undefined;
const mount = async ({ domains = [], vouches = [], platforms = [], contacts = [] }: World, hash = ``): Promise<void> => {
    const api = unstubbed<MessagesApi>(`messages`, {
        me: async () => me(domains),
        listing: async () => LISTED,
        listingPlatforms: async () => ({ home: { platformId: `s1` }, platforms: [...platforms] }),
        attestations: async () => ({ attestations: [...vouches] }),
        contacts: async () => ({ contacts: [...contacts] }),
    });
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] });
    await router.push(`/s/s1/settings/messages${hash}`);
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(SandboxMessages) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
    app.use(router);
    app.use(VueQueryPlugin, { queryClient });
    app.provide(MESSAGES_API, api);
    app.mount(el);
    await waitFor(() => expect(document.body.querySelector(`[data-listing-switch]`)).not.toBeNull());
};
const stored = () => {
    const holder = createApp({ render: () => null });
    return holder.runWithContext(() => storedDetail(`page:messages`).level);
};
const has = (selector: string): boolean => document.body.querySelector(selector) !== null;
const GROUPS = [`[data-domains]`, `[data-attestations]`, `[data-security]`, `[data-profile-field="keywords"]`, `[data-profile-field="offers"]`];
const owed = (): string[] => [...document.body.querySelectorAll<HTMLElement>(`[data-owed]`)].map((row) => row.dataset[`owed`] ?? ``);

beforeEach(() => {
    stored().value = `simple`;
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    queryClient.clear();
});

it(`draws the card, the switch and nothing technical on Simple, with nothing owed and nobody blocked`, async () => {
    await mount({ domains: [claim(`ada.example`, true)], vouches: [vouch(`a`, true)], platforms: [{ platform: `https://api.example.org`, addedAt: 1, state: `listed` }] });
    await waitFor(() => expect(has(`[data-profile-field="description"]`)).toBe(true));
    expect(GROUPS.filter(has)).toEqual([]);
    expect([has(`[data-messages-owed]`), has(`[data-blocked]`), has(`[data-listed-on]`)]).toEqual([false, false, false]);
});

it(`says on Simple what waits on the reader, and a press opens Advanced, kept as its switch keeps it`, async () => {
    await mount({ domains: [claim(`ada.example`, true), claim(`new.example`, false)], vouches: [vouch(`a`, true), vouch(`b`, false)] });
    await waitFor(() => expect(owed()).toEqual([`domain:new.example`, `vouch:b`]));
    document.body.querySelector<HTMLElement>(`[data-owed="domain:new.example"] button`)?.click();
    await waitFor(() => expect(GROUPS.filter((group) => !has(group))).toEqual([]));
    expect(owed()).toEqual([]);
    expect(stored().value).toBe(`advanced`);
});

it(`keeps a platform that failed on Simple, and leaves the ones that work to Advanced`, async () => {
    await mount({
        platforms: [
            { platform: `https://api.example.org`, addedAt: 1, state: `listed` },
            { platform: `https://directory.example.net`, addedAt: 2, state: `failed`, error: `refused` },
        ],
    });
    await waitFor(() => expect(has(`[data-listed-on="https://directory.example.net"]`)).toBe(true));
    expect(document.body.querySelectorAll(`[data-listed-on]`)).toHaveLength(1);
});

it(`opens Advanced for a visit that lands on one of its cards, without storing it`, async () => {
    await mount({}, `#setting-messages-security`);
    await waitFor(() => expect(has(`[data-security]`)).toBe(true));
    expect(stored().value).toBe(`simple`);
});
