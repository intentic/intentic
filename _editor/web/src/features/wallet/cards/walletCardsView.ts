import { cardStillOpen, type WalletCardholderInput, type WalletCardRow, type WalletCardStatus, type WalletLinkState } from "@intentic/api-contract";
import type { CardRail } from "@intentic/sandbox-contract/protocol/cards/card-purchase";
import { formatMoney } from "@intentic/sandbox-contract/protocol/cards/card-purchase";
import type { IconName, StatusVariant } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";

// THE CARDS AS THE WALLET'S PAGE READS THEM (api `wallet.cards`, api-contract wallet-cards.ts): each card made as a line
// of the ledger, Link's sign-in as the row says it, and what stops a cardholder as typed. Pure, so the page's words and
// figures are tested without a page.

/** Where a card stands, as its badge says it. */
const STATUS = {
    pending: { variant: `info`, label: () => t(`wallet.cards.status.pending`) },
    live: { variant: `success`, label: () => t(`wallet.cards.status.live`) },
    used: { variant: `neutral`, label: () => t(`wallet.cards.status.used`) },
    canceled: { variant: `neutral`, label: () => t(`wallet.cards.status.canceled`) },
    expired: { variant: `neutral`, label: () => t(`wallet.cards.status.expired`) },
    failed: { variant: `danger`, label: () => t(`wallet.cards.status.failed`) },
} satisfies Record<WalletCardStatus, { readonly variant: StatusVariant; readonly label: () => string }>;

/** Each rail's mark and name. */
const RAIL_LOOK = {
    issuing: { icon: `credit-card`, label: () => t(`wallet.cards.issuing`) },
    link: { icon: `link`, label: () => t(`wallet.cards.link`) },
} satisfies Record<CardRail, { readonly icon: IconName; readonly label: () => string }>;

export interface WalletCardLine {
    readonly id: string;
    /** What the merchant took where the rail said, else what was approved: "23.40 EUR". */
    readonly amount: string;
    readonly host: string;
    readonly rail: { readonly icon: IconName; readonly label: string };
    /** "•••• 4242", where the card exists. */
    readonly digits: string | undefined;
    readonly status: { readonly variant: StatusVariant; readonly label: string };
    /** Why it failed or was cancelled, in the platform's few words. */
    readonly reason: string | undefined;
    readonly at: number;
    /** Whether it may still be charged, so may be cancelled by hand. */
    readonly open: boolean;
    /** A Link card waiting on the owner's yes in Link: where they give it. */
    readonly approvalUrl: string | undefined;
}

export const cardLines = (cards: readonly WalletCardRow[]): WalletCardLine[] =>
    cards.map((card) => ({
        id: card.id,
        amount: formatMoney(card.spentMinor ?? card.amountMinor, card.currency),
        host: card.merchantHost,
        rail: { icon: RAIL_LOOK[card.rail].icon, label: RAIL_LOOK[card.rail].label() },
        digits: card.last4 === undefined ? undefined : `•••• ${card.last4}`,
        status: { variant: STATUS[card.status].variant, label: STATUS[card.status].label() },
        reason: card.reason,
        at: Date.parse(card.createdAt),
        open: cardStillOpen(card.status),
        approvalUrl: card.status === `pending` ? card.approvalUrl : undefined,
    }));

/** The Link row's second line: who is connected, or what the sign-in came to. */
export const linkLine = (connection: WalletLinkState): string => {
    switch (connection.state) {
        case `connected`:
            return connection.email ?? t(`wallet.cards.linkConnected`);
        case `pending`:
            return t(`wallet.cards.linkPending`);
        case `denied`:
            return t(`wallet.cards.linkDenied`);
        case `expired`:
            return t(`wallet.cards.linkExpired`);
        case `disconnected`:
            return t(`wallet.cards.linkWho`);
    }
};

// The countries Stripe Issuing makes cards for: the EEA, the UK and the US. The platform's own account decides which of
// them it offers; a cardholder elsewhere could hold no card.
export const CARDHOLDER_COUNTRIES = [
    `AT`,
    `BE`,
    `BG`,
    `HR`,
    `CY`,
    `CZ`,
    `DK`,
    `EE`,
    `FI`,
    `FR`,
    `DE`,
    `GR`,
    `HU`,
    `IS`,
    `IE`,
    `IT`,
    `LV`,
    `LI`,
    `LT`,
    `LU`,
    `MT`,
    `NL`,
    `NO`,
    `PL`,
    `PT`,
    `RO`,
    `SK`,
    `SI`,
    `ES`,
    `SE`,
    `GB`,
    `US`,
] as const;

/** The country a cardholder most likely bills from, by the currency the cards are made in; none where that says nothing. */
export const countryOfCurrency = (currency: string | undefined): string => {
    switch (currency?.toLowerCase()) {
        case `usd`:
            return `US`;
        case `gbp`:
            return `GB`;
        default:
            return ``;
    }
};

/** The cardholder form as typed: every field a string, the terms a box. */
export interface CardholderDraft {
    firstName: string;
    lastName: string;
    email: string;
    phone: string;
    line1: string;
    line2: string;
    city: string;
    state: string;
    postalCode: string;
    country: string;
    acceptTerms: boolean;
}

export const emptyCardholder = (email: string, country: string): CardholderDraft => ({
    firstName: ``,
    lastName: ``,
    email,
    phone: ``,
    line1: ``,
    line2: ``,
    city: ``,
    state: ``,
    postalCode: ``,
    country,
    acceptTerms: false,
});

// Stripe prints no name on a virtual card but checks it as if it did: letters and spaces, 24 characters together.
const NAME = /^[\p{L} ]+$/u;
const NAME_MAX = 24;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const PHONE = /^\+[1-9]\d{6,14}$/u;

/** What stops the cardholder as typed, the first thing first; undefined when it can be sent. */
export const cardholderProblem = (draft: CardholderDraft): string | undefined => {
    const first = draft.firstName.trim();
    const last = draft.lastName.trim();
    if (first === `` || last === `` || !NAME.test(first) || !NAME.test(last) || `${first} ${last}`.length > NAME_MAX) {
        return t(`wallet.cardholder.badName`);
    }
    if (!EMAIL.test(draft.email.trim())) {
        return t(`wallet.cardholder.badEmail`);
    }
    const phone = draft.phone.replaceAll(/[\s()-]/gu, ``);
    if (phone !== `` && !PHONE.test(phone)) {
        return t(`wallet.cardholder.badPhone`);
    }
    // A card outside the US sends its 3D Secure codes to this number: without one, a shop that asks for a code is lost.
    if (phone === `` && draft.country !== `US`) {
        return t(`wallet.cardholder.phoneNeeded`);
    }
    if (draft.line1.trim() === `` || draft.city.trim() === `` || draft.postalCode.trim() === ``) {
        return t(`wallet.cardholder.badAddress`);
    }
    if (!/^[A-Z]{2}$/u.test(draft.country)) {
        return t(`wallet.cardholder.badCountry`);
    }
    if (!draft.acceptTerms) {
        return t(`wallet.cardholder.terms`);
    }
    return undefined;
};

const optional = (value: string): string | undefined => (value.trim() === `` ? undefined : value.trim());

/** The draft as the platform takes it (api `wallet.setCardholder`); call once `cardholderProblem` says nothing. */
export const cardholderInput = (draft: CardholderDraft): WalletCardholderInput => {
    const address: WalletCardholderInput[`address`] = {
        line1: draft.line1.trim(),
        city: draft.city.trim(),
        postalCode: draft.postalCode.trim(),
        country: draft.country,
    };
    const line2 = optional(draft.line2);
    if (line2 !== undefined) {
        address.line2 = line2;
    }
    const state = optional(draft.state);
    if (state !== undefined) {
        address.state = state;
    }
    const input: WalletCardholderInput = {
        firstName: draft.firstName.trim(),
        lastName: draft.lastName.trim(),
        email: draft.email.trim(),
        address,
        acceptTerms: true,
    };
    const phone = optional(draft.phone.replaceAll(/[\s()-]/gu, ``));
    if (phone !== undefined) {
        input.phone = phone;
    }
    return input;
};
