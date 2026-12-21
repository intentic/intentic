// The cards on the wallet's page, against a fake platform (api `wallet.cards` and its writes): the rails it offers, Stripe
// Issuing's cardholder set up once from a form, the owner's Link wallet connected by Link's device sign-in (the code shown,
// polled until it ends), and the cards made as a ledger where a live one is cancelled by hand.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { WalletCardholder, WalletCardholderInput, WalletCardRow, WalletCardsOwner, WalletLinkState } from "@intentic/api-contract";
import { IconStub } from "@intentic/ui/testing";
import { ORPCError } from "@orpc/client";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick, ref } from "vue";
import { queryClient } from "../../../lib/queryPersistence";
import { forgetOperations } from "../../../workbench/operations/operations";
import { LINK_DOORS, type LinkDoors, WALLET_CARD_API, type WalletCardApi } from "./useWalletCards";
import WalletCards from "./WalletCards.vue";

const LIVE: WalletCardRow = {
    id: `card_live`,
    rail: `issuing`,
    status: `live`,
    merchantHost: `checkout.shop.example.com`,
    merchantUrl: `https://checkout.shop.example.com/cart`,
    amountMinor: 2340,
    limitMinor: 2457,
    currency: `eur`,
    last4: `4242`,
    expiresAt: `2026-12-21T12:30:00.000Z`,
    createdAt: new Date(Date.now() - 120_000).toISOString(),
    approved: `session`,
};
const USED: WalletCardRow = {
    ...LIVE,
    id: `card_used`,
    status: `used`,
    last4: `1881`,
    spentMinor: 1299,
    amountMinor: 1299,
    merchantHost: `books.example.org`,
};

const owner = ref<WalletCardsOwner>();
const ownerOf = (
    change: {
        issuing?: Partial<WalletCardsOwner[`rails`][`issuing`]>;
        link?: Partial<WalletCardsOwner[`rails`][`link`]>;
        cards?: WalletCardRow[];
    } = {},
): WalletCardsOwner => ({
    rails: {
        issuing: { available: true, ready: false, currency: `eur`, ...change.issuing },
        link: { available: true, ready: false, connection: { state: `disconnected` }, ...change.link },
        bufferPercent: 5,
        lifeMinutes: 30,
    },
    requirePasskey: false,
    approvers: [],
    cards: change.cards ?? [LIVE, USED],
});
const cards = jest.fn(async (_input: { limit?: number }): Promise<WalletCardsOwner> => {
    if (owner.value === undefined) {
        throw new ORPCError(`NOT_FOUND`, { message: `no such procedure` });
    }
    return owner.value;
});
const setCardholder = jest.fn(async (input: WalletCardholderInput): Promise<WalletCardholder> => ({
    name: `${input.firstName} ${input.lastName}`,
    country: input.address.country,
    status: `active`,
    requirementsDue: [],
}));
const cancelCard = jest.fn(async ({ cardId }: { cardId: string }): Promise<WalletCardRow> => ({ ...LIVE, id: cardId, status: `canceled` }));
// The platform's card procedures as the page reaches them (WALLET_CARD_API).
const api: WalletCardApi = { cards, setCardholder, cancelCard };

// Link's sign-in through a fake platform, each poll's answer handed out by the test, each beat let through by hand.
const linkAnswers: WalletLinkState[] = [];
const beats: (() => void)[] = [];
const link = {
    connect: jest.fn(async (): Promise<WalletLinkState> => ({
        state: `pending`,
        userCode: `WDJB-MJHT`,
        verificationUrl: `https://link.example/device`,
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        intervalSeconds: 5,
    })),
    poll: jest.fn(async (): Promise<WalletLinkState> => linkAnswers.shift() ?? { state: `pending` }),
    disconnect: jest.fn(async (): Promise<WalletLinkState> => ({ state: `disconnected` })),
};
const waited: number[] = [];
const doors = (stopped: () => boolean): LinkDoors => ({
    ...link,
    wait: (ms) => {
        waited.push(ms);
        return new Promise((resolve) => beats.push(() => resolve(!stopped())));
    },
    now: () => Date.now(),
});
const beat = async (): Promise<void> => {
    await waitFor(() => expect(beats).not.toHaveLength(0));
    beats.shift()?.();
    await settle();
};

queryClient.setDefaultOptions({ queries: { ...queryClient.getDefaultOptions().queries, retry: false } });

const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
};

let app: App | undefined;
const mount = async (): Promise<HTMLElement> => {
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp({ render: () => h(WalletCards, { email: `ada@acme.dev` }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
    app.use(VueQueryPlugin, { queryClient });
    app.provide(LINK_DOORS, doors);
    app.provide(WALLET_CARD_API, api);
    app.mount(element);
    await settle();
    await waitFor(() => expect(cards).toHaveBeenCalledWith({ limit: 50 }));
    await settle();
    return element;
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    queryClient.clear();
    forgetOperations();
    owner.value = undefined;
    for (const fake of [cards, setCardholder, cancelCard, link.connect, link.poll, link.disconnect]) {
        fake.mockClear();
    }
    linkAnswers.length = 0;
    beats.length = 0;
    waited.length = 0;
});

const press = (element: Element, words: string): void =>
    [...element.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === words)?.click();
const type = (element: Element, field: string, value: string): void => {
    const input = element.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-cardholder="${field}"]`)!;
    input.value = value;
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? `change` : `input`));
};

it(`draws nothing on a platform that offers no card rail`, async () => {
    const element = await mount();
    expect(element.querySelector(`[data-wallet-cards]`)).toBeNull();

    app?.unmount();
    queryClient.clear();
    owner.value = ownerOf({ issuing: { available: false }, link: { available: false } });
    expect((await mount()).querySelector(`[data-wallet-cards]`)).toBeNull();
});

describe(`the cards made`, () => {
    it(`list newest first with the amount, the shop whole, the last four digits and where each stands`, async () => {
        owner.value = ownerOf();
        const element = await mount();

        const rows = [...element.querySelectorAll(`[data-wallet-card]`)];
        expect(rows.map((row) => row.getAttribute(`data-card-id`))).toEqual([`card_live`, `card_used`]);
        expect(rows[0]?.textContent).toContain(`23.40 EUR`);
        expect(rows[0]?.textContent).toContain(`checkout.shop.example.com`);
        expect(rows[0]?.querySelector(`[data-card-digits]`)?.textContent).toBe(`•••• 4242`);
        expect(rows[0]?.textContent).toContain(`Live`);
        expect(rows[1]?.textContent).toContain(`12.99 EUR`);
        expect(rows[1]?.textContent).toContain(`Used`);
        // Only a card that may still be charged is cancelled by hand.
        expect(rows.map((row) => row.querySelector(`[data-card-cancel]`) !== null)).toEqual([true, false]);
    });

    it(`cancel a live card with one press, and read the cards again`, async () => {
        owner.value = ownerOf();
        const element = await mount();
        const reads = cards.mock.calls.length;

        element.querySelector<HTMLButtonElement>(`[data-card-id="card_live"] [data-card-cancel]`)?.click();
        await waitFor(() => expect(cancelCard).toHaveBeenCalledTimes(1));

        expect(cancelCard.mock.calls).toEqual([[{ cardId: `card_live` }]]);
        await waitFor(() => expect(cards.mock.calls.length).toBeGreaterThan(reads));
    });
});

describe(`Stripe Issuing's cardholder`, () => {
    it(`is set up once from the form, sent as the platform takes it, and the cards read again`, async () => {
        owner.value = ownerOf({ link: { available: false } });
        const element = await mount();
        expect(element.querySelector(`[data-wallet-issuing]`)?.textContent).toContain(`Not set up`);

        element.querySelector<HTMLButtonElement>(`[data-wallet-issuing-setup]`)?.click();
        await settle();
        const form = element.querySelector(`[data-wallet-cardholder]`)!;
        expect(form.querySelector<HTMLInputElement>(`[data-cardholder="email"]`)?.value).toBe(`ada@acme.dev`);

        // Nothing is asked of the platform while the form says what stops it.
        press(form, `Save cardholder`);
        await settle();
        expect(form.querySelector(`[data-cardholder-problem]`)?.textContent).toBe(
            `First and last name: letters and spaces, 24 characters at most together.`,
        );
        expect(setCardholder).not.toHaveBeenCalled();

        type(form, `firstName`, `Ada`);
        type(form, `lastName`, `Lovelace`);
        type(form, `phone`, `+4915123456789`);
        type(form, `line1`, `Unter den Linden 1`);
        type(form, `city`, `Berlin`);
        type(form, `postalCode`, `10117`);
        type(form, `country`, `DE`);
        form.querySelector<HTMLInputElement>(`[data-cardholder="acceptTerms"]`)?.click();
        await settle();
        const reads = cards.mock.calls.length;
        owner.value = ownerOf({
            link: { available: false },
            issuing: {
                ready: false,
                cardholder: { name: `Ada Lovelace`, country: `DE`, status: `inactive`, requirementsDue: [`individual.verification.document`] },
            },
        });
        press(form, `Save cardholder`);
        await waitFor(() => expect(setCardholder).toHaveBeenCalledTimes(1));

        expect(setCardholder.mock.calls[0]?.[0]).toEqual({
            firstName: `Ada`,
            lastName: `Lovelace`,
            email: `ada@acme.dev`,
            phone: `+4915123456789`,
            address: { line1: `Unter den Linden 1`, city: `Berlin`, postalCode: `10117`, country: `DE` },
            acceptTerms: true,
        });
        await waitFor(() => expect(cards.mock.calls.length).toBeGreaterThan(reads));
        await waitFor(() => expect(element.querySelector(`[data-wallet-cardholder]`)).toBeNull());
        // What Stripe still wants, in its own words, under the row that now names the cardholder.
        expect(element.querySelector(`[data-wallet-issuing]`)?.textContent).toContain(`Made out to Ada Lovelace`);
        expect(element.querySelector(`[data-wallet-issuing-due]`)?.textContent).toContain(`individual.verification.document`);
    });

    it(`keeps the form open, saying why, when the platform refuses it`, async () => {
        owner.value = ownerOf({ link: { available: false }, issuing: { currency: `usd` } });
        setCardholder.mockRejectedValueOnce(new ORPCError(`BAD_REQUEST`, { message: `Stripe refused the address` }));
        const element = await mount();
        element.querySelector<HTMLButtonElement>(`[data-wallet-issuing-setup]`)?.click();
        await settle();
        const form = element.querySelector(`[data-wallet-cardholder]`)!;
        // Cards in dollars are billed in the US, where no phone is needed.
        expect(form.querySelector<HTMLSelectElement>(`[data-cardholder="country"]`)?.value).toBe(`US`);
        type(form, `firstName`, `Ada`);
        type(form, `lastName`, `Lovelace`);
        type(form, `line1`, `1 Main St`);
        type(form, `city`, `Springfield`);
        type(form, `postalCode`, `12345`);
        form.querySelector<HTMLInputElement>(`[data-cardholder="acceptTerms"]`)?.click();
        await settle();

        press(form, `Save cardholder`);
        await waitFor(() => expect(element.textContent).toContain(`Cardholder not saved.`));

        expect(element.querySelector(`[data-wallet-cardholder]`)).not.toBeNull();
        expect(element.textContent).toContain(`Stripe refused the address`);
    });
});

describe(`the owner's Link wallet`, () => {
    const linkRow = (element: Element): Element => element.querySelector(`[data-wallet-link]`)!;

    it(`says who Link is for while nothing is connected`, async () => {
        owner.value = ownerOf({ issuing: { available: false } });
        const element = await mount();
        expect(linkRow(element).textContent).toContain(`For Link customers in the US and Canada`);
        expect(linkRow(element).getAttribute(`data-link-state`)).toBe(`disconnected`);
    });

    it(`connects by Link's device sign-in: the code and where to enter it, polled at Link's pace until the owner signed in`, async () => {
        owner.value = ownerOf({ issuing: { available: false } });
        const element = await mount();

        press(linkRow(element), `Connect`);
        await waitFor(() => expect(linkRow(element).getAttribute(`data-link-state`)).toBe(`pending`));
        expect(linkRow(element).querySelector(`[data-link-code]`)?.textContent).toBe(`WDJB-MJHT`);
        expect(linkRow(element).querySelector(`[data-link-open]`)?.getAttribute(`href`)).toBe(`https://link.example/device`);
        expect(linkRow(element).querySelector(`[data-link-open]`)?.textContent).toContain(`Enter it on link.example`);
        expect(linkRow(element).textContent).toContain(`Waiting for you in Link`);

        // Still pending at the first beat: the code stays.
        linkAnswers.push({ state: `pending` });
        await beat();
        expect(link.poll).toHaveBeenCalledTimes(1);
        expect(linkRow(element).querySelector(`[data-link-code]`)?.textContent).toBe(`WDJB-MJHT`);

        // Signed in at the next: the row names who, the cards are read again, and nothing polls any more.
        const reads = cards.mock.calls.length;
        linkAnswers.push({ state: `connected`, email: `ada@acme.dev` });
        await beat();
        expect(waited).toEqual([5000, 5000]);
        await waitFor(() => expect(linkRow(element).getAttribute(`data-link-state`)).toBe(`connected`));
        expect(linkRow(element).textContent).toContain(`ada@acme.dev`);
        expect(linkRow(element).querySelector(`[data-link-code]`)).toBeNull();
        await waitFor(() => expect(cards.mock.calls.length).toBeGreaterThan(reads));
        await settle();
        expect(beats).toEqual([]);
    });

    it(`says a decline in Link, and offers Connect again`, async () => {
        owner.value = ownerOf({ issuing: { available: false } });
        const element = await mount();

        press(linkRow(element), `Connect`);
        await waitFor(() => expect(linkRow(element).getAttribute(`data-link-state`)).toBe(`pending`));
        linkAnswers.push({ state: `denied` });
        await beat();

        await waitFor(() => expect(linkRow(element).getAttribute(`data-link-state`)).toBe(`denied`));
        expect(linkRow(element).textContent).toContain(`Declined in Link`);
        expect([...linkRow(element).querySelectorAll(`button`)].map((button) => button.textContent?.trim())).toEqual([`Connect`]);
    });

    it(`picks up a sign-in already pending when the page opens, and disconnects a connected wallet`, async () => {
        owner.value = ownerOf({
            issuing: { available: false },
            link: {
                connection: { state: `pending`, userCode: `KQ7P-3XZD`, expiresAt: new Date(Date.now() + 300_000).toISOString(), intervalSeconds: 2 },
            },
        });
        const element = await mount();
        expect(linkRow(element).querySelector(`[data-link-code]`)?.textContent).toBe(`KQ7P-3XZD`);

        linkAnswers.push({ state: `connected`, email: `ada@acme.dev` });
        await beat();
        expect(waited).toEqual([2000]);
        await waitFor(() => expect(linkRow(element).getAttribute(`data-link-state`)).toBe(`connected`));

        press(linkRow(element), `Disconnect`);
        await waitFor(() => expect(link.disconnect).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(linkRow(element).getAttribute(`data-link-state`)).toBe(`disconnected`));
    });

    it(`stops polling when the page closes`, async () => {
        owner.value = ownerOf({ issuing: { available: false } });
        const element = await mount();
        press(linkRow(element), `Connect`);
        await waitFor(() => expect(beats).toHaveLength(1));

        app?.unmount();
        app = undefined;
        beats.shift()?.();
        await settle();

        expect(link.poll).not.toHaveBeenCalled();
    });
});
