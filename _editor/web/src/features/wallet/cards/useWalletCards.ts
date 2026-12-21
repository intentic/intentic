import type { WalletCardholder, WalletCardholderInput, WalletCardRow, WalletCardsOwner, WalletLinkState } from "@intentic/api-contract";
import { useQuery } from "@tanstack/vue-query";
import { inject, type InjectionKey } from "vue";
import { apiClient } from "../../../lib/useApi";
import { queryClient } from "../../../lib/queryPersistence";
import { walletCardsKey } from "../walletKeys";

// CARDS FOR ONE PURCHASE EACH, as the wallet's page and a card offer's approval reach them (api `wallet.cards` and the
// writes beside it, api-contract wallet-cards.ts): the rails, the cards made, the Issuing cardholder, the Link wallet's
// device sign-in, and a card cancelled by hand. Every write reads the cards again, since what it changed (a rail now
// ready, a card cancelled) is the platform's to say.

// How many cards the page lists, newest first.
const CARDS_LIMIT = 50;
// How long a read answers an approval without asking again, as the wallet's own status does (walletApproval.ts).
const CARDS_FRESH_MS = 30_000;

/** The platform's card procedures as the wallet's page reaches them. */
export interface WalletCardApi {
    readonly cards: (input: { limit: number }) => Promise<WalletCardsOwner>;
    readonly setCardholder: (input: WalletCardholderInput) => Promise<WalletCardholder>;
    readonly cancelCard: (input: { cardId: string }) => Promise<WalletCardRow>;
}

/** Where the wallet's page reaches the platform's cards: apiClient's procedures, unless a suite provides its own. */
export const WALLET_CARD_API: InjectionKey<WalletCardApi> = Symbol(`walletCardApi`);

/** The card procedures a view reaches, taken while it sets up. */
export const useWalletCardApi = (): WalletCardApi => inject(WALLET_CARD_API, apiClient.wallet);

/** The rails and the cards as they stand, through the cache the wallet's page shares: what a card's approval reads. */
export const readWalletCards = (): Promise<WalletCardsOwner> =>
    queryClient.fetchQuery({ queryKey: walletCardsKey(), queryFn: () => apiClient.wallet.cards({ limit: CARDS_LIMIT }), staleTime: CARDS_FRESH_MS });

const refreshCards = (): Promise<void> => queryClient.invalidateQueries({ queryKey: walletCardsKey() });

/** The cards, for the account's owner (the wallet's page draws them for nobody else). */
export function useWalletCards() {
    const api = useWalletCardApi();
    const cards = useQuery({ queryKey: walletCardsKey(), queryFn: () => api.cards({ limit: CARDS_LIMIT }), staleTime: CARDS_FRESH_MS }, queryClient);
    return { cards, refresh: refreshCards };
}

/** The one cardholder save running for the account (workbench/operations): it outlives the form that started it. */
export const CARDHOLDER_SAVE = `account/wallet/cardholder`;

/** Who the Issuing cards are made out to, set once; Stripe's outstanding requirements come back on it. */
export const saveCardholder = async (api: WalletCardApi, input: WalletCardholderInput): Promise<WalletCardholder> => {
    const cardholder = await api.setCardholder(input);
    await refreshCards();
    return cardholder;
};

/** A pending or live card given up by hand: nothing can be charged to it after. */
export const cancelCard = async (api: WalletCardApi, cardId: string): Promise<WalletCardRow> => {
    const row = await api.cancelCard({ cardId });
    await refreshCards();
    return row;
};

/** What the Link sign-in reaches: the platform's three doors, and the clock between two polls. */
export interface LinkDoors {
    readonly connect: () => Promise<WalletLinkState>;
    readonly poll: () => Promise<WalletLinkState>;
    readonly disconnect: () => Promise<WalletLinkState>;
    /** Resolves after `ms`, or false at once when the page that polls has gone. */
    readonly wait: (ms: number) => Promise<boolean>;
    readonly now: () => number;
}

// Link's device sign-in names its own pace; a sign-in that names none is asked every five seconds.
const POLL_DEFAULT_SECONDS = 5;
// A sign-in that names no end is given up after this long: a device code is good for minutes, not hours.
const POLL_LONGEST_MS = 15 * 60_000;

/**
 * Asks Link where a pending sign-in stands at the pace it named, handing each answer to `seen`, until it is no longer
 * pending (connected, denied, expired), its code's time is up, or `wait` says the page has gone. A poll that fails is
 * handed to `failed` and asked again at the next beat: the code is still good, and the person may be mid-sign-in.
 */
export const pollLink = async (
    start: WalletLinkState,
    doors: Pick<LinkDoors, `poll` | `wait` | `now`>,
    seen: (state: WalletLinkState) => void,
    failed: (error: Error) => void = () => undefined,
): Promise<WalletLinkState> => {
    const began = doors.now();
    let state = start;
    while (state.state === `pending`) {
        const ends = state.expiresAt === undefined ? began + POLL_LONGEST_MS : Date.parse(state.expiresAt);
        if (doors.now() >= ends) {
            const expired: WalletLinkState = { ...state, state: `expired` };
            seen(expired);
            return expired;
        }
        if (!(await doors.wait((state.intervalSeconds ?? POLL_DEFAULT_SECONDS) * 1000))) {
            return state;
        }
        try {
            // A pending answer may leave out the code it already gave: the first one's stays on screen.
            const next = await doors.poll();
            state = next.state === `pending` ? { ...start, ...next } : next;
            seen(state);
        } catch (caught) {
            failed(caught instanceof Error ? caught : new Error(String(caught)));
        }
    }
    return state;
};

/** The doors a page's Link sign-in goes through: the platform, and a clock that stops with `stopped`. */
export const browserLinkDoors = (stopped: () => boolean): LinkDoors => ({
    connect: () => apiClient.wallet.linkConnect({}),
    poll: () => apiClient.wallet.linkPoll({}),
    disconnect: async () => {
        const state = await apiClient.wallet.linkDisconnect({});
        await refreshCards();
        return state;
    },
    wait: (ms) =>
        new Promise((resolve) => {
            if (stopped()) {
                resolve(false);
                return;
            }
            setTimeout(() => resolve(!stopped()), ms);
        }),
    now: () => Date.now(),
});

/** Where a page's Link sign-in goes, built per page so its clock stops with it: the platform's, unless a suite provides others. */
export const LINK_DOORS: InjectionKey<(stopped: () => boolean) => LinkDoors> = Symbol(`linkDoors`);

/** The rails read again once a sign-in ended, so the page and a card's approval see Link ready (or not). */
export const linkSettled = refreshCards;
