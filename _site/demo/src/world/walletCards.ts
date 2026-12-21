import type {
    WalletApproval,
    WalletCardholder,
    WalletCardholderInput,
    WalletCardRow,
    WalletCardsOwner,
    WalletLinkState,
} from "@intentic/api-contract";
import { DEMO_USER } from "./account";
import { approveOnWallet, walletsAskPasskey, walletStatus } from "./wallet";

// THE ACCOUNT'S CARDS AS LIVE STATE (2026-12-21): what the wallet page's cards section reads from the platform (api
// `wallet.cards`) and the owner's writes there: Stripe Issuing's cardholder, the Link wallet's device sign-in, a card
// cancelled by hand. The account starts with Link connected and a few Link cards behind it, and Issuing not set up yet,
// so both the ledger and the cardholder form have something to show. Nothing here makes a card or moves money: a
// cardholder is taken as Stripe would once satisfied, and Link's sign-in completes itself a few beats after it starts.

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
const later = (ms: number): string => new Date(Date.now() + ms).toISOString();

// The platform's buffer over an approved amount, and how long a live card lasts unspent.
const BUFFER_PERCENT = 5;
const LIFE_MINUTES = 30;
// Link's device sign-in: its pace, how long its code lasts, and how many polls the demo's owner takes to sign in.
const LINK_INTERVAL_SECONDS = 3;
const LINK_CODE_MS = 10 * MINUTE_MS;
const LINK_POLLS_TO_SIGN_IN = 2;

const SEEDED = (): WalletCardRow[] => [
    {
        id: `card_link_9c1e`,
        rail: `link`,
        status: `pending`,
        merchantHost: `store.fieldnotesbrand.example`,
        merchantUrl: `https://store.fieldnotesbrand.example/checkout`,
        amountMinor: 2495,
        limitMinor: 2620,
        currency: `usd`,
        expiresAt: later(9 * MINUTE_MS),
        createdAt: ago(MINUTE_MS),
        approvalUrl: `https://link.com/`,
        approved: `session`,
    },
    {
        id: `card_link_51ab`,
        rail: `link`,
        status: `used`,
        merchantHost: `www.printshop.example`,
        merchantUrl: `https://www.printshop.example/cart/pay`,
        amountMinor: 1850,
        limitMinor: 1943,
        currency: `usd`,
        last4: `4242`,
        brand: `visa`,
        expiresAt: ago(2 * HOUR_MS - 30 * MINUTE_MS),
        createdAt: ago(2 * HOUR_MS),
        usedAt: ago(2 * HOUR_MS - 4 * MINUTE_MS),
        spentMinor: 1850,
        merchantName: `PRINTSHOP EXAMPLE`,
        approved: `passkey`,
    },
    {
        id: `card_link_07d3`,
        rail: `link`,
        status: `expired`,
        merchantHost: `tickets.example.org`,
        merchantUrl: `https://tickets.example.org/order/22/pay`,
        amountMinor: 4200,
        limitMinor: 4410,
        currency: `usd`,
        last4: `0005`,
        brand: `mastercard`,
        expiresAt: ago(26 * HOUR_MS - 30 * MINUTE_MS),
        createdAt: ago(26 * HOUR_MS),
        reason: `unused for 30 minutes`,
        approved: `session`,
    },
];

interface Held {
    cardholder: WalletCardholder | undefined;
    link: WalletLinkState;
    // Polls taken since the sign-in started.
    polls: number;
    readonly cards: WalletCardRow[];
}

let held: Held | undefined;
const cardsHeld = (): Held => {
    held ??= { cardholder: undefined, link: { state: `connected`, email: DEMO_USER.email }, polls: 0, cards: SEEDED() };
    return held;
};

/** wallet.cards: the rails as they stand for the owner, whether an approval asks a passkey, and the latest cards. */
export const walletCards = (limit = 50): WalletCardsOwner => {
    const state = cardsHeld();
    const issuing: WalletCardsOwner[`rails`][`issuing`] = { available: true, ready: state.cardholder?.status === `active`, currency: `eur` };
    if (state.cardholder !== undefined) {
        issuing.cardholder = { ...state.cardholder, requirementsDue: [...state.cardholder.requirementsDue] };
    }
    return {
        rails: {
            issuing,
            link: { available: true, ready: state.link.state === `connected`, connection: { ...state.link } },
            bufferPercent: BUFFER_PERCENT,
            lifeMinutes: LIFE_MINUTES,
        },
        requirePasskey: walletsAskPasskey(),
        approvers: walletStatus(`eip155:8453`).approvers,
        cards: state.cards.slice(0, limit).map((card) => ({ ...card })),
    };
};

/** wallet.setCardholder: taken as Stripe takes a cardholder it asks nothing more of. */
export const setCardholder = (input: WalletCardholderInput): WalletCardholder => {
    const cardholder: WalletCardholder = {
        name: `${input.firstName.trim()} ${input.lastName.trim()}`,
        country: input.address.country.toUpperCase(),
        status: `active`,
        requirementsDue: [],
    };
    cardsHeld().cardholder = cardholder;
    return { ...cardholder };
};

/** wallet.linkConnect: a fresh device code, good for ten minutes. */
export const linkConnect = (): WalletLinkState => {
    const state = cardsHeld();
    state.polls = 0;
    state.link = {
        state: `pending`,
        verificationUrl: `https://link.com/`,
        userCode: `WDJB-MJHT`,
        expiresAt: later(LINK_CODE_MS),
        intervalSeconds: LINK_INTERVAL_SECONDS,
    };
    return { ...state.link };
};

/** wallet.linkPoll: still pending for a beat or two, then signed in as the demo account. */
export const linkPoll = (): WalletLinkState => {
    const state = cardsHeld();
    if (state.link.state === `pending`) {
        state.polls += 1;
        if (state.link.expiresAt !== undefined && Date.parse(state.link.expiresAt) <= Date.now()) {
            state.link = { state: `expired` };
        } else if (state.polls >= LINK_POLLS_TO_SIGN_IN) {
            state.link = { state: `connected`, email: DEMO_USER.email };
        }
    }
    return { ...state.link };
};

export const linkDisconnect = (): WalletLinkState => {
    const state = cardsHeld();
    state.link = { state: `disconnected` };
    return { ...state.link };
};

/** wallet.cancelCard: a card that may still be charged is cancelled; any other is answered as it stands. */
export const cancelCard = (cardId: string): WalletCardRow | undefined => {
    const card = cardsHeld().cards.find((each) => each.id === cardId);
    if (card === undefined) {
        return undefined;
    }
    if (card.status === `pending` || card.status === `live`) {
        card.status = `canceled`;
        card.reason = `cancelled by you`;
        delete card.approvalUrl;
    }
    return { ...card };
};

/** wallet.approve of a card purchase: refused without a passkey where any of the account's wallets asks one. */
export const approveCardPurchase = (cosigned: boolean): WalletApproval | undefined =>
    walletsAskPasskey() && !cosigned ? undefined : approveOnWallet(undefined, cosigned);
