import { FREE_TIER, PAID_TIERS, type HostedTier } from "@intentic/constants";
import type { PrismaClient } from "@intentic/prisma";
import { unstubbed } from "@intentic/testing";
import { configSchema } from "../../../config.js";
import type { StripeGateway, StripeSubscription } from "./hosted-plan-stripe.js";
import { decidePlanChange } from "./plan-change.js";
import { carryOutPlanChange, PlanRefused } from "./plan-ledger.js";

// What reaches Stripe for a decision: the exact items, proration and renewal-date end, and the row written after it.

const NOW = new Date(`2026-11-26T12:00:00Z`);
const RENEWAL = new Date(`2026-12-26T12:00:00Z`);
const paidRung = (index: number): HostedTier => {
    const tier = PAID_TIERS[index];
    if (tier === undefined) {
        throw new Error(`these tests need a ladder with two paid rungs`);
    }
    return tier;
};
const STANDARD = paidRung(0);
const MAX = paidRung(1);

const config = configSchema.parse({
    database: { url: `postgres://x` },
    betterAuth: { secret: `s` },
    webOrigin: `https://app.test`,
    hosted: { perUser: 1 },
    hostedPlan: { stripeSecretKey: `sk_test`, stripePrices: PAID_TIERS.map((tier) => `${tier.id}=price_${tier.id}`).join(`,`) },
});

interface Machine {
    sandboxId: string;
    tier: string;
    paid: boolean;
    planTo: string | null;
    planAt: Date | null;
}

// One owner with a live subscription holding `items`, and these sandboxes; every write lands on the arrays.
const ledger = (items: { tier: string; quantity: number }[], machines: Machine[]) => {
    const plan = {
        id: `plan-1`,
        userId: `u1`,
        stripeCustomerId: `cus_1`,
        stripeSubscriptionId: `sub_1`,
        status: `active`,
        currentPeriodEnd: RENEWAL,
        cancelAtPeriodEnd: false,
        items: items.map((item) => ({ ...item, stripeItemId: `si_${item.tier}` })),
    };
    const updates: { where: { sandboxId: string }; data: Partial<Machine> }[] = [];
    const client = {
        $executeRaw: jest.fn(async () => 0),
        user: { findUnique: jest.fn(async () => ({ email: `owner@example.com` })) },
        hostedPlan: {
            findUnique: jest.fn(async () => plan),
            upsert: jest.fn(async () => plan),
        },
        hostedPlanItem: { upsert: jest.fn(async () => ({})), deleteMany: jest.fn(async () => ({ count: 0 })) },
        hostedMachine: {
            findMany: jest.fn(async () => machines.map((machine) => ({ ...machine, sandbox: { name: machine.sandboxId } }))),
            update: jest.fn(async (args: { where: { sandboxId: string }; data: Partial<Machine> }) => {
                updates.push(args);
                return {};
            }),
            updateMany: jest.fn(async () => ({ count: 0 })),
        },
    };
    const transaction = jest.fn(async (work: (tx: typeof client) => Promise<object>) => work(client));
    // SAFETY: a fake of exactly the delegates the ledger reads and writes (the plan, its items, the machines, the user
    // and the lock), its transaction running the callback on that same fake; any other member throws by name.
    const prisma = unstubbed<PrismaClient>(`prisma`, { ...client, $transaction: transaction } as never);
    return { prisma, updates };
};

const answered: StripeSubscription = {
    id: `sub_1`,
    customer: `cus_1`,
    status: `active`,
    currentPeriodEnd: RENEWAL,
    cancelAtPeriodEnd: false,
    items: [],
};

const machine = (sandboxId: string, tier: string, extra: Partial<Machine> = {}): Machine => ({
    sandboxId,
    tier,
    paid: tier !== FREE_TIER.id,
    planTo: null,
    planAt: null,
    ...extra,
});

// `sandboxId` asked onto `tier`, on the rows given: what Stripe was sent, and what was written to the rows.
const carriedOut = async (items: { tier: string; quantity: number }[], machines: Machine[], sandboxId: string, tier: string) => {
    const setItems = jest.fn<StripeGateway[`setItems`]>(async () => answered);
    const { prisma, updates } = ledger(items, machines);
    const refused = await carryOutPlanChange(prisma, config, unstubbed<StripeGateway>(`stripe`, { setItems }), `u1`, sandboxId, (read) =>
        decidePlanChange(read.account, read.machines, sandboxId, tier, NOW),
    ).then(
        () => undefined,
        (error: unknown) => error,
    );
    return { sent: setItems.mock.calls, updates, refused };
};

describe(`carrying out a plan change`, () => {
    it(`upgrades by raising the tier's quantity, prorated, then marks the sandbox paid with its resize due`, async () => {
        const { sent, updates } = await carriedOut(
            [{ tier: STANDARD.id, quantity: 1 }],
            [machine(`a`, STANDARD.id), machine(`b`, FREE_TIER.id)],
            `b`,
            STANDARD.id,
        );
        expect(sent).toEqual([
            [
                `sub_1`,
                [{ itemId: `si_${STANDARD.id}`, priceId: `price_${STANDARD.id}`, quantity: 2 }],
                { proration: `create_prorations`, cancelAtPeriodEnd: false },
            ],
        ]);
        expect(updates).toEqual([{ where: { sandboxId: `b` }, data: { paid: true, planTo: STANDARD.id, planAt: NOW } }]);
    });

    it(`raises one tier's item and deletes the one a downgrade empties`, async () => {
        const { sent } = await carriedOut(
            [
                { tier: MAX.id, quantity: 1 },
                { tier: STANDARD.id, quantity: 1 },
            ],
            [machine(`a`, MAX.id), machine(`b`, STANDARD.id)],
            `a`,
            STANDARD.id,
        );
        expect(sent).toEqual([
            [
                `sub_1`,
                [
                    { itemId: `si_${MAX.id}`, priceId: `price_${MAX.id}`, quantity: 0 },
                    { itemId: `si_${STANDARD.id}`, priceId: `price_${STANDARD.id}`, quantity: 2 },
                ],
                { proration: `none`, cancelAtPeriodEnd: false },
            ],
        ]);
    });

    it(`ends the subscription at renewal, touching no item, when the last paid sandbox is scheduled to Free`, async () => {
        const { sent, updates } = await carriedOut([{ tier: STANDARD.id, quantity: 1 }], [machine(`a`, STANDARD.id)], `a`, FREE_TIER.id);
        expect(sent).toEqual([[`sub_1`, [], { proration: `none`, cancelAtPeriodEnd: true }]]);
        expect(updates).toEqual([{ where: { sandboxId: `a` }, data: { paid: true, planTo: FREE_TIER.id, planAt: RENEWAL } }]);
    });

    it(`writes nothing at all for a refusal`, async () => {
        const { sent, updates, refused } = await carriedOut([{ tier: STANDARD.id, quantity: 1 }], [machine(`a`, STANDARD.id)], `a`, STANDARD.id);
        expect(refused).toBeInstanceOf(PlanRefused);
        expect([sent, updates]).toEqual([[], []]);
    });
});
