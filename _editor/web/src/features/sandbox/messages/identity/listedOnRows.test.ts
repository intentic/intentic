// THE OTHER PLATFORMS UNDER THE DIRECTORY SWITCH in Settings ▸ Messages: each platform the sandbox is listed on by name,
// with where its card stands and Remove; and, where this app's platform is not the sandbox's home and has not pinned it,
// List here, which asks the sandbox for its consent and hands it to the platform, and says a refusal where it was pressed.
import type { SandboxSummary } from "@intentic/api-contract";
import type { S2sListingView } from "@intentic/sandbox-contract/schemas/s2s";
import type { S2sListingConsent, S2sListingPlatforms } from "@intentic/sandbox-contract/schemas/s2s-listing";
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { IconStub } from "@intentic/ui/testing";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { type App, computed, createApp, h, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { activeSandboxScope, SANDBOX_SCOPE, type SandboxScope } from "../../../../client/sandbox/scope/useSandboxScope";
import { SandboxHttpError } from "../../../../client/sandbox/sandboxHttpError";
import { signalConnection } from "../../../../client/sandbox/useSandbox";
import { queryClient } from "../../../../lib/queryPersistence";
import { PIN_IDENTITY } from "../../../../models/messages/listedOn";
import { MESSAGES_API, type MessagesApi } from "../../../../models/messages/messagesApi";
import { sandboxSummary } from "../../../../testing/sandboxSummary";
import DirectoryListing from "./DirectoryListing.vue";

// The sandbox the page stands in, pinned here once the platform has taken its consent.
const pinned = ref(false);
const pinIdentity = jest.fn(async (input: { sandboxId: string }): Promise<SandboxSummary> => {
    pinned.value = true;
    return sandboxSummary({ id: input.sandboxId, identityPinned: true });
});
const scope: SandboxScope = {
    ...activeSandboxScope,
    id: ref(`s1`),
    summary: computed(() => sandboxSummary({ id: `s1`, identityPinned: pinned.value })),
};

const HERE = `https://api.intentic.dev`;
const LISTED: S2sListingView = {
    listing: { listed: true, description: `Translations.`, keywords: [], languages: [], offers: [`message`] },
    card: null,
    directory: { state: `listed` },
};
const FINGERPRINT = `isk2:${`a`.repeat(52)}`;
const CONSENT: S2sListingConsent = {
    identity: {
        v: 2,
        sandbox: `sbx-ada`,
        name: `Ada`,
        host: `ada.example.org`,
        domains: [],
        keys: { hsig: `k`, hkem: `k` },
        fingerprint: FINGERPRINT,
        protocols: [`s2s/2`],
        issuedAt: 1,
        sig: { hsig: `s` },
    },
    consent: {
        v: 1,
        type: `listing`,
        act: `consent`,
        sandbox: `sbx-ada`,
        fingerprint: FINGERPRINT,
        platform: HERE,
        issuedAt: 1,
        validUntil: 2,
        sig: { hsig: `s` },
    },
};

// The sandbox as the page reaches it: the platforms it is listed on now, each consent asked of it (adding that platform,
// unless `refuse` says why not) and each platform removed.
const daemon = (start: S2sListingPlatforms, refuse?: Error) => {
    let now = start;
    const asked: string[] = [];
    const removed: string[] = [];
    const api = unstubbed<MessagesApi>(`messages`, {
        listing: async () => LISTED,
        listingPlatforms: async () => now,
        listingConsent: async (platform) => {
            asked.push(platform);
            if (refuse !== undefined) {
                throw refuse;
            }
            now = { ...now, platforms: [...now.platforms, { platform, addedAt: 2, state: `announcing` }] };
            return CONSENT;
        },
        removeListingPlatform: async (host) => {
            removed.push(host);
            now = { ...now, platforms: now.platforms.map((entry) => (new URL(entry.platform).host === host ? { ...entry, state: `withdrawing` } : entry)) };
            return now;
        },
    });
    return { api, asked, removed };
};

let app: App | undefined;
const apiUrl = window.env.api.url;
const mount = async (api: MessagesApi): Promise<void> => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] });
    await router.push(`/s/s1/settings/messages`);
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(DirectoryListing) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
    app.use(router);
    app.use(VueQueryPlugin, { queryClient });
    app.provide(MESSAGES_API, api);
    app.provide(SANDBOX_SCOPE, scope);
    app.provide(PIN_IDENTITY, pinIdentity);
    app.mount(el);
};
const shown = (): string => document.body.textContent ?? ``;
const field = (selector: string): HTMLElement => {
    const found = document.body.querySelector<HTMLElement>(selector);
    if (found === null) {
        throw new Error(`nothing matches ${selector}; shown: ${shown()}`);
    }
    return found;
};

beforeEach(() => {
    // This app's own platform, as a deployed build names its api.
    window.env.api.url = HERE;
    // The daemon's stream is live, so the page reads it.
    signalConnection({ kind: `frame`, at: Date.now() });
    pinned.value = false;
    pinIdentity.mockClear();
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    queryClient.clear();
    window.env.api.url = apiUrl;
});

describe(`the other platforms a sandbox is listed on`, () => {
    it(`names each with where its card stands and what went wrong, and removes one at the press`, async () => {
        const { api, removed } = daemon({
            home: { platformId: `s1` },
            platforms: [
                { platform: `https://api.example.org`, addedAt: 1, state: `listed` },
                { platform: `https://directory.example.net`, addedAt: 2, state: `failed`, error: `no row is pinned to this identity` },
            ],
        });
        await mount(api);
        await waitFor(() => expect(document.body.querySelectorAll(`[data-listed-on]`)).toHaveLength(2));
        expect(field(`[data-listed-on="https://api.example.org"]`).textContent).toContain(`example.org`);
        expect(field(`[data-listed-on="https://api.example.org"] [data-listed-on-badge]`).textContent?.trim()).toBe(`Listed`);
        expect(field(`[data-listed-on="https://directory.example.net"]`).textContent).toContain(`no row is pinned to this identity`);
        // This app's platform is the home: nothing to list here.
        expect(document.body.querySelector(`[data-list-here]`)).toBeNull();

        field(`[data-listed-on="https://api.example.org"] [data-listed-on-remove]`).click();
        await waitFor(() => expect(removed).toEqual([`api.example.org`]));
        await waitFor(() => expect(field(`[data-listed-on="https://api.example.org"]`).getAttribute(`data-listed-on-state`)).toBe(`withdrawing`));
        expect(field(`[data-listed-on="https://api.example.org"] [data-listed-on-badge]`).textContent?.trim()).toBe(`Being removed`);
    });

    it(`lists a sandbox homed elsewhere here at the press: its consent handed to this platform, which pins it`, async () => {
        const { api, asked } = daemon({ home: { platformId: `row-at-home` }, platforms: [] });
        await mount(api);
        await waitFor(() => expect(document.body.querySelector(`[data-list-here]`)).not.toBeNull());
        expect(field(`[data-list-here]`).textContent).toContain(`intentic.dev`);
        expect(field(`[data-list-here]`).textContent).toContain(`Not in this app's directory`);

        field(`[data-list-here-press]`).click();
        await waitFor(() => expect(pinIdentity.mock.calls).toEqual([[{ sandboxId: `s1`, ...CONSENT }]]));
        expect(asked).toEqual([HERE]);
        // Pinned and on the sandbox's list: the row is an ordinary one now, its card on its way.
        await waitFor(() => expect(document.body.querySelector(`[data-list-here]`)).toBeNull());
        expect(field(`[data-listed-on="${HERE}"]`).getAttribute(`data-listed-on-state`)).toBe(`announcing`);
    });

    it(`says the sandbox's refusal where List here was pressed, and keeps the press`, async () => {
        const { api } = daemon({ home: {}, platforms: [] }, new SandboxHttpError(409, `That platform is this sandbox's home.`));
        await mount(api);
        await waitFor(() => expect(document.body.querySelector(`[data-list-here-press]`)).not.toBeNull());
        field(`[data-list-here-press]`).click();
        await waitFor(() => expect(shown()).toContain(`Couldn't list it on intentic.dev`));
        expect(shown()).toContain(`That platform is this sandbox's home.`);
        expect(pinIdentity).not.toHaveBeenCalled();
        expect(document.body.querySelector(`[data-list-here-press]`)).not.toBeNull();
    });
});
