import type { Context } from "hono";
import { z } from "zod";
import { formatMoney } from "@intentic/sandbox-contract/protocol/cards/card-purchase";
import type { AppEnv } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { cardDeps } from "../../conversations/actor/card-deps.js";
import { answerResponse, cliBody, jsonAnswer, refusalAnswer } from "../../http/cli-answer.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { gateHoldOf } from "../../needs/queued/queued-calls.js";
import { opt } from "../../opt.js";
import { outOfReachReason, reachAllows } from "../../secrets/credential-reach.js";
import { turnClaimOf, unprovenTurnWords } from "../../seams/workload-stamp.js";
import { type CardGateDeps, gatedCard } from "./card-gate.js";
import { type IssueDeps, toldCard } from "./card-issue.js";
import { cardNamesOf } from "../../secrets/cards/card-secrets.js";
import { type CardPurchaseRow, platformPatch, purchaseOpen } from "./card-store.js";

/* `wallet card`, `wallet cards`, `wallet card cancel` (2026-12-21), on the agent token. `card` asks for one card for one
 * purchase (card-gate.ts); `cards` lists this sandbox's purchases after asking the platform what became of the open
 * ones, with the names to type for a card that is live here; `cancel` gives a card up unused. */

const walletEntry = async (services: Services) => {
    const entry = (await services.capabilities.list()).find((capability) => capability.kind === "wallet");
    return entry?.kind === "wallet" ? { id: entry.id, config: entry.config } : undefined;
};

// What a CLI's `card` and `card cancel` send, its optional fields read loosely (one of the wrong type is one not given).
const CardBodySchema = z.object({
    merchant: z.string(),
    amount: z.string(),
    currency: z.string(),
    rail: z.string().optional().catch(undefined),
    why: z.string().optional().catch(undefined),
});
const CancelBodySchema = z.object({ purchase: z.string() });

// How long a read waits on the platform before it answers from the record as it stands: the pass goes on.
const RECONCILE_WAIT_MS = 8_000;

const issueDeps = (services: Services): IssueDeps => ({
    platform: services.cardPlatform,
    store: services.cardStore,
    secrets: services.cardSecrets,
    audit: (event) => services.audit.record(event),
    reconcile: () => services.cardReconcile.kick(),
    warn: (message, error) => services.logger.warn({ err: error }, message),
});

const gateDeps = (services: Services, entry: Awaited<ReturnType<typeof walletEntry>>): CardGateDeps => ({
    ...issueDeps(services),
    ...cardDeps(services),
    wallet: async () => entry?.config,
    guardrails: services.guardrails,
    payments: () => services.walletLedger.all(),
    hold: gateHoldOf(() => services, services.heldCards, services.conversations),
    // Only where people sign in: a loopback daemon's replies carry nobody, and its one person answers.
    ...opt("ownerEmail", services.auth === undefined ? undefined : services.ownerEmail),
    settledWithout: async (purchase, status, approval) => {
        await services.cardStore.record(purchase, status);
        if (status === "declined") {
            toldCard(issueDeps(services), "declined", { ...purchase, approval });
        }
    },
    withheld: async (conversationId) => {
        if (entry === undefined) {
            return undefined;
        }
        const reach = await services.credentialReach(conversationId);
        return reach.kind === "some" && !reachAllows(reach, "capability", entry.id) ? outOfReachReason(reach, entry.id) : undefined;
    },
});

const reconciled = async (services: Services): Promise<void> => {
    let timer: NodeJS.Timeout | undefined;
    const waited = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, RECONCILE_WAIT_MS);
    });
    const pass = services.cardReconcile.run().then(
        () => undefined,
        (error: Error) => services.logger.warn({ err: error }, "wallet cards: reconciling open purchases failed; the read answers from the record as it stands"),
    );
    try {
        await Promise.race([pass, waited]);
    } finally {
        clearTimeout(timer);
    }
};

// One purchase as `wallet cards` prints it: the names to type only while this sandbox holds the card's details.
const listed = (services: Services, row: CardPurchaseRow) => {
    const names = services.cardSecrets.holds(row.id) ? cardNamesOf(row.id) : undefined;
    return {
        purchase: row.id,
        at: new Date(row.at).toISOString(),
        status: row.status,
        rail: row.rail,
        merchant: row.merchantHost,
        amount: formatMoney(row.amountMinor, row.currency),
        ...opt("last4", row.last4),
        ...opt("usableUntil", purchaseOpen(row.status) ? row.expiresAt : undefined),
        ...opt("approvalUrl", row.status === "pending" ? row.approvalUrl : undefined),
        ...opt("reason", row.reason),
        ...opt("why", row.why),
        ...opt(
            "secrets",
            names === undefined
                ? undefined
                : { number: names.NUMBER, cvc: names.CVC, expiry: names.EXP, expiryMonth: names.EXP_MONTH, expiryYear: names.EXP_YEAR, name: names.NAME },
        ),
    };
};

const createCardRoutes = (services: Services) => ({
    card: async (c: Context<AppEnv>): Promise<Response> => {
        const body = await cliBody(c, "card", '{"merchant":"https://…","amount":"23.40","currency":"eur", …}');
        if (body instanceof Response) {
            return body;
        }
        const asked = CardBodySchema.safeParse(body);
        if (!asked.success) {
            return answerResponse(c, refusalAnswer(400, "invalid_request", "`merchant` (the shop's https address), `amount` (like 23.40) and `currency` (like eur) are all needed. No card was made."));
        }
        const { merchant, amount, currency, rail, why } = asked.data;
        const claim = turnClaimOf((name) => c.req.header(name));
        if (claim.kind === "unproven") {
            return c.json({ error: { type: "unproven", message: unprovenTurnWords(claim.named) } }, 403);
        }
        const answer = await gatedCard(gateDeps(services, await walletEntry(services)), {
            merchantUrl: merchant,
            amount,
            currency,
            rail: rail === "" ? undefined : rail,
            why: why === "" ? undefined : why,
            conversationId: claim.kind === "proven" ? claim.conversationId : undefined,
            signal: c.req.raw.signal,
        });
        return answerResponse(c, answer);
    },
    cards: async (c: Context<AppEnv>): Promise<Response> => {
        await reconciled(services);
        const rows = await services.cardStore.all();
        return c.json({ cards: rows.slice(-50).toReversed().map((row) => listed(services, row)) });
    },
    cancel: async (c: Context<AppEnv>): Promise<Response> => {
        const body = await cliBody(c, "card cancel", '{"purchase":"<id from wallet cards>"}');
        if (body instanceof Response) {
            return body;
        }
        const purchase = CancelBodySchema.safeParse(body).data?.purchase;
        const row = purchase === undefined ? undefined : (await services.cardStore.all()).find((candidate) => candidate.id === purchase);
        if (row === undefined) {
            return answerResponse(c, refusalAnswer(404, "unknown_purchase", "No purchase by that id: `wallet cards` lists them."));
        }
        if (!purchaseOpen(row.status)) {
            return c.json(listed(services, row));
        }
        if (row.cardId === undefined) {
            return answerResponse(
                c,
                refusalAnswer(409, "not_known_yet", "Whether the platform made this card is not known yet, so there is nothing to cancel by name: `wallet cards` shows it once the sandbox has asked."),
            );
        }
        const cancelled = await services.cardPlatform.cancel(row.cardId);
        if (cancelled.kind !== "ok") {
            return answerResponse(c, refusalAnswer(502, "not_cancelled", `The card was not cancelled (${cancelled.message}). It still dies by itself at ${row.expiresAt ?? "the end of its life"}.`));
        }
        services.cardSecrets.drop(row.id);
        const moved = (await services.cardStore.update(row.id, platformPatch(cancelled.value))) ?? row;
        if (moved.status !== row.status) {
            toldCard(issueDeps(services), moved.status === "used" ? "used" : "canceled", moved);
        }
        return answerResponse(c, jsonAnswer(200, listed(services, moved)));
    },
});

export const cardRawRoutes = defineRawRoutes((services: Services) => {
    const routes = createCardRoutes(services);
    return {
        "POST /wallet/card": routes.card,
        "GET /wallet/cards": routes.cards,
        "POST /wallet/card/cancel": routes.cancel,
    };
});
