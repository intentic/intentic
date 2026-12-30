// THE PROFILE AND THE DIRECTORY SWITCH in Settings ▸ Messages: the profile reads this sandbox's face, name, address and
// card words where they are written, each word changed in a panel off its value and saved on its own as the saved listing
// with only that field changed; the switch lists it at the press, keeping the words, and says where the listing stands.
import type { S2sListingInput, S2sListingView, SandboxIdentity } from "@intentic/sandbox-contract/schemas/s2s";
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { IconStub } from "@intentic/ui/testing";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { type App, type Component, computed, createApp, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import type { MessagesApi } from "../../../../models/messages/messagesApi";

jest.doMock(`../../../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({ active: computed(() => ({ id: `s1`, name: `ada`, tier: `owner` })), activeSandboxId: ref(`s1`), reachable: ref(true) }),
}));

const { default: ProfileCard } = await import("./ProfileCard.vue");
const { default: DirectoryListing } = await import("./DirectoryListing.vue");
const { MESSAGES_API } = await import("../../../../models/messages/messagesApi");
const { queryClient } = await import("../../../../lib/queryPersistence");

const DOCUMENT: SandboxIdentity = {
    v: 1,
    sandbox: `sbx-ada`,
    name: `Ada's translations`,
    host: `ada.intentic.app`,
    domains: [`translate.ada.example`],
    keys: { ed25519: `k`, mldsa65: `k`, x25519: `k`, mlkem768: `k` },
    fingerprint: `isk1:${`a`.repeat(52)}`,
    protocols: [`s2s/1`],
    issuedAt: 1,
    sig: { ed25519: `s`, mldsa65: `s` },
};

const UNLISTED: S2sListingView = {
    listing: { listed: false, description: ``, keywords: [`translation`, `polish`], languages: [`en`], offers: [`message`] },
    card: null,
    directory: { state: `off` },
};

// The daemon as the page reaches it: the view it answers now, and every listing it was handed to save, each answered as
// `answer` says (by default, saved as sent and announcing while listed).
const daemon = (start: S2sListingView, answer?: (saved: S2sListingInput) => S2sListingView) => {
    let now = start;
    const saved: S2sListingInput[] = [];
    const api = unstubbed<MessagesApi>(`messages`, {
        listing: async () => now,
        listingPlatforms: async () => ({ home: { platformId: `s1` }, platforms: [] }),
        saveListing: async (listing) => {
            saved.push(listing);
            now = answer?.(listing) ?? { listing: { ...now.listing, ...listing }, card: null, directory: { state: listing.listed === true ? `announcing` : `off` } };
            return now;
        },
    });
    return { api, saved };
};

let app: App | undefined;
const mount = async (part: Component, props: Record<string, unknown>, api: MessagesApi): Promise<void> => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] });
    await router.push(`/s/s1/settings/messages`);
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(part, props) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
    app.use(router);
    app.use(VueQueryPlugin, { queryClient });
    app.provide(MESSAGES_API, api);
    app.mount(el);
};
const shown = (): string => document.body.textContent ?? ``;
const field = <E extends HTMLElement>(selector: string): E => {
    const found = document.body.querySelector<E>(selector);
    if (found === null) {
        throw new Error(`nothing matches ${selector}; shown: ${shown()}`);
    }
    return found;
};
const type = async (selector: string, value: string): Promise<void> => {
    const input = field<HTMLInputElement | HTMLTextAreaElement>(selector);
    input.value = value;
    input.dispatchEvent(new Event(`input`));
    await nextTick();
};
// A press on a value: given a size first, since a panel closes at once off an anchor with nothing to point at.
const press = async (selector: string): Promise<void> => {
    const target = field<HTMLElement>(selector);
    target.getBoundingClientRect = () => DOMRect.fromRect({ x: 100, y: 100, width: 240, height: 24 });
    target.click();
    await nextTick();
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    queryClient.clear();
});

describe(`the profile`, () => {
    it(`changes one word where it is read and saves only that, listed or not`, async () => {
        const { api, saved } = daemon(UNLISTED);
        await mount(ProfileCard, { document: DOCUMENT }, api);
        await waitFor(() => expect(document.body.querySelector(`[data-profile-field="description"] [data-profile-value]`)).not.toBeNull());
        await press(`[data-profile-field="description"] [data-profile-value]`);
        await waitFor(() => expect(document.body.querySelector(`[data-profile-editor] textarea`)).not.toBeNull());
        // Nothing to save until something changed.
        expect(field<HTMLButtonElement>(`[data-profile-save]`).disabled).toBe(true);

        await type(`[data-profile-editor] textarea`, `Translations between English and Polish.`);
        await press(`[data-profile-save]`);
        await waitFor(() => expect(saved).toHaveLength(1));
        expect(saved[0]).toEqual({ ...UNLISTED.listing, description: `Translations between English and Polish.` });
        await waitFor(() => expect(document.body.querySelector(`[data-profile-editor]`)).toBeNull());
        expect(field(`[data-profile-field="description"]`).textContent).toContain(`Translations between English and Polish.`);
    });

    const PERSONAL = `[data-profile-personal] input`;
    const markable: S2sListingView = { ...UNLISTED, listing: { ...UNLISTED.listing, personal: false } };

    it(`marks the sandbox as one person's own at the press, and takes the mark off again`, async () => {
        const { api, saved } = daemon(markable);
        await mount(ProfileCard, { document: DOCUMENT }, api);
        await waitFor(() => expect(document.body.querySelector(PERSONAL)).not.toBeNull());
        await press(PERSONAL);
        await waitFor(() => expect(saved).toHaveLength(1));
        await waitFor(() => expect(field<HTMLInputElement>(PERSONAL).disabled).toBe(false));
        await press(PERSONAL);
        await waitFor(() => expect(saved).toHaveLength(2));
        // The whole listing each time, with nothing else changed.
        expect(saved).toEqual([
            { ...markable.listing, personal: true },
            { ...markable.listing, personal: false },
        ]);
    });

    it(`says why the mark did not land, under it`, async () => {
        const { api } = daemon(markable, () => {
            throw new Error(`refused here`);
        });
        await mount(ProfileCard, { document: DOCUMENT }, api);
        await waitFor(() => expect(document.body.querySelector(PERSONAL)).not.toBeNull());
        await press(PERSONAL);
        await waitFor(() => expect(shown()).toContain(`refused here`));
        expect(field<HTMLInputElement>(PERSONAL).checked).toBe(false);
    });

    it(`offers no mark on a daemon that keeps none`, async () => {
        await mount(ProfileCard, { document: DOCUMENT }, daemon(UNLISTED).api);
        await waitFor(() => expect(document.body.querySelector(`[data-profile-field="offers"]`)).not.toBeNull());
        expect(document.body.querySelector(`[data-profile-personal]`)).toBeNull();
    });
});

it(`says a refused save in the section that made it, and not in the other one that shares the listing`, async () => {
    const { api } = daemon({ ...UNLISTED, listing: { ...UNLISTED.listing, personal: false } }, (saved) => {
        throw new Error(saved.listed === true ? `switch refused` : `mark refused`);
    });
    await mount({ render: () => [h(ProfileCard, { document: DOCUMENT }), h(DirectoryListing)] }, {}, api);
    const said = () => [`[data-profile]`, `[data-listing]`].map((section) => /(?:switch|mark) refused/u.exec(field(section).textContent ?? ``)?.[0]);
    await waitFor(() => expect(document.body.querySelector(`[data-listing-switch] input`)).not.toBeNull());
    await press(`[data-listing-switch] input`);
    await waitFor(() => expect(said()).toEqual([undefined, `switch refused`]));
    // Opening a field puts away the profile's own refusal, not the switch's.
    await press(`[data-profile-field="description"] [data-profile-value]`);
    await waitFor(() => expect(document.body.querySelector(`[data-profile-editor]`)).not.toBeNull());
    expect(said()).toEqual([undefined, `switch refused`]);
    await press(`[data-profile-personal] input`);
    await waitFor(() => expect(shown()).toContain(`mark refused`));
    expect(field(`[data-listing]`).textContent).not.toContain(`refused`);
});

describe(`the directory switch`, () => {
    it(`keeps an in-flight switch on and locked when the reader reopens the page`, async () => {
        const saving = Promise.withResolvers<S2sListingView>();
        const api = unstubbed<MessagesApi>(`messages`, {
            listing: async () => UNLISTED,
            listingPlatforms: async () => ({ home: { platformId: `s1` }, platforms: [] }),
            saveListing: () => saving.promise,
        });
        await mount(DirectoryListing, {}, api);
        const selector = `[data-listing-switch] input`;
        await waitFor(() => expect(document.body.querySelector(selector)).not.toBeNull());
        await press(selector);
        app?.unmount();
        await mount(DirectoryListing, {}, api);
        await waitFor(() => expect(field<HTMLInputElement>(selector).disabled).toBe(true));
        expect(field<HTMLInputElement>(selector).checked).toBe(true);
        saving.resolve({ ...UNLISTED, listing: { ...UNLISTED.listing, listed: true } });
        await waitFor(() => expect(field<HTMLInputElement>(selector).disabled).toBe(false));
        expect(field<HTMLInputElement>(selector).checked).toBe(true);
    });

    it(`lists the sandbox at the press keeping its words`, async () => {
        const { api, saved } = daemon(UNLISTED);
        await mount(DirectoryListing, {}, api);
        await waitFor(() => expect(field(`[data-listing-switch]`).getAttribute(`data-listing-state`)).toBe(`off`));

        await press(`[data-listing-switch] input`);
        await waitFor(() => expect(saved).toHaveLength(1));
        expect(saved[0]).toEqual({ ...UNLISTED.listing, listed: true });
        await waitFor(() => expect(field(`[data-listing-switch]`).getAttribute(`data-listing-state`)).toBe(`announcing`));
    });
});
