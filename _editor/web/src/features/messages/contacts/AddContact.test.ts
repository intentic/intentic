// FINDING SOMEONE IN THE DIRECTORY from the add-contact pane: words that are no address search the directory once the
// typing stops, each card shown with what it says, whether its own address confirmed it (and why not), its trust
// hints and the contact it already is; Add puts the card's address in the field, which opens the same request a typed
// address opens, and sends nothing by itself.
import type { S2sDirectoryResults } from "@intentic/sandbox-contract/schemas/s2s";
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { IconStub } from "@intentic/ui/testing";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { type App, computed, createApp, h, nextTick, ref } from "vue";
import { directoryHit } from "../../../models/messages/directory.testing";
import type { MessagesApi, S2sContactAddInput, S2sDirectorySearch } from "../../../models/messages/messagesApi";

jest.mock(`../../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({
        active: computed(() => ({ id: `s1`, name: `here`, tier: `owner` })),
        activeSandboxId: ref(`s1`),
        reachable: ref(true),
        sandboxes: ref([]),
    }),
}));

const { default: AddContact } = await import("./AddContact.vue");
const { MESSAGES_API } = await import("../../../models/messages/messagesApi");
const { queryClient } = await import("../../../lib/queryPersistence");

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

const fake = () => {
    const searched: S2sDirectorySearch[] = [];
    const requested: S2sContactAddInput[] = [];
    const api = unstubbed<MessagesApi>(`messages`, {
        contacts: async () => ({ contacts: [] }),
        directory: async (search) => {
            searched.push(search);
            return RESULTS;
        },
        addContact: async (add) => {
            requested.push(add);
            throw new Error(`not in this suite`);
        },
    });
    return { api, searched, requested };
};

let app: App | undefined;
const mount = (api: MessagesApi, manages = true): void => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(AddContact, { manages }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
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
    mount(api);
    await search(`translation`);
    await waitFor(() => expect(document.body.querySelector(`[data-directory-hit]`)).not.toBeNull());
    expect(searched).toEqual([{ q: `translation` }]);

    const ada = hit(`ada.example`);
    expect(ada.getAttribute(`data-confirmed`)).toBe(`true`);
    expect(ada.textContent).toContain(`Ada's translations`);
    expect(ada.textContent).toContain(`Checked`);
    expect(ada.textContent).toContain(`Own domain`);
    expect(ada.textContent).toContain(`Translations between English and Polish.`);
    expect([...ada.querySelectorAll(`[data-card-keyword]`)].map((each) => each.textContent)).toEqual([`translation`, `polish`]);
    expect([...ada.querySelectorAll(`[data-card-language]`)].map((each) => each.textContent)).toEqual([`en`, `pl`]);
    expect(ada.textContent).toContain(`Vouched for 3 times · 1 by issuers you trust`);

    // A card its address did not confirm is still shown, marked, with the daemon's reason.
    const bob = hit(`bob.intentic.app`);
    expect(bob.getAttribute(`data-confirmed`)).toBe(`false`);
    expect(bob.textContent).toContain(`Unconfirmed`);
    expect(bob.querySelector(`[data-directory-problem]`)?.textContent?.trim()).toBe(`bob.intentic.app did not answer: it may be asleep`);
    expect(bob.querySelector(`[data-own-domain]`)).toBeNull();

    // One that already is a contact says so and opens it rather than offering Add.
    const cy = hit(`cy.intentic.app`);
    expect(cy.textContent).toContain(`Already a contact`);
    expect(cy.querySelector(`[data-directory-add]`)).toBeNull();

    expect(document.body.querySelector(`[data-directory-dropped]`)?.textContent).toContain(`1 card left out`);
});

it(`puts a card's address in the field on Add, opening the request to it without sending anything`, async () => {
    const { api, requested } = fake();
    mount(api);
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
    mount(api, false);
    await search(`translation`);
    await waitFor(() => expect(document.body.querySelector(`[data-directory-hit]`)).not.toBeNull());
    expect(document.body.querySelector(`[data-directory-add]`)).toBeNull();
});
