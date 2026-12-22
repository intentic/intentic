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
    it(`leads with the face, the name and the address a contact adds, an own domain before the host, then the card's words`, async () => {
        await mount(ProfileCard, { document: DOCUMENT }, daemon(UNLISTED).api);
        await waitFor(() => expect(document.body.querySelector(`[data-profile-field="keywords"]`)).not.toBeNull());
        expect(field(`[data-profile-hero]`).textContent).toContain(`Ada's translations`);
        expect(field(`[data-profile-address]`).textContent).toBe(`translate.ada.example`);
        expect(field(`[data-profile-field="description"]`).textContent).toContain(`Add a description`);
        expect(field(`[data-profile-field="keywords"]`).textContent).toContain(`translation, polish`);
        expect(field(`[data-profile-field="languages"]`).textContent).toContain(`English`);
        expect(field(`[data-profile-field="offers"]`).textContent).toContain(`Send messages`);
        // Nothing technical leads it: no fingerprint, no key.
        expect(document.body.querySelector(`[data-fingerprint]`)).toBeNull();
    });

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

    it(`reads language codes back as names while they are typed, and holds Save saying why one cannot be saved`, async () => {
        await mount(ProfileCard, { document: DOCUMENT }, daemon(UNLISTED).api);
        await waitFor(() => expect(document.body.querySelector(`[data-profile-field="languages"] [data-profile-value]`)).not.toBeNull());
        await press(`[data-profile-field="languages"] [data-profile-value]`);
        await waitFor(() => expect(document.body.querySelector(`[data-profile-editor] input`)).not.toBeNull());

        await type(`[data-profile-editor] input`, `en, pl`);
        expect(field(`[data-profile-languages-read]`).textContent).toBe(`English, Polish`);
        await type(`[data-profile-editor] input`, `English`);
        expect(field(`[data-profile-problem]`).textContent).toBe(`Languages are up to 8 tags such as en or pt-BR, separated by commas.`);
        expect(field<HTMLButtonElement>(`[data-profile-save]`).disabled).toBe(true);
    });

    it(`ticks what a stranger may do, each grant saying what it reaches, and saves the offers in the contract's order`, async () => {
        const { api, saved } = daemon(UNLISTED);
        await mount(ProfileCard, { document: DOCUMENT }, api);
        await waitFor(() => expect(document.body.querySelector(`[data-profile-field="offers"] [data-profile-value]`)).not.toBeNull());
        await press(`[data-profile-field="offers"] [data-profile-value]`);
        await waitFor(() => expect(document.body.querySelector(`[data-profile-offer="task"]`)).not.toBeNull());
        expect(field(`[data-profile-offer="task"]`).textContent).toContain(`Spends allowance`);
        await press(`[data-profile-offer="task"]`);
        await press(`[data-profile-save]`);
        await waitFor(() => expect(saved).toHaveLength(1));
        expect(saved[0]?.offers).toEqual([`message`, `task`]);
    });

    const PERSONAL = `[data-profile-personal] input`;
    const markable: S2sListingView = { ...UNLISTED, listing: { ...UNLISTED.listing, personal: false } };

    it(`marks the sandbox as one person's own at the press, says where that shows it, and takes the mark off again`, async () => {
        const { api, saved } = daemon(markable);
        await mount(ProfileCard, { document: DOCUMENT }, api);
        await waitFor(() => expect(document.body.querySelector(PERSONAL)).not.toBeNull());
        expect(field(`[data-profile-personal]`).textContent).toContain(`under Projects and services`);

        await press(PERSONAL);
        await waitFor(() => expect(field(`[data-profile-personal]`).textContent).toContain(`under People`));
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

    it(`says what being unlisted means, and lists the sandbox at the press keeping its words`, async () => {
        const { api, saved } = daemon(UNLISTED);
        await mount(DirectoryListing, {}, api);
        await waitFor(() => expect(field(`[data-listing-switch]`).getAttribute(`data-listing-state`)).toBe(`off`));
        expect(shown()).toContain(`Only those who have its address can ask to connect.`);
        // Off is what the switch says: no badge repeats it.
        expect(document.body.querySelector(`[data-listing-badge]`)).toBeNull();

        await press(`[data-listing-switch] input`);
        await waitFor(() => expect(saved).toHaveLength(1));
        expect(saved[0]).toEqual({ ...UNLISTED.listing, listed: true });
        await waitFor(() => expect(field(`[data-listing-switch]`).getAttribute(`data-listing-state`)).toBe(`announcing`));
        expect(field(`[data-listing-badge]`).textContent?.trim()).toBe(`Being announced`);
        // Listed with no description: the page says so, and where to write one.
        expect(field(`[data-listing-wordless]`).textContent).toContain(`Add one under Public card`);
    });

    it(`badges a refused announce and says what the directory was told, apart from the sentence`, async () => {
        const failed: S2sListingView = {
            listing: { ...UNLISTED.listing, listed: true, description: `Translations.` },
            card: null,
            directory: { state: `failed`, error: `the directory refused the card` },
        };
        await mount(DirectoryListing, {}, daemon(failed).api);
        await waitFor(() => expect(field(`[data-listing-switch]`).getAttribute(`data-listing-state`)).toBe(`failed`));
        expect(field(`[data-listing-badge]`).textContent?.trim()).toBe(`Failed`);
        expect(shown()).toContain(`The last announcement didn't land. It is tried again by itself.`);
        expect(field(`[data-listing-problem]`).textContent).toBe(`the directory refused the card`);
        expect(document.body.querySelector(`[data-listing-wordless]`)).toBeNull();
    });
});
