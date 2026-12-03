// THE DIRECTORY LISTING in Settings ▸ Messages ▸ Identity: it reads where the listing stands and says it in words, shows
// the form only while listed, previews the card as a search shows it, and saves the switch and the words together as
// one card, the state the daemon answers replacing what was drawn.
import type { S2sListingInput, S2sListingView, SandboxIdentity } from "@intentic/sandbox-contract/schemas/s2s";
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { IconStub } from "@intentic/ui/testing";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { type App, computed, createApp, h, nextTick, ref } from "vue";
import { directoryCard } from "../../../../models/messages/directory.testing";
import type { MessagesApi } from "../../../../models/messages/messagesApi";

jest.mock(`../../../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({ active: computed(() => ({ id: `s1`, name: `ada`, tier: `owner` })), activeSandboxId: ref(`s1`), reachable: ref(true) }),
}));

const { default: ListingRows } = await import("./ListingRows.vue");
const { MESSAGES_API } = await import("../../../../models/messages/messagesApi");
const { queryClient } = await import("../../../../lib/queryPersistence");

const DOCUMENT: SandboxIdentity = {
    v: 1,
    sandbox: `sbx-ada`,
    name: `Ada's translations`,
    host: `ada.intentic.app`,
    domains: [],
    keys: { ed25519: `k`, mldsa65: `k`, x25519: `k`, mlkem768: `k` },
    fingerprint: `isk1:${`a`.repeat(52)}`,
    protocols: [`s2s/1`],
    issuedAt: 1,
    sig: { ed25519: `s`, mldsa65: `s` },
};

const OFF: S2sListingView = {
    listing: { listed: false, description: ``, keywords: [], languages: [], offers: [`message`] },
    card: null,
    directory: { state: `off` },
};

// The daemon as the section reaches it: the view it answers now, and every listing it was handed to save, each answered
// as `answer` says.
const daemon = (start: S2sListingView, answer: (saved: S2sListingInput) => S2sListingView) => {
    let now = start;
    const saved: S2sListingInput[] = [];
    const api = unstubbed<MessagesApi>(`messages`, {
        listing: async () => now,
        saveListing: async (listing) => {
            saved.push(listing);
            now = answer(listing);
            return now;
        },
    });
    return { api, saved };
};

let app: App | undefined;
const mount = (api: MessagesApi): void => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(ListingRows, { document: DOCUMENT }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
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

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    queryClient.clear();
});

it(`reads an unlisted sandbox as not listed, says what listing would expose, and shows no form until it is switched on`, async () => {
    mount(daemon(OFF, (saved) => ({ ...OFF, listing: { ...OFF.listing, ...saved } })).api);
    await waitFor(() => expect(field(`[data-listing-state]`).getAttribute(`data-listing-state`)).toBe(`off`));
    expect(shown()).toContain(`Not listed`);
    expect(shown()).toContain(`Its name, address and the words below become findable by anyone with a sandbox. Contact requests still wait for a person here.`);
    expect(document.body.querySelector(`[data-listing-form]`)).toBeNull();
    expect(document.body.querySelector(`[data-listing-save]`)).toBeNull();
});

it(`lists the sandbox with the words written, previewing the card, and draws the state the daemon answers`, async () => {
    const { api, saved } = daemon(OFF, (listing) => ({
        listing: { listed: true, description: ``, keywords: [], languages: [], offers: [`message`], ...listing },
        card: directoryCard({ description: listing.description ?? ``, keywords: listing.keywords ?? [], languages: listing.languages ?? [], validUntil: Date.UTC(2026, 11, 8, 12) }),
        directory: { state: `announcing` },
    }));
    mount(api);
    await waitFor(() => expect(document.body.querySelector(`[data-listing-switch] input`)).not.toBeNull());
    field<HTMLInputElement>(`[data-listing-switch] input`).click();
    await waitFor(() => expect(document.body.querySelector(`[data-listing-form]`)).not.toBeNull());

    await type(`[data-listing-description]`, `Translations between English and Polish.`);
    await type(`[data-listing-keywords]`, `translation, polish, translation`);
    await type(`[data-listing-languages]`, `en, pl`);
    field<HTMLLabelElement>(`[data-listing-offer="task"]`).click();
    await nextTick();

    // The preview is the card as a search will show it: the identity's name and address over the words being written.
    const preview = field(`[data-listing-preview]`);
    expect(preview.textContent).toContain(`Ada's translations`);
    expect(preview.textContent).toContain(`ada.intentic.app`);
    expect(preview.textContent).toContain(`Translations between English and Polish.`);
    expect([...preview.querySelectorAll(`[data-card-keyword]`)].map((each) => each.textContent)).toEqual([`translation`, `polish`]);
    expect(preview.querySelector(`[data-card-offers]`)?.firstElementChild?.textContent).toBe(`Offers`);
    expect([...preview.querySelectorAll(`[data-card-offer]`)].map((each) => [each.getAttribute(`data-card-offer`), each.textContent])).toEqual([
        [`message`, `message`],
        [`task`, `hand tasks`],
    ]);

    field<HTMLButtonElement>(`[data-listing-save-button]`).click();
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toEqual({
        listed: true,
        description: `Translations between English and Polish.`,
        keywords: [`translation`, `polish`],
        languages: [`en`, `pl`],
        offers: [`message`, `task`],
    });
    await waitFor(() => expect(field(`[data-listing-state]`).getAttribute(`data-listing-state`)).toBe(`announcing`));
    expect(shown()).toContain(`Being announced`);
    // Saved is the new baseline: nothing left to save.
    expect(document.body.querySelector(`[data-listing-save]`)).toBeNull();
});

it(`holds Save while a field cannot be saved, saying why`, async () => {
    mount(daemon({ ...OFF, listing: { ...OFF.listing, listed: true } }, () => OFF).api);
    await waitFor(() => expect(document.body.querySelector(`[data-listing-form]`)).not.toBeNull());
    await type(`[data-listing-languages]`, `English`);
    expect(field(`[data-listing-problem]`).textContent).toBe(`Languages are up to 8 tags such as en or pt-BR, separated by commas.`);
    expect(field<HTMLButtonElement>(`[data-listing-save-button]`).disabled).toBe(true);
});

it.each([
    [{ state: `listed` as const }, `Listed`, /Listed until .*2026/u],
    [{ state: `hidden` as const }, `Hidden by the platform`, /The directory holds the card but does not show it in searches\./u],
    [{ state: `failed` as const, error: `the directory refused the card` }, `Failed`, /Failed: the directory refused the card/u],
    [{ state: `no-platform` as const }, `No platform`, /This sandbox has no platform to be listed on\./u],
])(`says %o in words`, async (directory, badge, line) => {
    const view: S2sListingView = { listing: { ...OFF.listing, listed: true }, card: directoryCard({ validUntil: Date.UTC(2026, 11, 8, 12) }), directory };
    mount(daemon(view, () => view).api);
    await waitFor(() => expect(field(`[data-listing-state]`).getAttribute(`data-listing-state`)).toBe(directory.state));
    expect(field(`[data-listing-state]`).textContent?.trim()).toBe(badge);
    expect(field(`[data-listing-line]`).textContent).toMatch(line);
});
