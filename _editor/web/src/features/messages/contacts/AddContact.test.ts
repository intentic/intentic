// FINDING SOMEONE from the add-contact pane: Add opens the same request a typed address opens and sends nothing by itself;
// a maintainer whose sandbox is not listed is offered the switch that lists it, and nobody else is.
import type { S2sDirectoryResults, S2sListingInput, S2sListingView } from "@intentic/sandbox-contract/schemas/s2s";
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { remember } from "@intentic/ui";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { computed, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { directoryHit } from "../../../models/messages/directory.testing";
import type { MessagesApi, S2sContactAddInput } from "../../../models/messages/messagesApi";
import { provided } from "../../../testing/inSetup";
import { mounting } from "../../../testing/mounting";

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

const RESULTS: S2sDirectoryResults = { hits: [directoryHit({}, { address: `ada.example` })], dropped: 0 };

const UNLISTED: S2sListingView = {
    listing: { listed: false, description: ``, keywords: [], languages: [`en`], offers: [`message`] },
    card: null,
    directory: { state: `off` },
};

// The daemon as the pane reaches it: the directory answering every search, and this sandbox's listing, off until saved.
const fake = () => {
    const requested: S2sContactAddInput[] = [];
    const saved: S2sListingInput[] = [];
    const reads = { listing: 0 };
    let now = UNLISTED;
    const api = unstubbed<MessagesApi>(`messages`, {
        contacts: async () => ({ contacts: [] }),
        directory: async () => RESULTS,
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
    return { api, requested, saved, reads };
};

const mountPane = mounting();
const mount = async (api: MessagesApi, manages = true): Promise<void> => {
    // Inside sandbox s1, as the shell's route table marks a page there, so a link the pane writes stays in it.
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: `/s/:sandbox/:rest(.*)*`, meta: { frame: `inside` }, component: { render: () => null } }],
    });
    readRoutesOf(router);
    await router.push(toInside(`s1`, page.messages(undefined, { query: { add: `1` } })));
    mountPane(AddContact, { manages }, {
        provides: [provided(MESSAGES_API, api)],
        plugins: [(app) => app.use(PrimeVue).use(router).use(VueQueryPlugin, { queryClient })],
    });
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
afterEach(() => {
    queryClient.clear();
    // What a case left in the field is kept, as a reader's is.
    remember(`messages.add`, `draft`, undefined);
});

it(`puts a card's address in the field on Add, opening the request to it without sending anything`, async () => {
    const { api, requested } = fake();
    await mount(api);
    await search(`translation`);
    await waitFor(() => expect(document.body.querySelector(`[data-directory-add]`)).not.toBeNull());
    document.body.querySelector<HTMLButtonElement>(`[data-directory-add]`)?.click();
    await waitFor(() => expect(document.body.querySelector(`[data-directory]`)).toBeNull());
    expect(document.body.querySelector<HTMLInputElement>(`[data-add-search] input, input[data-add-search]`)?.value).toBe(`ada.example`);
    await search(`other.example`);
    expect(document.body.querySelector(`[data-request-to]`)?.textContent).toBe(`other.example`);
    expect(requested).toEqual([]);
});

const invite = (): HTMLElement | null => document.body.querySelector<HTMLElement>(`[data-listing-invite]`);

it(`invites a maintainer whose sandbox is not listed to list it, says where the announce stands, and asks for words it lacks`, async () => {
    const { api, saved } = fake();
    await mount(api);
    await waitFor(() => expect(invite()).not.toBeNull());
    expect(invite()?.getAttribute(`data-listing-state`)).toBe(`off`);

    invite()?.querySelector<HTMLInputElement>(`input`)?.click();
    await waitFor(() => expect(saved).toEqual([{ listed: true, description: ``, keywords: [], languages: [`en`], offers: [`message`] }]));
    // The row stays to say what the press did, and a card with no words says searchers see none, with where to write them.
    await waitFor(() => expect(invite()?.getAttribute(`data-listing-state`)).toBe(`announcing`));
    const wordless = document.body.querySelector(`[data-listing-wordless]`);
    expect(wordless?.querySelector(`a`)?.getAttribute(`href`)).toBe(toInside(`s1`, page.sandboxSettings(`messages`)));
});

it(`offers a reader who cannot send requests the results alone, and never asks for the sandbox's own listing`, async () => {
    const { api, reads } = fake();
    await mount(api, false);
    await waitFor(() => expect(document.body.querySelector(`[data-directory-hit]`)).not.toBeNull());
    expect([document.body.querySelector(`[data-directory-add]`), invite(), reads.listing]).toEqual([null, null, 0]);
});
