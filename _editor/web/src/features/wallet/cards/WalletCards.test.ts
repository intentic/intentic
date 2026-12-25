// The cards on the wallet's page, against a fake platform (api `wallet.cards` and its writes): the rails it offers, Stripe
// Issuing's cardholder set up once from a form, the owner's Link wallet connected by Link's device sign-in (the code shown,
// polled until it ends), and the cards made as a ledger where a live one is cancelled by hand.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { WalletCardholder, WalletCardholderInput, WalletCardRow, WalletCardsOwner, WalletLinkState } from "@intentic/api-contract";
import { ORPCError } from "@orpc/client";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { nextTick, ref } from "vue";
import { queryClient } from "../../../lib/queryPersistence";
import { provided } from "../../../testing/inSetup";
import { mounting } from "../../../testing/mounting";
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
const owner = ref<WalletCardsOwner>();
const ownerOf = (
    change: {
        issuing?: Partial<WalletCardsOwner[`rails`][`issuing`]>;
        link?: Partial<WalletCardsOwner[`rails`][`link`]>;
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
    cards: [LIVE],
});
const cards = jest.fn(async (_input: { limit?: number }): Promise<WalletCardsOwner> => owner.value ?? ownerOf());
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

const mounted = mounting();
const mount = async (): Promise<HTMLElement> => {
    const element = mounted(
        WalletCards,
        { email: `ada@acme.dev` },
        { provides: [provided(LINK_DOORS, doors), provided(WALLET_CARD_API, api)], plugins: [(app) => app.use(PrimeVue).use(VueQueryPlugin, { queryClient })] },
    );
    await waitFor(() => expect(cards).toHaveBeenCalledWith({ limit: 50 }));
    await settle();
    return element;
};

afterEach(() => {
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
    const input = element.querySelector<HTMLInputElement>(`[data-cardholder="${field}"]`)!;
    input.value = value;
    input.dispatchEvent(new Event(`input`));
};

it(`cancels a live card with one press, and reads the cards again`, async () => {
    owner.value = ownerOf();
    const element = await mount();
    const reads = cards.mock.calls.length;
    element.querySelector<HTMLButtonElement>(`[data-card-id="card_live"] [data-card-cancel]`)?.click();
    await waitFor(() => expect(cards.mock.calls.length).toBeGreaterThan(reads));
    expect(cancelCard.mock.calls).toEqual([[{ cardId: `card_live` }]]);
});

it(`sends no cardholder the form stops, and keeps what was typed when the platform refuses it`, async () => {
    owner.value = ownerOf({ link: { available: false }, issuing: { currency: `usd` } });
    setCardholder.mockRejectedValueOnce(new ORPCError(`BAD_REQUEST`, { message: `Stripe refused the address` }));
    const element = await mount();
    element.querySelector<HTMLButtonElement>(`[data-wallet-issuing-setup]`)?.click();
    await settle();
    const form = element.querySelector(`[data-wallet-cardholder]`)!;
    press(form, `Save cardholder`);
    await settle();
    expect(form.querySelector(`[data-cardholder-problem]`)).not.toBeNull();
    expect(setCardholder).not.toHaveBeenCalled();

    // Cards in dollars are billed in the US, where no phone is needed.
    const typed = { firstName: `Ada`, lastName: `Lovelace`, line1: `1 Main St`, city: `Springfield`, postalCode: `12345` };
    for (const [field, value] of Object.entries(typed)) {
        type(form, field, value);
    }
    form.querySelector<HTMLInputElement>(`[data-cardholder="acceptTerms"]`)?.click();
    await settle();
    press(form, `Save cardholder`);
    await waitFor(() => expect(element.textContent).toContain(`Stripe refused the address`));
    const { firstName, lastName, ...address } = typed;
    expect(setCardholder.mock.calls).toEqual([[{ firstName, lastName, email: `ada@acme.dev`, address: { ...address, country: `US` }, acceptTerms: true }]]);
    expect(form.querySelector<HTMLInputElement>(`[data-cardholder="city"]`)?.value).toBe(`Springfield`);

    press(form, `Save cardholder`);
    await waitFor(() => expect(element.querySelector(`[data-wallet-cardholder]`)).toBeNull());
});

describe(`the owner's Link wallet`, () => {
    const linkRow = (element: Element): Element => element.querySelector(`[data-wallet-link]`)!;

    it(`connects by Link's device sign-in: the code and where to enter it, polled at Link's pace until the owner signed in`, async () => {
        owner.value = ownerOf({ issuing: { available: false } });
        const element = await mount();

        press(linkRow(element), `Connect`);
        await waitFor(() => expect(linkRow(element).getAttribute(`data-link-state`)).toBe(`pending`));
        expect(linkRow(element).querySelector(`[data-link-code]`)?.textContent).toBe(`WDJB-MJHT`);
        expect(linkRow(element).querySelector(`[data-link-open]`)?.getAttribute(`href`)).toBe(`https://link.example/device`);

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
        expect(linkRow(element).querySelector(`[data-link-code]`)).toBeNull();
        await waitFor(() => expect(cards.mock.calls.length).toBeGreaterThan(reads));
        await settle();
        expect(beats).toEqual([]);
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

        mounted.unmount();
        beats.shift()?.();
        await settle();

        expect(link.poll).not.toHaveBeenCalled();
    });
});
