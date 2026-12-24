import {
    apiContract,
    type HostedHoursMeter,
    type HostedMigration as HostedMigrationState,
    type HostedPlanHosted,
    type HostedPlanMachine,
    type HostedPlanState,
} from "@intentic/api-contract";
import { FREE_TIER, type HostedTier, hostedTier, isHostedTierId, PAID_TIERS } from "@intentic/constants";
import { homePath, page, topPath } from "@intentic/sandbox-contract/app-routes";
import { implement, ORPCError } from "@orpc/server";
import type { Config } from "../../../config.js";
import type { OrpcContext } from "../../../context.js";
import { requireUser } from "../../../guards.js";
import { hostedEnabled } from "../hosted.js";
import { HostedAtCapacity } from "../hosted-capacity.js";
import {
    applySubscription,
    entryTier,
    hostedPlanEnabled,
    hostedPrices,
    hostedSlotsOf,
    hostedSlotUse,
    isComped,
    isLiveSubscription,
    isOnPlan,
} from "./hosted-plan.js";
import { HostedMigrationRefused, type MigrationRefusal, migrateHosted } from "../migrate/hosted-migrate.js";
import { StripeError, type StripeGateway, stripeGateway } from "./hosted-plan-stripe.js";
import { freeLeftOf, nextSeatOf, openSeatsOf } from "./plan-change.js";
import { planChangeRoutes, requireOwnedMachine } from "./hosted-plan-changes.orpc.js";
import { planLedgerOf } from "./plan-ledger.js";
import { hostedTierIn, shapeOfRow } from "../hosted-shape.js";
import { accountHoursOf, type HostedBudget, hostedOomsSince, usageResetsAt } from "../hosted-usage.js";
import { DAY_MS } from "../../../durations.js";

const os = implement(apiContract).$context<OrpcContext>();

// Where Stripe sends the browser back: the Billing page, which owns the post-checkout wait and every state's words. It
// is an account page, so Home's frame draws it whichever sandbox the payer had open.
const billingUrl = (context: OrpcContext, plan?: string): string =>
    `${context.config.webOrigin}${homePath(undefined, page.account(`billing`, { query: { plan } }))}`;

// A checkout started from the hosted start page (its `returnTo` names it) goes back there, the tier it was for kept.
const checkoutUrls = (context: OrpcContext, tier: string, backToStart: boolean): { successUrl: string; cancelUrl: string } =>
    backToStart
        ? {
              successUrl: `${context.config.webOrigin}${topPath(`startHosted`, {}, { tier, plan: `welcome` })}`,
              cancelUrl: `${context.config.webOrigin}${topPath(`startHosted`, {}, { tier, plan: `cancelled` })}`,
          }
        : { successUrl: billingUrl(context, `welcome`), cancelUrl: billingUrl(context) };

// The wire form of one kind of hours: what was spent, the ceiling or null where nothing is counted, and when it resets.
const meterOf = (budget: HostedBudget, now: Date): HostedHoursMeter => ({
    kind: budget.kind,
    usedMinutes: budget.usedMinutes,
    allowanceMinutes: budget.metered ? budget.allowanceMinutes : null,
    resetsAt: usageResetsAt(now).toISOString(),
    ...(budget.rampUntil === undefined ? {} : { rampUntil: budget.rampUntil.toISOString() }),
});

// The lane as it applies to one account: slots, machines and the hours each spends, shared by the Billing page, the
// sandbox's own pages and the chat strip so they can't disagree. Every figure is accountHoursOf's, the same read the
// wake and the tick judge by, so the page and the refusal cannot disagree either.
const hostedFor = async (context: OrpcContext, userId: string): Promise<HostedPlanHosted> => {
    const { prisma, config } = context;
    const now = new Date();
    const free = hostedTierIn(config, FREE_TIER.id);
    const [slots, machines, hours, ledger, plan] = await Promise.all([
        hostedSlotsOf(prisma, config, userId),
        prisma.hostedMachine.findMany({
            where: { sandbox: { ownerId: userId } },
            select: {
                id: true,
                region: true,
                wokeAt: true,
                tier: true,
                cpuKind: true,
                cpus: true,
                memoryMb: true,
                volumeGb: true,
                paid: true,
                planTo: true,
                planAt: true,
                sandbox: { select: { id: true, name: true } },
            },
            orderBy: { createdAt: `asc` },
        }),
        accountHoursOf(prisma, config, userId, now),
        planLedgerOf(prisma, config, userId),
        prisma.hostedPlan.findUnique({ where: { userId }, select: { status: true } }),
    ]);
    // Each machine's own week of out-of-memory kills: the machine's, not the account's. And its latest resize, while it
    // runs, for a day after it ended unfinished, and for as long as the plan it was for still waits.
    const weekAgo = new Date(now.getTime() - 7 * DAY_MS);
    const [ooms, resizes] = await Promise.all([
        Promise.all(machines.map((machine) => hostedOomsSince(prisma, machine.sandbox.id, weekAgo))),
        Promise.all(machines.map((machine) => latestResizeOf(context, machine, now))),
    ]);
    const live = isLiveSubscription(plan);
    return {
        slots: [...slots.values()].reduce((sum, count) => sum + count, 0),
        slotsByTier: Object.fromEntries(slots),
        machines: machines.map((machine, index) => {
            const row: HostedPlanMachine = {
                sandboxId: machine.sandbox.id,
                name: machine.sandbox.name,
                region: machine.region,
                wokeAt: machine.wokeAt?.toISOString() ?? null,
                tier: machine.tier,
                // The machine's own numbers, never the rung's: the two part company the moment a migration starts.
                shape: shapeOfRow(machine),
                hours: meterOf(hours.machines.get(machine.sandbox.id) ?? hours.free, now),
                oomsThisWeek: ooms[index] ?? 0,
                paid: live && machine.paid,
            };
            if (machine.planTo !== null && machine.planAt !== null) {
                row.change = { tier: machine.planTo, at: machine.planAt.toISOString() };
            }
            const resize = resizes[index];
            if (resize !== undefined) {
                row.migration = resize;
            }
            return row;
        }),
        freeHours: meterOf(hours.free, now),
        freeTier: { id: free.id, shape: shapeOfRow(free), monthlyHours: free.monthlyHours },
        openSeats: Object.fromEntries(openSeatsOf(ledger.account, ledger.machines)),
        freeLeft: freeLeftOf(ledger.account, ledger.machines),
    };
};

// A resize the sandbox's page should know of: one still running, one that ended unfinished in the last day, or one whose
// plan is still waiting, however long ago it ended: the plan-change job stops trying after a while (hosted-plan-changes.ts),
// and without it the page reads a waiting upgrade as one under way.
const RESIZE_SHOWN_MS = DAY_MS;
const latestResizeOf = async (
    context: OrpcContext,
    machine: { readonly id: string; readonly planTo: string | null },
    now: Date,
): Promise<NonNullable<HostedPlanMachine[`migration`]> | undefined> => {
    // By the machine, whose history is indexed newest first; its rows go with it, so they are the sandbox's too.
    const row = await context.prisma.hostedMigration.findFirst({ where: { hostedMachineId: machine.id }, orderBy: { startedAt: `desc` } });
    if (row === null) {
        return undefined;
    }
    const running = row.finishedAt === null;
    const failed = !running && row.state !== `done`;
    const shownFailure = failed && (row.toTier === machine.planTo || now.getTime() - (row.finishedAt?.getTime() ?? 0) < RESIZE_SHOWN_MS);
    if (!running && !shownFailure) {
        return undefined;
    }
    const { state, toTier, startedAt, error } = migrationStateOf(row);
    const shown: NonNullable<HostedPlanMachine[`migration`]> = { state, toTier, startedAt };
    if (error !== undefined) {
        shown.error = error;
    }
    return shown;
};

// What every answer carries, signed in or not: whether this platform sells a machine at all, and what the cheapest
// rung costs. It rides even on a disabled answer, since it describes the offer to someone who has not bought it.
const planOffer = (config: Config): HostedPlanState => {
    const entry = entryTier(config);
    // Every rung on sale, so the page can offer each one rather than only the cheapest.
    const onSale = PAID_TIERS.filter((tier) => hostedPrices(config).has(tier.id)).map((tier) => tier.id);
    return { enabled: hostedPlanEnabled(config), onPlan: false, priceUsd: entry === undefined ? 0 : entry.tier.priceUsd, onSale };
};

// The whole answer, for `state` and every write that ends by re-reading it. Plan half from the mirror row and comp list
// (hosted-plan.ts owns the rule); hosted half from hostedFor above.
const hostedPlanStateOf = async (context: OrpcContext): Promise<HostedPlanState> => {
    const { config, prisma } = context;
    const base = planOffer(config);
    // Signed out: the page renders the offer; buying starts with the ordinary sign-in.
    if (context.user === null) {
        return base;
    }
    const plan = base.enabled ? await prisma.hostedPlan.findUnique({ where: { userId: context.user.id } }) : null;
    const paid = isOnPlan(plan);
    // The comp list answers only when no paid row does; a comped account that later pays becomes a subscriber first.
    const comped = !paid && base.enabled && (await isComped(prisma, config, context.user.id));
    const onPlan = paid || comped;
    return {
        ...base,
        onPlan,
        ...(comped ? { comped: true } : {}),
        ...(plan !== null
            ? { status: plan.status, renewsAt: plan.currentPeriodEnd.toISOString(), ...(plan.cancelAtPeriodEnd ? { cancelAtPeriodEnd: true } : {}) }
            : {}),
        ...(hostedEnabled(config) ? { hosted: await hostedFor(context, context.user.id) } : {}),
    };
};

const requirePlanEnabled = (context: OrpcContext): void => {
    if (!hostedPlanEnabled(context.config)) {
        throw new ORPCError(`NOT_FOUND`, { message: `the hosted plan is not enabled on this platform` });
    }
};

// Wire status per migration refusal: every one of them means nothing was spent (hosted-migrate.ts).
const MIGRATION_REFUSALS = {
    off: `NOT_FOUND`,
    "no-machine": `NOT_FOUND`,
    busy: `TOO_MANY_REQUESTS`,
    "nothing-to-do": `BAD_REQUEST`,
    "unknown-tier": `BAD_REQUEST`,
    capacity: `SERVICE_UNAVAILABLE`,
} as const satisfies Record<MigrationRefusal, string>;

// A rung named on the wire; anything off the ladder is the caller's mistake, never a 500.
const requireLadderTier = (id: string): HostedTier => {
    if (!isHostedTierId(id)) {
        throw new ORPCError(`BAD_REQUEST`, { message: `there is no machine called ${id}` });
    }
    return hostedTier(id);
};

// A rung that can be BOUGHT; the free one is the lane, and no amount of money adds a slot at it.
const requirePaidTier = (config: Config, id: string): HostedTier => {
    const tier = requireLadderTier(id);
    if (!hostedPrices(config).has(tier.id)) {
        throw new ORPCError(`BAD_REQUEST`, { message: `${tier.name} is not something this platform sells slots at` });
    }
    return tier;
};

/** One migration as the wire carries it; the page watches `state` and reads `error` when it stops. */
const migrationStateOf = (row: {
    id: string;
    sandboxId: string;
    kind: string;
    state: string;
    fromTier: string;
    toTier: string;
    startedAt: Date;
    finishedAt: Date | null;
    error: string | null;
}): HostedMigrationState => ({
    id: row.id,
    sandboxId: row.sandboxId,
    kind: row.kind === `move` ? `move` : `resize`,
    state: row.state as HostedMigrationState[`state`],
    fromTier: row.fromTier,
    toTier: row.toTier,
    startedAt: row.startedAt.toISOString(),
    ...(row.finishedAt === null ? {} : { finishedAt: row.finishedAt.toISOString() }),
    ...(row.error === null ? {} : { error: row.error }),
});

// A second checkout on the plan would be a second subscription; upsert-by-user keeps one row instead. One whose charge
// Stripe is still retrying is live too: its card is the way on, never another subscription beside it.
const requireNoSubscription = (plan: { status: string } | null): void => {
    if (isOnPlan(plan)) {
        throw new ORPCError(`CONFLICT`, { message: `you are already on the hosted plan` });
    }
    if (isLiveSubscription(plan)) {
        throw new ORPCError(`PRECONDITION_FAILED`, { message: `the last payment did not go through; update the card on Stripe first`, data: { reason: `card` } });
    }
};

// The sandbox a first plan is for, carried on the checkout to its completed event, which upgrades it as soon as the
// payment lands (hosted-plan.routes.ts). Nothing for a plan bought for a sandbox not made yet.
const checkoutMetadataOf = async (context: OrpcContext, userId: string, tier: string, sandboxId?: string): Promise<Record<string, string>> => {
    if (sandboxId === undefined) {
        return {};
    }
    await requireOwnedMachine(context, userId, sandboxId);
    return { sandboxId, tier };
};

// A finished move on the earlier two-step form: on a paid rung it took one of the plans the account pays for, on Free it
// gave its plan back, and either way any change that was waiting is over.
const settleMove = async <Row extends { state: string }>(context: OrpcContext, sandboxId: string, row: Row, tier: HostedTier): Promise<Row> => {
    if (row.state === `done`) {
        await context.prisma.hostedMachine.update({ where: { sandboxId }, data: { paid: tier.priceUsd > 0, planTo: null, planAt: null } });
    }
    return row;
};

// The browser half of the plan: Billing page state, Stripe-hosted doors, and the one write the platform makes itself
// (slots). Checkout carries the user id as client_reference_id; the webhook turns a completed payment into a plan row.
export const hostedPlanRoutes = (gateway?: StripeGateway) => {
    const stripe = (context: OrpcContext): StripeGateway => gateway ?? stripeGateway(context.config.hostedPlan);
    // A refusal from Stripe is a bad gateway with Stripe's own words, never an unhandled 500: the words are what tells
    // the buyer it is not their card and the operator which knob is wrong.
    const throughStripe = async <T>(work: () => Promise<T>): Promise<T> => {
        try {
            return await work();
        } catch (error) {
            if (error instanceof StripeError) {
                throw new ORPCError(`BAD_GATEWAY`, { message: error.message });
            }
            throw error;
        }
    };
    return {
        state: os.hostedPlan.state.handler(({ context }) => hostedPlanStateOf(context)),
        checkout: os.hostedPlan.checkout.handler(async ({ context, input }) => {
            const { config, prisma } = context;
            const user = requireUser(context);
            requirePlanEnabled(context);
            // Named rung, or the cheapest on sale. The `undefined` branch is guaranteed away by requirePlanEnabled,
            // which is the same question: a platform selling nothing has no checkout.
            const asked = input?.tier === undefined ? entryTier(config) : { tier: requirePaidTier(config, input.tier), priceId: `` };
            if (asked === undefined) {
                throw new ORPCError(`NOT_FOUND`, { message: `the hosted plan is not enabled on this platform` });
            }
            const entry = { tier: asked.tier, priceId: asked.priceId === `` ? (hostedPrices(config).get(asked.tier.id) as string) : asked.priceId };
            const plan = await prisma.hostedPlan.findUnique({ where: { userId: user.id }, select: { status: true, stripeCustomerId: true } });
            requireNoSubscription(plan);
            return throughStripe(async () =>
                stripe(context).checkoutSession({
                    priceId: entry.priceId,
                    clientReferenceId: user.id,
                    customerEmail: user.email,
                    // A resubscriber is the same Stripe customer they were: one invoice history, one portal.
                    ...(plan === null ? {} : { customer: plan.stripeCustomerId }),
                    ...checkoutUrls(context, entry.tier.id, input?.returnTo !== undefined),
                    metadata: await checkoutMetadataOf(context, user.id, entry.tier.id, input?.sandboxId),
                }),
            );
        }),
        portal: os.hostedPlan.portal.handler(async ({ context }) => {
            const { prisma } = context;
            const user = requireUser(context);
            requirePlanEnabled(context);
            const plan = await prisma.hostedPlan.findUnique({ where: { userId: user.id } });
            if (plan === null) {
                throw new ORPCError(`NOT_FOUND`, { message: `no plan to manage` });
            }
            return throughStripe(() => stripe(context).portalSession(plan.stripeCustomerId, billingUrl(context)));
        }),
        // The earlier two-step form's slot count at one rung, refused below the sandboxes whose plan it bills next month;
        // prorated on Stripe and mirrored at once. Today's editor uses reserve/release (hosted-plan-changes.orpc.ts).
        setSlots: os.hostedPlan.setSlots.handler(async ({ context, input }) => {
            const { config, prisma } = context;
            const user = requireUser(context);
            requirePlanEnabled(context);
            const tier = requirePaidTier(config, input.tier);
            const plan = await prisma.hostedPlan.findUnique({ where: { userId: user.id }, include: { items: true } });
            if (!isOnPlan(plan) || plan === null) {
                throw new ORPCError(`PRECONDITION_FAILED`, { message: `subscribe to the hosted plan first` });
            }
            const standing = (await planLedgerOf(prisma, config, user.id)).machines.filter((machine) => nextSeatOf(machine) === tier.id).length;
            if (input.quantity < standing) {
                throw new ORPCError(`BAD_REQUEST`, {
                    message: `${standing} of your sandboxes are on ${tier.name}; move one down a rung before giving up its slot`,
                });
            }
            const priceId = hostedPrices(config).get(tier.id);
            if (priceId === undefined) {
                throw new ORPCError(`NOT_FOUND`, { message: `${tier.name} is not on sale on this platform` });
            }
            // Every rung's item in one update: Stripe's own answer is then the whole picture the mirror writes.
            const existing = plan.items.find((item) => item.tier === tier.id);
            const updated = await throughStripe(() =>
                stripe(context).setItems(plan.stripeSubscriptionId, [
                    { ...(existing === undefined ? {} : { itemId: existing.stripeItemId }), priceId, quantity: input.quantity },
                ]),
            );
            await applySubscription(prisma, config, updated, { userId: user.id });
            return hostedPlanStateOf(context);
        }),
        /* MOVES ONE SANDBOX'S MACHINE ONTO A SLOT AT ANOTHER RUNG. The slot must already be bought (setSlots), which
         * is what keeps money and machines two separate, separately reversible acts: a migration that rolls back
         * leaves a paid-for empty slot, never a charge with nothing behind it. */
        changeTier: os.hostedPlan.changeTier.handler(async ({ context, input }) => {
            const { config, logger, prisma } = context;
            const user = requireUser(context);
            const tier = requireLadderTier(input.tier);
            const machine = await prisma.hostedMachine.findUnique({
                where: { sandboxId: input.sandboxId },
                include: { sandbox: { select: { ownerId: true, token: true, owner: { select: { email: true } } } } },
            });
            if (machine === null || machine.sandbox.ownerId !== user.id) {
                throw new ORPCError(`NOT_FOUND`, { message: `you have no hosted sandbox by that id` });
            }
            const { left } = await hostedSlotUse(prisma, config, user.id, tier.id, input.sandboxId);
            if (left <= 0) {
                throw new ORPCError(`PRECONDITION_FAILED`, {
                    message: tier.priceUsd === 0 ? `you have no free slot left` : `buy a ${tier.name} slot first`,
                });
            }
            try {
                const row = await migrateHosted(prisma, config, logger, machine, { tier: tier.id }, user.email.toLowerCase());
                return migrationStateOf(await settleMove(context, input.sandboxId, row, tier));
            } catch (error) {
                if (error instanceof HostedMigrationRefused) {
                    throw new ORPCError(MIGRATION_REFUSALS[error.code], { message: error.message });
                }
                // No host with room for the bigger machine: never this caller's fault (hosted-capacity.ts).
                if (error instanceof HostedAtCapacity) {
                    throw new ORPCError(`SERVICE_UNAVAILABLE`, { message: error.message });
                }
                // Anything else ended a run that had started, which hosted-migrate.ts has undone where it could and
                // recorded: said in its own words, as every other route that changes a hosted machine does, never a bare 500.
                throw new ORPCError(`BAD_GATEWAY`, { message: error instanceof Error ? error.message : `changing the machine failed` });
            }
        }),
        ...planChangeRoutes({ stripe, stateOf: hostedPlanStateOf, requireEnabled: requirePlanEnabled }),
    };
};
