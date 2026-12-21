import type { WalletCardRow } from "@intentic/api-contract/ingress";
import type { CardAuditKind } from "./card-audit.js";
import { type IssueDeps, takeCard, toldCard } from "./card-issue.js";
import { type CardPurchaseRow, type CardPurchaseStatus, purchaseOpen } from "./card-store.js";

/* WHAT BECAME OF EACH CARD (2026-12-21). A card's fate is the rail's, and the platform hears it (Stripe's authorization
 * webhooks, Link's spend request): used, cancelled, expired. This sandbox asks the platform (ingress `walletCards`, by
 * purchase id) about every purchase still open here, on a light timer while any is, at boot, and before `wallet cards`
 * answers, and:
 *   - moves the row to what the platform says, dropping a card's details the moment it is no longer live;
 *   - picks up the details of a card that went live since (a Link card the owner approved in Link), or that the daemon
 *     held before a restart, while it is live;
 *   - closes a purchase the platform has no card for once the approval it was asked with can no longer make one (its
 *     life on the platform is ten minutes; a margin is added), as `failed`: nothing exists to charge;
 *   - drops a card's details past its usable-until time whatever the platform says, or whether it answers at all.
 * Nothing here ever asks for a card. */

// How often the timer looks while a purchase is open: cards live minutes, so their end is noticed within this.
const RECONCILE_EVERY_MS = 30_000;
// How long a purchase the platform has no card for may still get one: the approval's life (wallet-rules APPROVAL_TTL_MS)
// and a margin for a slow platform.
const UNMADE_AFTER_MS = 15 * 60_000;

export interface CardReconcileResult {
    readonly closed: number;
    readonly open: number;
}

// The trail's record of a purchase that closed, by where it closed.
const closedKind = (status: CardPurchaseStatus): CardAuditKind | undefined =>
    status === "used" || status === "canceled" || status === "expired" || status === "failed" ? status : undefined;

// The platform's card for a row: by purchase id where the platform says it, else by the card id the row holds.
const platformCardFor = (row: CardPurchaseRow, cards: readonly WalletCardRow[]): WalletCardRow | undefined =>
    cards.find((card) => card.purchaseId === row.id) ?? (row.cardId === undefined ? undefined : cards.find((card) => card.id === row.cardId));

// One row brought up to the platform's word; whether it closed.
const reconcileRow = async (deps: IssueDeps, row: CardPurchaseRow, card: WalletCardRow | undefined, now: number): Promise<boolean> => {
    if (card === undefined) {
        if ((row.status === "issuing" || row.status === "uncertain") && now - row.at > UNMADE_AFTER_MS) {
            const reason = "the platform made no card for it, and its approval can no longer make one";
            await deps.store.update(row.id, { status: "failed", reason });
            toldCard(deps, "failed", row, reason);
            return true;
        }
        return false;
    }
    if (card.status === "live" && !deps.secrets.holds(row.id)) {
        const asked = await deps.platform.credentials(card.id);
        const held = await takeCard(deps, row, asked.kind === "ok" ? asked.value.card : card, asked.kind === "ok" ? asked.value.credentials : undefined);
        if (held.names !== undefined && row.status !== "live") {
            toldCard(deps, "issued", held.row);
        }
        return !purchaseOpen(held.row.status);
    }
    const held = await takeCard(deps, row, card, undefined);
    if (purchaseOpen(held.row.status)) {
        return false;
    }
    deps.secrets.drop(row.id);
    const kind = closedKind(held.row.status);
    if (kind !== undefined && held.row.status !== row.status) {
        toldCard(deps, kind, held.row);
    }
    return true;
};

/** One pass over the open purchases. */
export const reconcileCards = async (deps: IssueDeps): Promise<CardReconcileResult> => {
    const now = (deps.now ?? Date.now)();
    const rows = await deps.store.all();
    const open = rows.filter((row) => purchaseOpen(row.status));
    // Details past their card's usable-until are dropped here, whatever the platform answers or whether it does.
    for (const row of rows) {
        const until = row.expiresAt === undefined ? undefined : Date.parse(row.expiresAt);
        if (deps.secrets.holds(row.id) && (!purchaseOpen(row.status) || (until !== undefined && until <= now))) {
            deps.secrets.drop(row.id);
        }
    }
    if (open.length === 0) {
        return { closed: 0, open: 0 };
    }
    const asked = await deps.platform.cards(open.slice(0, 200).map((row) => row.id));
    const cards = asked.kind === "ok" ? asked.value.cards : undefined;
    if (cards === undefined) {
        return { closed: 0, open: open.length };
    }
    let closed = 0;
    for (const row of open) {
        try {
            if (await reconcileRow(deps, row, platformCardFor(row, cards), now)) {
                closed += 1;
            }
        } catch (error) {
            deps.warn(`wallet cards: purchase ${row.id} could not be reconciled; the next pass tries again`, error instanceof Error ? error : new Error(String(error)));
        }
    }
    return { closed, open: open.length - closed };
};

export interface CardReconciler {
    readonly run: () => Promise<CardReconcileResult>;
    // Arms the timer where it is not armed: a purchase was just left open.
    readonly kick: () => void;
    readonly stop: () => void;
}

// `depsOf` is read per pass: the card details live in the secrets slice, composed beside this one.
export const createCardReconciler = (depsOf: () => IssueDeps, everyMs = RECONCILE_EVERY_MS): CardReconciler => {
    let running: Promise<CardReconcileResult> | undefined;
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    const arm = (): void => {
        if (timer !== undefined || stopped) {
            return;
        }
        timer = setTimeout(() => {
            timer = undefined;
            void run().catch((error: Error) => depsOf().warn("wallet cards: reconciling open purchases failed; the next pass tries again", error));
        }, everyMs);
        timer.unref();
    };
    const run = (): Promise<CardReconcileResult> => {
        running ??= reconcileCards(depsOf())
            .then((result) => {
                if (result.open > 0) {
                    arm();
                }
                return result;
            })
            .finally(() => {
                running = undefined;
            });
        return running;
    };
    return {
        run,
        kick: arm,
        stop: () => {
            stopped = true;
            clearTimeout(timer);
            timer = undefined;
        },
    };
};
