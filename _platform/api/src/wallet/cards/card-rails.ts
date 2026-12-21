import type { WalletCardRails } from "@intentic/api-contract/ingress";
import { errorMessage } from "@intentic/base/errors";
import { type JsonValue, parseJsonOr } from "@intentic/base/json";
import type { CardRail } from "@intentic/sandbox-contract/protocol/cards/card-purchase";
import type { PrismaClient } from "@intentic/prisma";
import type { Logger } from "pino";
import type { Config } from "../../config.js";

/* WHICH CARD RAILS THIS PLATFORM OFFERS (2026-12-21). Each is off until its operator configured it, and the whole card
 * feature answers 404 while neither is: Stripe Issuing needs its key, its webhook secret and the operator's statement that
 * they may serve full card numbers (WALLET_CARDS_STRIPE_PAN_ATTESTED: reading a card's number and CVC through Issuing's
 * API to hand it to a sandbox makes the operator a PCI-DSS service provider); Link needs its OAuth client id. */

export const issuingAvailable = (config: Pick<Config, "walletCards">): boolean =>
    config.walletCards.stripeKey !== `` && config.walletCards.stripeWebhookSecret !== `` && config.walletCards.stripePanAttested;

export const linkAvailable = (config: Pick<Config, "link">): boolean => config.link.clientId !== ``;

export const railAvailable = (config: Pick<Config, "walletCards" | "link">, rail: CardRail): boolean =>
    rail === `issuing` ? issuingAvailable(config) : linkAvailable(config);

export const cardsEnabled = (config: Pick<Config, "walletCards" | "link">): boolean => issuingAvailable(config) || linkAvailable(config);

export const CARDS_OFF = `no card rail is offered on this platform`;

// What every card operation is handed: the platform, the network (Stripe's and Link's hosts both come from config; a
// test hands its own stand-ins here) and the moment it runs at.
export interface CardKit {
    readonly config: Config;
    readonly prisma: PrismaClient;
    readonly fetch: typeof fetch;
    readonly logger: Logger;
    readonly now: Date;
}

// A rail's refusal or failure. `refused`: the rail answered no, so nothing exists there and the approval may be given
// back. `uncertain`: the call may have reached the rail and its answer was lost (a timeout, a 5xx, a dropped
// connection): never retried blind; the row stays as it was for a reconcile under the same idempotency key.
export class RailError extends Error {
    constructor(
        readonly kind: `refused` | `uncertain`,
        message: string,
        readonly status?: number,
    ) {
        super(message);
        this.name = `RailError`;
    }
}

// A rail's answer as JSON, null where its body is none; a body cut off mid-read is an answer lost, so uncertain.
export const answerJson = async (response: Response, rail: `Stripe` | `Link`): Promise<JsonValue | null> => {
    let text: string;
    try {
        text = await response.text();
    } catch (error) {
        throw new RailError(`uncertain`, `${rail}'s answer was cut off: ${errorMessage(error)}`);
    }
    return parseJsonOr(text, null);
};

// A refusal that is the owner's account rather than the request: Link no longer accepts the sign-in.
export class LinkDisconnected extends Error {
    constructor(message = `the Link wallet is not connected: the owner connects it again on the wallet page`) {
        super(message);
        this.name = `LinkDisconnected`;
    }
}

// Whether each rail is offered and set up for this owner, as the sandbox reads it.
export const railsOf = async (kit: Pick<CardKit, "config" | "prisma">, userId: string): Promise<WalletCardRails> => {
    const account = await kit.prisma.walletCardAccount.findUnique({
        where: { userId },
        select: { stripeCardholderId: true, linkAccessToken: true },
    });
    const issuing: WalletCardRails["issuing"] = { available: issuingAvailable(kit.config), ready: false };
    if (issuing.available) {
        issuing.ready = (account?.stripeCardholderId ?? null) !== null;
        issuing.currency = kit.config.walletCards.currency;
    }
    const link = linkAvailable(kit.config);
    return {
        issuing,
        link: { available: link, ready: link && (account?.linkAccessToken ?? null) !== null },
        bufferPercent: kit.config.walletCards.bufferPercent,
        lifeMinutes: kit.config.walletCards.lifeMinutes,
    };
};
