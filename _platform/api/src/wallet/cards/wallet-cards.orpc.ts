import { apiContract, type WalletCardholder, type WalletCardsOwner } from "@intentic/api-contract";
import { implement, ORPCError } from "@orpc/server";
import { clientIp } from "../../client-ip.js";
import type { OrpcContext } from "../../context.js";
import { requireUser } from "../../guards.js";
import { cancelCard, cardsOf, cardsRequirePasskey } from "./card-lifecycle.js";
import { disconnectLink, linkStateFor, pollLinkSignIn, startLinkSignIn } from "./card-link-account.js";
import { CARDS_OFF, type CardKit, cardsEnabled, issuingAvailable, linkAvailable, RailError, railsOf } from "./card-rails.js";
import { cardRowOf, cardSelect, OPEN_STATUSES } from "./card-store.js";
import { cardholderNameOf, type IssuingCardholder, issuingClient } from "./card-stripe.js";
import { approversOf } from "../wallet-approvals.js";

const os = implement(apiContract).$context<OrpcContext>();

/* CARDS, THE OWNER'S SIDE (2026-12-21; api-contract wallet-cards.ts), over their session only: the rails and the cards
 * made, who the Issuing cards are made out to, the Link wallet's device sign-in, and a card cancelled by hand. Each
 * purchase is approved with wallet.approve and the `card` subject (wallet-approvals.ts). */

export interface WalletCardOrpcDeps {
    // Every call to Stripe and Link goes through it; the suites hand in-process stand-ins of both.
    readonly fetch?: typeof fetch;
    readonly now?: () => Date;
}

// The signed-in owner on a platform that offers a card rail; NOT_FOUND otherwise, as the sandbox's door answers 404.
export const cardUser = (context: OrpcContext) => {
    const user = requireUser(context);
    if (!cardsEnabled(context.config)) {
        throw new ORPCError(`NOT_FOUND`, { message: CARDS_OFF });
    }
    return user;
};

// A rail's failure as the owner's page reads it: Stripe's or Link's own words for a refusal, a 502 for a lost answer.
const railRefusal = (error: RailError): ORPCError<string, unknown> =>
    error.kind === `refused` ? new ORPCError(`BAD_REQUEST`, { message: error.message }) : new ORPCError(`BAD_GATEWAY`, { message: error.message });

const orRailRefusal = async <T>(work: Promise<T>): Promise<T> => {
    try {
        return await work;
    } catch (error) {
        throw error instanceof RailError ? railRefusal(error) : error;
    }
};

const cardholderOf = (held: IssuingCardholder): WalletCardholder => ({
    name: held.name,
    country: held.billing?.address.country ?? ``,
    status: held.status,
    requirementsDue: held.requirements?.past_due ?? [],
});

const stripeCardholderOf = async (kit: CardKit, userId: string): Promise<string | null> =>
    (await kit.prisma.walletCardAccount.findUnique({ where: { userId }, select: { stripeCardholderId: true } }))?.stripeCardholderId ?? null;

// Stripe's own view of the account's cardholder, with what it still wants; none where there is none yet, and none while
// Stripe does not answer, so the page draws without it.
const stripeViewOf = async (kit: CardKit, userId: string): Promise<WalletCardholder | undefined> => {
    const holderId = await stripeCardholderOf(kit, userId);
    if (holderId === null) {
        return undefined;
    }
    try {
        return cardholderOf(await issuingClient(kit.config, kit.fetch).readCardholder(holderId));
    } catch (error) {
        kit.logger.warn({ err: error, userId }, `wallet cards: the Issuing cardholder could not be read`);
        return undefined;
    }
};

// The account's open Link cards, cancelled while the sign-in still works. One that will not cancel is logged, and its
// row still expires with its life.
const cancelOpenLinkCards = async (kit: CardKit, userId: string): Promise<void> => {
    const open = await kit.prisma.walletCard.findMany({ where: { userId, rail: `link`, status: { in: [...OPEN_STATUSES] } }, select: cardSelect });
    for (const card of open) {
        // the owner's few open Link cards
        await cancelCard(kit, card, `the Link wallet was disconnected`).catch((error: Error) =>
            kit.logger.warn({ err: error, cardId: card.id }, `wallet cards: an open Link card could not be cancelled before disconnecting`),
        );
    }
};

export const walletCardRoutes = (deps: WalletCardOrpcDeps = {}) => {
    const kitOf = (context: OrpcContext): CardKit => ({
        config: context.config,
        prisma: context.prisma,
        fetch: deps.fetch ?? globalThis.fetch,
        logger: context.logger,
        now: deps.now?.() ?? new Date(),
    });

    return {
        cards: os.wallet.cards.handler(async ({ context, input }): Promise<WalletCardsOwner> => {
            const user = cardUser(context);
            const kit = kitOf(context);
            const rails = await railsOf(kit, user.id);
            const holder = rails.issuing.available ? await stripeViewOf(kit, user.id) : undefined;
            const issuing = holder === undefined ? rails.issuing : { ...rails.issuing, cardholder: holder };
            const connection = rails.link.available ? await linkStateFor(kit, user.id) : { state: `disconnected` as const };
            const [requirePasskey, approvers, cards] = await Promise.all([
                cardsRequirePasskey(kit, user.id),
                approversOf(context.prisma, user.id),
                cardsOf(kit, user.id, { limit: input.limit }),
            ]);
            return { rails: { ...rails, issuing, link: { ...rails.link, connection } }, requirePasskey, approvers, cards: cards.map(cardRowOf) };
        }),

        // Creates the account's Issuing cardholder, or updates it (Stripe takes no new name on an update). The terms
        // acceptance is recorded with this request's time, address (the trusted proxy's header) and browser.
        setCardholder: os.wallet.setCardholder.handler(async ({ context, input }) => {
            const user = cardUser(context);
            if (!issuingAvailable(context.config)) {
                throw new ORPCError(`NOT_FOUND`, { message: `Issuing cards are not offered on this platform` });
            }
            const name = cardholderNameOf(input.firstName, input.lastName);
            if (name === ``) {
                throw new ORPCError(`BAD_REQUEST`, { message: `Stripe takes a cardholder name in letters a to z and spaces only; write the name in Latin letters` });
            }
            const kit = kitOf(context);
            const fields = {
                name,
                email: input.email,
                phone: input.phone,
                firstName: input.firstName,
                lastName: input.lastName,
                address: input.address,
                terms: { at: kit.now, ip: clientIp(context.headers, context.config), userAgent: context.headers.get(`user-agent`) ?? undefined },
            };
            const client = issuingClient(kit.config, kit.fetch);
            const held = await stripeCardholderOf(kit, user.id);
            const holder = await orRailRefusal(held === null ? client.createCardholder(fields) : client.updateCardholder(held, fields));
            await context.prisma.walletCardAccount.upsert({
                where: { userId: user.id },
                create: { userId: user.id, stripeCardholderId: holder.id },
                update: { stripeCardholderId: holder.id },
            });
            return cardholderOf(holder);
        }),

        linkConnect: os.wallet.linkConnect.handler(async ({ context }) => {
            const user = cardUser(context);
            if (!linkAvailable(context.config)) {
                throw new ORPCError(`NOT_FOUND`, { message: `the Link wallet is not offered on this platform` });
            }
            return orRailRefusal(startLinkSignIn(kitOf(context), user.id));
        }),

        linkPoll: os.wallet.linkPoll.handler(async ({ context }) => {
            const user = cardUser(context);
            if (!linkAvailable(context.config)) {
                throw new ORPCError(`NOT_FOUND`, { message: `the Link wallet is not offered on this platform` });
            }
            return orRailRefusal(pollLinkSignIn(kitOf(context), user.id));
        }),

        // The wallet's open Link cards are cancelled while the sign-in still works, then the grant is revoked and forgotten.
        linkDisconnect: os.wallet.linkDisconnect.handler(async ({ context }) => {
            const user = cardUser(context);
            const kit = kitOf(context);
            await cancelOpenLinkCards(kit, user.id);
            return disconnectLink(kit, user.id);
        }),

        cancelCard: os.wallet.cancelCard.handler(async ({ context, input }) => {
            const user = cardUser(context);
            const card = await context.prisma.walletCard.findFirst({ where: { id: input.cardId, userId: user.id }, select: cardSelect });
            if (card === null) {
                throw new ORPCError(`NOT_FOUND`, { message: `no card ${input.cardId} of this account` });
            }
            return cardRowOf(await orRailRefusal(cancelCard(kitOf(context), card, `cancelled by the owner`)));
        }),
    };
};
