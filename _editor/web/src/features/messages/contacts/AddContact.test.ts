// FINDING SOMEONE IN THE DIRECTORY from the add-contact pane: as it opens, the directory's most recently listed sandboxes,
// headed for a maintainer whose sandbox is not listed by the switch that lists it; words that are no address search the
// directory once the typing stops, each card shown with what it says, whether its own address confirmed it (and why
// not), its trust hints and the contact it already is; Add puts the card's address in the field, which opens the same
// request a typed address opens, and sends nothing by itself.
import type { S2sDirectoryResults, S2sListingInput, S2sListingView } from "@intentic/sandbox-contract/schemas/s2s";
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { IconStub } from "@intentic/ui/testing";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { type App, computed, createApp, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { directoryHit } from "../../../models/messages/directory.testing";
import type { MessagesApi, S2sContactAddInput, S2sDirectorySearch } from "../../../models/messages/messagesApi";

jest.doMock(`../../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({
        active: computed(() => ({ id: `s1`, name: `here`, tier: `owner` })),
        activeSandboxId: ref(`s1`),
        // Read by the endpoint the daemon calls resolve through (client/endpoint/useEndpoint.ts), which the pane imports.
        daemonUrl: ref(`https://s1.intentic.app`),
        reachable: ref(true),
        sandboxes: ref([]),
    }),
}));

const { default: AddContact } = await import("./AddContact.vue");
const { MESSAGES_API } = await import("../../../models/messages/messagesApi");
const { queryClient } = await import("../../../lib/queryPersistence");
const { page, readRoutesOf, toInside } = await import("../../../lib/routes/links");
const { S2S_LISTING } = await import("../../../lib/queryKeys");

const RESULTS: S2sDirectoryResults = {
    hits: [
        directoryHit({ ownDomain: true, vouches: 3, trustedVouches: 1 }, { name: `Ada's translations`, address: `ada.example` }),
        directoryHit(
            { confirmed: false, problem: `bob.intentic.app did not answer: it may be asleep` },
            { name: `Bob's ledger`, address: `bob.intentic.app`, description: `Bookkeeping.`, keywords: [`invoices`], languages: [`de`] },
        ),
        directoryHit({ contact: { id: `c-cy`, state: `accepted` } }, { name: `Cy`, address: `cy.intentic.app` }),
    ],
    dropped: 1,
};

const UNLISTED: S2sListingView = {
    listing: { listed: false, description: ``, keywords: [], languages: [`en`], offers: [`message`] },
    card: null,
    directory: { state: `off` },
};

// The daemon as the pane reaches it: the directory answering every search with `results`, and this sandbox's listing as
// `listing` says, saved as sent and announcing while listed.
const fake = (results: S2sDirectoryResults = RESULTS, listing: S2sListingView = UNLISTED) => {
    const searched: S2sDirectorySearch[] = [];
    const requested: S2sContactAddInput[] = [];
    const saved: S2sListingInput[] = [];
    const reads = { listing: 0 };
    let now = listing;
    const api = unstubbed<MessagesApi>(`messages`, {
        contacts: async () => ({ contacts: [] }),
        directory: async (search) => {
            searched.push(search);
            return results;
        },
        addContact: async (add) => {
            requested.push(add);
            throw new Error(`not in this suite`);
        },
        listing: async () => {
            reads.listing += 1;
            return now;
        },
        saveListing: async (write) => {
            saved.push(write);
            now = { listing: { ...now.listing, ...write }, card: null, directory: { state: write.listed === true ? `announcing` : `off` } };
            return now;
        },
    });
    return { api, searched, requested, saved, reads };
};

let app: App | undefined;
const mount = async (api: MessagesApi, manages = true): Promise<void> => {
    // Inside sandbox s1, as the shell's route table marks a page there, so a link the pane writes stays in it.
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: `/s/:sandbox/:rest(.*)*`, meta: { frame: `inside` }, component: { render: () => null } }],
    });
    readRoutesOf(router);
    await router.push(toInside(`s1`, page.messages(undefined, { query: { add: `1` } })));
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(AddContact, { manages }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
    app.use(router);
    app.use(VueQueryPlugin, { queryClient });
    app.provide(MESSAGES_API, api);
    app.mount(el);
};
const search = async (words: string): Promise<void> => {
    const input = document.body.querySelector<HTMLInputElement>(`[data-add-search] input, input[data-add-search]`);
    if (input === null) {
        throw new Error(`no search field: ${document.body.innerHTML.slice(0, 400)}`);
    }
    input.value = words;
    input.dispatchEvent(new Event(`input`));
    await nextTick();
};
const hit = (address: string): HTMLElement => {
    const row = document.body.querySelector<HTMLElement>(`[data-directory-hit="${address}"]`);
    if (row === null) {
        throw new Error(`no hit at ${address}: ${document.body.textContent}`);
    }
    return row;
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    queryClient.clear();
});

it(`searches the directory for words that are no address and shows each card with its checks and trust hints`, async () => {
    const { api, searched } = fake();
    await mount(api);
    await search(`translation`);
    await waitFor(() => expect(document.body.querySelector(`[data-directory="search"] [data-directory-hit]`)).not.toBeNull());
    expect(searched).toEqual([{}, { q: `translation` }]);

    const ada = hit(`ada.example`);
    expect(ada.getAttribute(`data-confirmed`)).toBe(`true`);
    expect(ada.textContent).toContain(`Ada's translations`);
    // Checked is the normal case and says nothing; an own domain is a check beside the address.
    expect(ada.textContent).not.toContain(`Unconfirmed`);
    expect(ada.querySelector(`[data-directory-problem]`)).toBeNull();
    expect(ada.querySelector(`[data-own-domain]`)?.getAttribute(`aria-label`)).toBe(`Own domain`);
    expect(ada.textContent).toContain(`Translations between English and Polish.`);
    expect([...ada.querySelectorAll(`[data-card-keyword]`)].map((each) => each.textContent)).toEqual([`translation`, `polish`]);
    expect([...ada.querySelectorAll(`[data-card-language]`)].map((each) => each.getAttribute(`data-card-language`))).toEqual([`en`, `pl`]);
    expect(ada.textContent).toContain(`Vouched for 3 times · 1 by issuers you trust`);

    // A card its address did not confirm is still shown, marked, with the daemon's reason less the address shown above it.
    const bob = hit(`bob.intentic.app`);
    expect(bob.getAttribute(`data-confirmed`)).toBe(`false`);
    expect(bob.querySelector(`[data-directory-problem]`)?.textContent).toContain(`Unconfirmed`);
    expect(bob.querySelector(`[data-directory-why]`)?.textContent?.trim()).toBe(`Did not answer: it may be asleep`);
    expect(bob.querySelector(`[data-own-domain]`)).toBeNull();

    // One that already is a contact opens it rather than offering Add.
    const cy = hit(`cy.intentic.app`);
    expect(cy.querySelector(`[data-directory-open]`)).not.toBeNull();
    expect(cy.querySelector(`[data-directory-add]`)).toBeNull();

    expect(document.body.querySelector(`[data-directory-dropped]`)?.textContent).toContain(`1 card left out`);
});

it(`puts a card's address in the field on Add, opening the request to it without sending anything`, async () => {
    const { api, requested } = fake();
    await mount(api);
    await search(`translation`);
    await waitFor(() => expect(document.body.querySelector(`[data-directory-add]`)).not.toBeNull());
    hit(`ada.example`).querySelector<HTMLButtonElement>(`[data-directory-add]`)?.click();
    await waitFor(() => expect(document.body.querySelector(`[data-directory]`)).toBeNull());
    expect(document.body.querySelector<HTMLInputElement>(`[data-add-search] input, input[data-add-search]`)?.value).toBe(`ada.example`);
    expect(document.body.textContent).toContain(`ada.example`);
    expect(document.body.textContent).toContain(`Send request`);
    expect(requested).toEqual([]);
});

it(`shows a reader who cannot send requests the results, with no Add`, async () => {
    const { api } = fake();
    await mount(api, false);
    await search(`translation`);
    await waitFor(() => expect(document.body.querySelector(`[data-directory-hit]`)).not.toBeNull());
    expect(document.body.querySelector(`[data-directory-add]`)).toBeNull();
});

const invite = (): HTMLElement | null => document.body.querySelector<HTMLElement>(`[data-listing-invite]`);

it(`shows the directory's most recently listed sandboxes as the pane opens, and searches once there are words enough`, async () => {
    const { api, searched } = fake();
    await mount(api);
    await waitFor(() => expect(document.body.querySelector(`[data-directory="recent"] [data-directory-hit]`)).not.toBeNull());
    expect(searched).toEqual([{}]);
    expect(document.body.querySelector(`[data-directory="recent"]`)?.textContent).toContain(`Recently listed`);
    expect(hit(`ada.example`).querySelector(`[data-directory-add]`)).not.toBeNull();

    await search(`translation`);
    await waitFor(() => expect(document.body.querySelector(`[data-directory="search"]`)).not.toBeNull());
    expect(searched).toEqual([{}, { q: `translation` }]);
});

it(`says so when nobody is listed yet`, async () => {
    const { api } = fake({ hits: [], dropped: 0 }, { ...UNLISTED, listing: { ...UNLISTED.listing, listed: true, description: `Ada.` }, directory: { state: `listed` } });
    await mount(api);
    await waitFor(() => expect(document.body.querySelector(`[data-directory-none]`)?.textContent).toContain(`No sandbox is listed in the directory yet.`));
    expect(invite()).toBeNull();
});

it(`invites a maintainer whose sandbox is not listed to list it, says where the announce stands, and asks for words it lacks`, async () => {
    const { api, saved } = fake();
    await mount(api);
    await waitFor(() => expect(invite()).not.toBeNull());
    expect(invite()?.getAttribute(`data-listing-state`)).toBe(`off`);
    expect(invite()?.textContent).toContain(`Let others find this sandbox`);
    expect(invite()?.textContent).toContain(`Listed, it shows up here for anyone looking to connect.`);

    invite()?.querySelector<HTMLInputElement>(`input`)?.click();
    await waitFor(() => expect(saved).toEqual([{ listed: true, description: ``, keywords: [], languages: [`en`], offers: [`message`] }]));
    // The row stays to say what the press did, and a card with no words says searchers see none, with where to write them.
    await waitFor(() => expect(invite()?.getAttribute(`data-listing-state`)).toBe(`announcing`));
    expect(invite()?.textContent).toContain(`Listed as soon as the directory answers.`);
    const wordless = document.body.querySelector(`[data-listing-wordless]`);
    expect(wordless?.textContent).toContain(`Searchers see no description yet`);
    expect(wordless?.querySelector(`a`)?.getAttribute(`href`)).toBe(toInside(`s1`, page.sandboxSettings(`messages`)));

    // While searching, the invitation steps aside for the results.
    await search(`translation`);
    await waitFor(() => expect(document.body.querySelector(`[data-directory="search"]`)).not.toBeNull());
    expect(invite()).toBeNull();
});

it(`invites no one whose sandbox is listed with words, nor a reader who cannot list it`, async () => {
    const listed = fake(RESULTS, { listing: { ...UNLISTED.listing, listed: true, description: `Translations.` }, card: null, directory: { state: `listed` } });
    await mount(listed.api);
    await waitFor(() => expect(queryClient.getQueryData(S2S_LISTING.of())).toMatchObject({ directory: { state: `listed` } }));
    await waitFor(() => expect(document.body.querySelector(`[data-directory-hit]`)).not.toBeNull());
    await nextTick();
    expect(invite()).toBeNull();
    expect(document.body.querySelector(`[data-listing-wordless]`)).toBeNull();
    app?.unmount();
    queryClient.clear();
    document.body.innerHTML = ``;

    // The listing is a maintainer's: the pane does not even ask for it.
    const { api, reads } = fake();
    await mount(api, false);
    await waitFor(() => expect(document.body.querySelector(`[data-directory-hit]`)).not.toBeNull());
    expect(invite()).toBeNull();
    expect(reads.listing).toBe(0);
});
