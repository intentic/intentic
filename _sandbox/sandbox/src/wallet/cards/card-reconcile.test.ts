import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import type { IssueDeps } from "./card-issue.js";
import { reconcileCards } from "./card-reconcile.js";
import { createCardSecrets } from "../../secrets/cards/card-secrets.js";
import { type CardPurchaseRow, patchedRow, purchaseMoves, usdCardCentsToday } from "./card-store.js";
import { CARD_DETAILS, fakePlatform, memoryCardStore, moveCard } from "./cards.testing.js";

const NOW = Date.parse("2026-12-21T12:00:00Z");

const row = (over: Partial<CardPurchaseRow> = {}): CardPurchaseRow => ({
    id: "abc123def456",
    at: NOW - 60_000,
    rail: "issuing",
    merchantUrl: "https://shop.example/checkout",
    merchantHost: "shop.example",
    amount: "23.40",
    amountMinor: 2340,
    currency: "eur",
    limit: "23.87",
    status: "live",
    conversationId: "conv-1",
    ...over,
});

const harness = (rows: readonly CardPurchaseRow[], now = NOW) => {
    const platform = fakePlatform(() => now);
    const store = memoryCardStore(rows, () => now);
    const secrets = createCardSecrets(() => now);
    const audited: AuditEvent[] = [];
    const deps: IssueDeps = { platform, store, secrets, audit: (event) => void audited.push(event), warn: () => {}, now: () => now };
    return { deps, platform, store, secrets, audited };
};

// A card the fake platform made for the row, in this status.
const madeFor = (platform: ReturnType<typeof fakePlatform>, purchase: CardPurchaseRow, status: "live" | "used" | "canceled" | "expired" | "failed" | "pending") => {
    platform.made.set("ic_9", {
        id: "ic_9",
        purchaseId: purchase.id,
        rail: purchase.rail,
        status,
        merchantHost: purchase.merchantHost,
        merchantUrl: purchase.merchantUrl,
        amountMinor: purchase.amountMinor,
        limitMinor: 2387,
        currency: purchase.currency,
        last4: "4242",
        expiresAt: new Date(NOW + 10 * 60_000).toISOString(),
        createdAt: new Date(NOW - 60_000).toISOString(),
        approved: "session",
    });
};

it("drops a card's details the moment the platform says it was used, and records it", async () => {
    const purchase = row({ cardId: "ic_9", expiresAt: new Date(NOW + 10 * 60_000).toISOString() });
    const { deps, platform, store, secrets, audited } = harness([purchase]);
    secrets.put({ purchaseId: purchase.id, merchantHost: "shop.example", expiresAt: NOW + 10 * 60_000 }, CARD_DETAILS);
    madeFor(platform, purchase, "live");
    moveCard(platform, "ic_9", "used", { spentMinor: 2340, merchantName: "SHOP EXAMPLE" });
    expect(await reconcileCards(deps)).toEqual({ closed: 1, open: 0 });
    expect(store.rows[0]).toMatchObject({ status: "used", spentMinor: 2340, merchantName: "SHOP EXAMPLE" });
    expect(secrets.holds(purchase.id)).toBe(false);
    expect(audited.map((event) => event.action)).toEqual(["wallet.card.used"]);
});

it("takes a live card's details again after a restart emptied the daemon's memory", async () => {
    const purchase = row({ cardId: "ic_9" });
    const { deps, platform, secrets } = harness([purchase]);
    madeFor(platform, purchase, "live");
    expect(await reconcileCards(deps)).toEqual({ closed: 0, open: 1 });
    expect(secrets.holds(purchase.id)).toBe(true);
    expect(platform.asked).toContainEqual({ route: "credentials", ids: ["ic_9"] });
});

it("closes a purchase the platform made no card for once its approval can no longer make one, and never asks for one", async () => {
    const fresh = row({ id: "fresh0000001", status: "uncertain", at: NOW - 60_000 });
    const stale = row({ id: "stale0000001", status: "issuing", at: NOW - 16 * 60_000 });
    const { deps, platform, store, audited } = harness([fresh, stale]);
    expect(await reconcileCards(deps)).toEqual({ closed: 1, open: 1 });
    expect(store.rows.map((each) => each.status)).toEqual(["uncertain", "failed"]);
    expect(platform.issued).toEqual([]);
    expect(audited.map((event) => event.action)).toEqual(["wallet.card.failed"]);
});

it("drops details past the card's usable-until even while the platform cannot be reached", async () => {
    const purchase = row({ expiresAt: new Date(NOW - 1).toISOString() });
    const { deps, platform, secrets } = harness([purchase]);
    secrets.put({ purchaseId: purchase.id, merchantHost: "shop.example", expiresAt: NOW - 1 }, CARD_DETAILS);
    platform.unreachable = true;
    expect(await reconcileCards(deps)).toEqual({ closed: 0, open: 1 });
    expect(secrets.holds(purchase.id)).toBe(false);
});

it("never moves a closed purchase, and counts only dollar purchases that may spend against the caps", () => {
    expect(purchaseMoves("used", "live")).toBe(false);
    expect(purchaseMoves("declined", "issuing")).toBe(false);
    expect(purchaseMoves("live", "used")).toBe(true);
    expect(purchaseMoves("live", "pending")).toBe(false);
    expect(purchaseMoves("uncertain", "live")).toBe(true);
    expect(patchedRow(row({ status: "canceled" }), { status: "live" }).status).toBe("canceled");
    const rows = [
        row({ currency: "usd", amountMinor: 1000, status: "used" }),
        row({ currency: "usd", amountMinor: 500, status: "uncertain", conversationId: "conv-2" }),
        row({ currency: "usd", amountMinor: 700, status: "declined" }),
        row({ currency: "eur", amountMinor: 9000, status: "live" }),
        row({ currency: "usd", amountMinor: 300, status: "live", at: NOW - 24 * 3_600_000 }),
    ];
    expect(usdCardCentsToday(rows, NOW)).toBe(1500);
    expect(usdCardCentsToday(rows, NOW, "conv-2")).toBe(500);
});
