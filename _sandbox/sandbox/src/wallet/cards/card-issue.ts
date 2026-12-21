import { errorMessage } from "@intentic/base/errors";
import { formatMoney } from "@intentic/sandbox-contract/protocol/cards/card-purchase";
import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import type { CardCredentials, WalletCardIssued, WalletCardRow } from "@intentic/api-contract/ingress";
import { type CliAnswer, jsonAnswer, refusalAnswer } from "../../http/cli-answer.js";
import { opt } from "../../opt.js";
import { walletActor } from "../wallet-audit.js";
import { type CardAuditKind, cardAuditEvent } from "./card-audit.js";
import type { AskedPurchase, CardApproved } from "./card-offer.js";
import type { CardPlatform } from "./card-platform.js";
import type { CardNames, CardSecrets } from "../../secrets/cards/card-secrets.js";
import { type CardPurchaseRow, type CardStore, platformPatch } from "./card-store.js";

/* MAKING THE APPROVED CARD AND HANDING IT OVER (2026-12-21). The row opens `issuing` before the platform is asked, with
 * the purchase's id as the platform's idempotency name for it. What comes back decides:
 *   - a live card: its details go into secrets/cards/card-secrets.ts under names, and the agent is answered those names, the last four
 *     digits and the expiry month and year, never a value;
 *   - a Link card still waiting for the owner's yes in Link: the call waits a while for it, then answers where things
 *     stand; reconciling picks the details up once Link says yes (card-reconcile.ts);
 *   - the platform's refusal: no card exists, and the agent is told why;
 *   - no answer: whether a card exists is not known, and nothing asks for one again. The row is `uncertain` until the
 *     platform's record says (card-reconcile.ts), and the agent is told not to run the command again. */

export interface IssueDeps {
    readonly platform: CardPlatform;
    readonly store: CardStore;
    readonly secrets: CardSecrets;
    readonly audit?: (event: AuditEvent) => void;
    // A row was left open: the reconcile timer runs.
    readonly reconcile?: () => void;
    readonly warn: (message: string, error: Error) => void;
    readonly now?: () => number;
    // How long a call waits on a Link card the owner has yet to approve in Link, and how often it asks; tests shorten both.
    readonly linkWaitMs?: number;
    readonly linkPollMs?: number;
}

const LINK_WAIT_MS = 120_000;
const LINK_POLL_MS = 3_000;
const LINK_POLL_MAX_MS = 15_000;

/** One card purchase's audit record, named by the conversation it is for. */
export const toldCard = (deps: Pick<IssueDeps, "audit">, kind: CardAuditKind, row: Pick<CardPurchaseRow, "merchantHost" | "rail" | "amount" | "currency" | "conversationId"> & Partial<CardPurchaseRow>, reason?: string): void => {
    deps.audit?.(
        cardAuditEvent(kind, walletActor(row.conversationId, "wallet cards"), {
            merchantHost: row.merchantHost,
            rail: row.rail,
            amount: row.amount,
            currency: row.currency,
            ...opt("purchaseId", row.id),
            ...opt("cardId", row.cardId),
            ...opt("last4", row.last4),
            ...opt("reason", reason ?? row.reason),
            ...opt("approval", row.approval),
            ...opt("approvalId", row.approvalId),
        }),
    );
};

/** What the agent is told of a card it holds now: the names to type, never a value. Pure. */
const handedOver = (row: CardPurchaseRow, names: CardNames) => ({
    purchase: row.id,
    status: "live" as const,
    rail: row.rail,
    merchant: row.merchantHost,
    amount: formatMoney(row.amountMinor, row.currency),
    limit: `${row.limit} ${row.currency.toUpperCase()}`,
    ...opt("brand", row.brand),
    ...opt("last4", row.last4),
    ...opt("expMonth", row.expMonth),
    ...opt("expYear", row.expYear),
    ...opt("usableUntil", row.expiresAt),
    // type_secret names, one per checkout field.
    secrets: {
        number: names.NUMBER,
        cvc: names.CVC,
        expiry: names.EXP,
        expiryMonth: names.EXP_MONTH,
        expiryYear: names.EXP_YEAR,
        name: names.NAME,
    },
    note:
        `One purchase on ${row.merchantHost}, up to ${row.limit} ${row.currency.toUpperCase()}. Its details are typed with type_secret (where: page) into the checkout's fields while the page is on ${row.merchantHost}; ` +
        "after one is typed, screenshots, page scripts and network bodies of that browser are refused until the page loads another document.",
});

// Where a row stands now that the platform answered with its card: the row's facts, and its details held where live.
export const takeCard = async (deps: Pick<IssueDeps, "store" | "secrets" | "now">, row: CardPurchaseRow, card: WalletCardRow, credentials: CardCredentials | undefined): Promise<{ readonly row: CardPurchaseRow; readonly names?: CardNames }> => {
    const moved = (await deps.store.update(row.id, platformPatch(card))) ?? row;
    if (moved.status !== "live" || credentials === undefined) {
        return { row: moved };
    }
    const expiresAt = Date.parse(card.expiresAt);
    const names = deps.secrets.put(
        { purchaseId: row.id, merchantHost: row.merchantHost, conversationId: row.conversationId, expiresAt: Number.isFinite(expiresAt) ? expiresAt : (deps.now ?? Date.now)() },
        credentials,
    );
    return { row: moved, names };
};

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
        if (signal.aborted) {
            resolve();
            return;
        }
        const timer = setTimeout(resolve, ms);
        timer.unref();
        signal.addEventListener(
            "abort",
            () => {
                clearTimeout(timer);
                resolve();
            },
            { once: true },
        );
    });

// A card still pending (a Link card waiting for the owner's yes in Link, or one whose rail's answer the platform lost):
// asked again, less often each time, for two minutes at most, then left to reconciling. A card no longer live is read
// back as it stands.
const waitForLink = async (deps: IssueDeps, row: CardPurchaseRow, issued: WalletCardIssued, signal: AbortSignal): Promise<{ readonly row: CardPurchaseRow; readonly names?: CardNames }> => {
    const now = deps.now ?? Date.now;
    const until = now() + (deps.linkWaitMs ?? LINK_WAIT_MS);
    let current = await takeCard(deps, row, issued.card, issued.credentials);
    let interval = deps.linkPollMs ?? LINK_POLL_MS;
    // allow(product-polling): Link says nothing to the platform when the owner approves in its app, so the waiting
    // command asks; bounded by LINK_WAIT_MS, backing off, and ended by the command's own abort.
    while (current.row.status === "pending" && current.names === undefined && now() < until && !signal.aborted) {
        await sleep(interval, signal);
        interval = Math.min(interval * 2, LINK_POLL_MAX_MS);
        const asked = await deps.platform.credentials(issued.card.id);
        if (asked.kind === "ok") {
            current = await takeCard(deps, current.row, asked.value.card, asked.value.credentials);
        } else if (asked.kind === "refused") {
            const read = await deps.platform.cards([issued.card.id]);
            const card = read.kind === "ok" ? read.value.cards.find((candidate) => candidate.id === issued.card.id) : undefined;
            if (card !== undefined) {
                current = await takeCard(deps, current.row, card, undefined);
            }
            break;
        }
    }
    return current;
};

// The answer for a card the platform made, wherever it stands.
const cardAnswer = (deps: IssueDeps, held: { readonly row: CardPurchaseRow; readonly names?: CardNames }): CliAnswer => {
    const { row, names } = held;
    if (names !== undefined) {
        toldCard(deps, "issued", row);
        return jsonAnswer(200, handedOver(row, names));
    }
    if (row.status === "pending") {
        deps.reconcile?.();
        return jsonAnswer(202, {
            purchase: row.id,
            status: "pending",
            rail: row.rail,
            merchant: row.merchantHost,
            amount: formatMoney(row.amountMinor, row.currency),
            ...opt("approvalUrl", row.approvalUrl),
            note: "Link asks the owner to approve this card in Link's own app, and they have not yet. No card details exist until they do. `wallet cards` shows it, with the names to type, once they have.",
        });
    }
    toldCard(deps, row.status === "used" ? "used" : row.status === "expired" ? "expired" : row.status === "canceled" ? "canceled" : "failed", row);
    const because = row.reason === undefined ? "" : ` (${row.reason})`;
    return refusalAnswer(
        409,
        `card_${row.status}`,
        row.status === "failed" ? `The card could not be made${because}: no card exists and nothing was charged.` : `The card is ${row.status}${because}: there is nothing to type.`,
    );
};

/** Makes the approved card and hands it over, or says why not. */
export const issueApproved = async (deps: IssueDeps, purchase: AskedPurchase, approved: CardApproved, signal: AbortSignal): Promise<CliAnswer> => {
    if (approved.approvalId === undefined) {
        return refusalAnswer(
            428,
            "approval_required",
            "The owner's yes carried no approval made on the platform (an editor from before card purchases, or a yes given somewhere that cannot make one), and the platform makes no card without it. No card was made: ask again with the same command once the owner can approve it in their editor.",
        );
    }
    let row: CardPurchaseRow;
    try {
        row = await deps.store.open(purchase, { by: approved.by, approvalId: approved.approvalId });
    } catch (error) {
        return refusalAnswer(500, "record_unwritable", `The purchase could not be recorded, so no card was asked for: ${errorMessage(error)}.`);
    }
    const issued = await deps.platform.issue({
        approvalId: approved.approvalId,
        purchaseId: row.id,
        rail: purchase.rail,
        merchantUrl: purchase.merchantUrl,
        amountMinor: purchase.amountMinor,
        currency: purchase.currency,
        ...opt("why", purchase.why),
        conversationId: purchase.conversationId,
    });
    if (issued.kind === "unreached") {
        await deps.store.update(row.id, { status: "uncertain", reason: issued.message }).catch((error: Error) => deps.warn("wallet cards: an uncertain card could not be recorded as such", error));
        toldCard(deps, "uncertain", row, issued.message);
        deps.reconcile?.();
        return refusalAnswer(
            502,
            "uncertain",
            `The platform did not answer (${issued.message}), so whether it made the card is not known yet. Do not run the command again: the sandbox asks the platform what became of purchase ${row.id}, and \`wallet cards\` shows it, with the names to type if a card was made.`,
        );
    }
    if (issued.kind === "refused") {
        const reason = issued.message.slice(0, 300);
        await deps.store.update(row.id, { status: "failed", reason }).catch((error: Error) => deps.warn("wallet cards: a refused card could not be recorded", error));
        toldCard(deps, "failed", row, reason);
        return refusalAnswer(issued.status === 428 ? 428 : issued.status >= 500 ? 502 : 409, issued.status === 428 ? "approval_required" : "card_refused", `${issued.message} No card was made.`);
    }
    try {
        const held = issued.value.card.status === "pending" ? await waitForLink(deps, row, issued.value, signal) : await takeCard(deps, row, issued.value.card, issued.value.credentials);
        return cardAnswer(deps, held);
    } catch (error) {
        // The card exists at the platform; only this sandbox's record of it failed. Reconciling picks it up from there.
        deps.warn("wallet cards: a card the platform made could not be recorded here", error instanceof Error ? error : new Error(errorMessage(error)));
        deps.reconcile?.();
        return refusalAnswer(500, "record_unwritable", `The platform made card ${issued.value.card.last4 === undefined ? "" : `…${issued.value.card.last4} `}but this sandbox could not record it, so its details were not kept. \`wallet cards\` shows it once the sandbox catches up; do not ask for another.`);
    }
};
