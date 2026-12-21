import { CARD_SECRET_FIELDS, type CardSecretField, cardPageAllowed } from "@intentic/sandbox-contract/protocol/cards/card-purchase";
import type { CardCredentials } from "@intentic/api-contract/ingress";
import type { SecretLane, SecretTarget } from "../secret-access.js";

/* A LIVE CARD'S DETAILS, AS NAMES THE AGENT TYPES (2026-12-21). The number, CVC, expiry and name of a card the platform
 * made for one approved purchase are held here, in the daemon's memory only, under secret names (`CARD_<id>_NUMBER` and
 * so on) that the registry lists beside the sandbox's own secrets (secrets/secrets-slice.ts), so `type_secret` types them
 * and every tool answer masks them. They are never written to disk, never answered to the agent, and released to one
 * place only: a page in this sandbox's browser whose address is on the merchant's host, for the conversation the card was
 * made for, while the card is live (`refusal`, read first by every exit's release, agent/run/harness/harness-servers.ts).
 * A command, a script, a window on a computer, the desktop or another site is refused. They go when the card is used,
 * cancelled or expires (card-reconcile.ts), and with the daemon: after a restart they are read again from the platform
 * while the card is still live.
 * What this does not stop: an unfenced turn running as root in the container can read the daemon's memory, as it can the
 * secret files beside it (docs/architecture/access.md). What bounds a card then is the platform's: one purchase, the
 * approved amount plus a small buffer, minutes of life. */

export interface HeldCard {
    readonly purchaseId: string;
    readonly merchantHost: string;
    readonly conversationId?: string | undefined;
    // Epoch ms past which the card is refused here whatever the platform has said since.
    readonly expiresAt: number;
}


export interface CardSecrets {
    readonly put: (card: HeldCard, credentials: CardCredentials) => CardNames;
    // Whether there was one to drop.
    readonly drop: (purchaseId: string) => boolean;
    readonly holds: (purchaseId: string) => boolean;
    // Whether the name is one of a held card's.
    readonly isCard: (name: string) => boolean;
    // Every held value by name, what the registry lists.
    readonly values: () => Readonly<Record<string, string>>;
    // Why these names may not go where they are about to, or undefined where none is a held card's or all may.
    readonly refusal: (names: readonly string[], lane: SecretLane, target: SecretTarget, conversationId: string | undefined) => string | undefined;
}

// One purchase's names: its id, upper-cased, between the prefix and the field.
export const cardNamesOf = (purchaseId: string) => {
    const stem = `CARD_${purchaseId.toUpperCase().replaceAll(/[^A-Z0-9]/g, "")}`;
    return {
        NUMBER: `${stem}_NUMBER`,
        CVC: `${stem}_CVC`,
        EXP: `${stem}_EXP`,
        EXP_MONTH: `${stem}_EXP_MONTH`,
        EXP_YEAR: `${stem}_EXP_YEAR`,
        NAME: `${stem}_NAME`,
    } as const satisfies Record<CardSecretField, string>;
};

// The names one card's details are typed by, field to name.
export type CardNames = ReturnType<typeof cardNamesOf>;

const twoDigits = (value: number): string => String(value).padStart(2, "0");

// Each field's value as a checkout form wants it: the number in digits, the expiry as MM/YY, MM and YYYY.
const fieldValues = (credentials: CardCredentials) => ({
    NUMBER: credentials.number,
    CVC: credentials.cvc,
    EXP: `${twoDigits(credentials.expMonth)}/${twoDigits(credentials.expYear % 100)}`,
    EXP_MONTH: twoDigits(credentials.expMonth),
    EXP_YEAR: String(credentials.expYear),
    NAME: credentials.name,
}) satisfies Record<CardSecretField, string>;

const hostOf = (url: string): string => URL.parse(url)?.hostname ?? "an address that does not read";

export const createCardSecrets = (now: () => number = Date.now): CardSecrets => {
    const cards = new Map<string, { readonly card: HeldCard; readonly values: ReadonlyMap<string, string> }>();
    // Name to the purchase it belongs to, for the release check.
    const owners = new Map<string, string>();
    const drop = (purchaseId: string): boolean => {
        const held = cards.get(purchaseId);
        if (held === undefined) {
            return false;
        }
        for (const name of held.values.keys()) {
            owners.delete(name);
        }
        cards.delete(purchaseId);
        return true;
    };
    const refusalFor = (card: HeldCard, name: string, lane: SecretLane, target: SecretTarget, conversationId: string | undefined): string | undefined => {
        if (card.expiresAt <= now()) {
            return `${name} belonged to a card whose life ran out unused: it is no longer typed anywhere. Nothing was charged on it here.`;
        }
        if (card.conversationId !== undefined && conversationId !== card.conversationId) {
            return `${name} is a card made for one purchase in another conversation: only that conversation types it.`;
        }
        if (lane !== "browser" || target.kind !== "page") {
            return `${name} is a payment card's detail, typed only into the merchant's checkout page in this sandbox's browser (type_secret with where "page"), never into a command, a script, a window or a call.`;
        }
        if (!cardPageAllowed(card.merchantHost, target.url)) {
            return `${name} is bound to ${card.merchantHost}, and this page is on ${hostOf(target.url)}: a card made for one merchant is typed only on that merchant's own https pages.`;
        }
        return undefined;
    };
    return {
        put: (card, credentials) => {
            drop(card.purchaseId);
            const names = cardNamesOf(card.purchaseId);
            const values = fieldValues(credentials);
            const byName = new Map(CARD_SECRET_FIELDS.map((field) => [names[field], values[field]] as const).filter(([, value]) => value !== ""));
            cards.set(card.purchaseId, { card, values: byName });
            for (const name of byName.keys()) {
                owners.set(name, card.purchaseId);
            }
            return names;
        },
        drop,
        holds: (purchaseId) => cards.has(purchaseId),
        isCard: (name) => owners.has(name),
        values: () => Object.fromEntries([...cards.values()].flatMap(({ values }) => [...values])),
        refusal: (names, lane, target, conversationId) => {
            for (const name of names) {
                const purchaseId = owners.get(name);
                const held = purchaseId === undefined ? undefined : cards.get(purchaseId);
                const refused = held === undefined ? undefined : refusalFor(held.card, name, lane, target, conversationId);
                if (refused !== undefined) {
                    return refused;
                }
            }
            return undefined;
        },
    };
};
