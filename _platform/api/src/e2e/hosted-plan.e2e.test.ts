import { createHash, createHmac, randomBytes } from "node:crypto";
import type { HostedPlanState } from "@intentic/api-contract";
import { PrismaClient } from "@intentic/prisma";
import { FREE_TIER, type HostedTier, PAID_TIERS } from "@intentic/constants";
import { e2eTier } from "@intentic/testing/e2e";
import { type FakeFly, installFakeFly } from "@intentic/testing/fly-fake";
import { type FakeStripe, startFakeStripe } from "@intentic/testing/stripe-fake";
import { PrismaPg } from "@prisma/adapter-pg";
import type { Logger } from "pino";
import { waitFor, stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { createApp } from "../app.js";
import type { Auth } from "../auth.js";
import { configSchema, type Config } from "../config.js";
import { testIngressConfig } from "../testing.js";
import { sandboxHostname } from "../sandbox/reachability.js";
import { hostedSlotsOf } from "../sandbox/hosted/plan/hosted-plan.js";
import { standingSubjectHash } from "../sandbox/hosted/abuse/carried-standing.js";
import { DAY_MS } from "../durations.js";
import { POSTGRES_START_MS, startPostgres, type TestPostgres } from "./postgres.testing.js";

// Runs the real api and router on real Postgres, Stripe stood in for at its one seam: checkout to webhook to mirrored
// row to entitlement read back. Hermetic (Docker only, no secret); the gated tier covers Stripe's own shapes.
const tier = e2eTier(`the hosted plan, end to end: the real api on Postgres, Stripe stood in for`, { enabledBy: `INTENTIC_E2E_HERMETIC` });

const API_ORIGIN = `http://api.test`;
const WEB_ORIGIN = `http://web.test`;
const BETTER_AUTH_SECRET = `hosted-plan-e2e-secret`;
// An http api origin means Better Auth's plain cookie name, no __Secure- prefix.
const SESSION_COOKIE = `better-auth.session_token`;
const STRIPE = { secretKey: `sk_test_e2e_hosted_plan`, webhookSecret: `whsec_e2e_hosted_plan`, priceId: `price_e2e_hosted` };
// The cheapest rung on sale, and the free plan's own ceiling: the boot check compares Stripe's amount against
// what the rung advertises, so a figure typed here would fail the run rather than the code.
const ENTRY = PAID_TIERS[0] as HostedTier;
const MONTHLY_HOURS = FREE_TIER.monthlyHours;

const logger = { child: () => logger, info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } as unknown as Logger;

const configFor = (databaseUrl: string, stripeApiUrl: string): Config =>
    configSchema.parse({
        database: { url: databaseUrl, poolMax: 5 },
        betterAuth: { secret: BETTER_AUTH_SECRET },
        secrets: { key: `` },
        webOrigin: WEB_ORIGIN,
        google: { clientId: ``, clientSecret: `` },
        email: { apiKey: ``, from: `` },
        intenticCloudflare: { apiToken: ``, zone: `intentic.dev`, reapDryRun: `true` },
        ingress: testIngressConfig,
        // The hosted lane on, so the offer, wake and slot gate exist; Fly itself is answered by the stub below.
        // The ramp off: every person here is seeded minutes old, and this suite's arithmetic is the month's.
        hosted: { flyApiToken: `fly-e2e`, flyOrg: `e2e`, monthlyHours: MONTHLY_HOURS, perUser: 1, newAccountDays: 0, abuseMinutes: 0 },
        hostedPlan: {
            stripeSecretKey: STRIPE.secretKey,
            stripeWebhookSecret: STRIPE.webhookSecret,
            stripePrices: `${ENTRY.id}=${STRIPE.priceId}`,
            stripeApiUrl,
        },
        api: { url: API_ORIGIN, port: 6480, host: `127.0.0.1`, httpsKey: ``, httpsCert: `` },
        log: { level: `silent`, pretty: `false` },
    });

interface Person {
    readonly id: string;
    readonly email: string;
    readonly cookie: string;
}

// Better Auth's session cookie exactly as the server signs it (better-call signCookieValue).
const sessionCookie = (token: string): string =>
    `${SESSION_COOKIE}=${token}.${createHmac(`sha256`, BETTER_AUTH_SECRET).update(token).digest(`base64`)}`;

// Signed up with Google, as an account must be for the free lanes this suite meters (free-lane.ts); its subject is
// `google-subject-<name>`, which the erase below carries the account's standing on.
const seedPerson = async (prisma: PrismaClient, name: string): Promise<Person> => {
    const id = `e2e-${name}`;
    const email = `${name}@e2e.intentic.dev`;
    const token = randomBytes(24).toString(`base64url`);
    await prisma.user.create({ data: { id, email, name, emailVerified: true } });
    await prisma.account.create({ data: { id: `account-${id}`, accountId: `google-subject-${name}`, providerId: `google`, userId: id } });
    await prisma.session.create({ data: { id: `session-${id}`, token, userId: id, expiresAt: new Date(Date.now() + DAY_MS) } });
    return { id, email, cookie: sessionCookie(token) };
};

// A sandbox with a hosted machine under it, asleep with no open stretch, using the same digest-derived ids the api
// mints. Fly is given the same app, volume and machine: a migration snapshots the disk the row names, and a provider
// that never heard of it answers 404 rather than moving anything.
const seedHostedSandbox = async (prisma: PrismaClient, fly: FakeFly, owner: Person, name: string): Promise<{ id: string; token: string }> => {
    const token = randomBytes(16).toString(`base64url`);
    const digest = createHash(`sha256`).update(token).digest(`hex`);
    const appName = `e2e-${digest.slice(0, 10)}`;
    const machineId = `m-${digest.slice(0, 8)}`;
    const volumeId = `vol-${digest.slice(0, 8)}`;
    const region = `iad`;
    const sandbox = await prisma.sandbox.create({
        data: { name, ownerId: owner.id, token, tokenDigest: digest, tunnelId: digest.slice(0, 12), lastSeenAt: new Date() },
        select: { id: true },
    });
    await prisma.hostedMachine.create({
        data: {
            sandboxId: sandbox.id,
            // The free rung's own shape, read from the ladder: a machine row states what it is, and a figure typed
            // here would describe a machine the product does not hand out.
            tier: FREE_TIER.id,
            cpuKind: FREE_TIER.cpuKind,
            cpus: FREE_TIER.cpus,
            memoryMb: FREE_TIER.memoryMb,
            volumeGb: FREE_TIER.volumeGb,
            appName,
            machineId,
            volumeId,
            region,
        },
    });
    fly.apps.add(appName);
    fly.volumes.set(volumeId, { id: volumeId, app: appName, region, sizeGb: FREE_TIER.volumeGb, state: `created`, usedBytes: 2 * 1024 ** 3 });
    // Stopped, because the row it mirrors is asleep: nothing has woken this machine yet.
    fly.machines.set(machineId, {
        id: machineId,
        app: appName,
        region,
        state: `stopped`,
        // The digest it was provisioned on: a tier move keeps it (hosted-migrate.ts), so the move has no state to convert.
        config: { image: `ghcr.io/intentic/sandbox@sha256:${`a`.repeat(64)}` },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
    });
    return { id: sandbox.id, token };
};

/* The shared in-memory Fly (@intentic/testing/fly-fake), with everything else — Stripe's stand-in, the api's own
 * requests — passed through to the real fetch it replaced. A local stub answered `started` to every call, which is
 * fine until a case moves a machine and needs the volume it landed on to exist. */
const stubFly = (): FakeFly => installFakeFly((name, value) => stubGlobal(name, value), { passThrough: globalThis.fetch });

type App = ReturnType<typeof createApp>[`app`];

interface Answer<T> {
    readonly status: number;
    readonly body: T;
}

// An oRPC call through the real HTTP surface, as the browser makes it: the session cookie, JSON in, JSON out.
const rpc = async <T = Record<string, unknown>>(
    app: App,
    path: string,
    opts: { readonly as?: Person; readonly method?: `GET` | `POST`; readonly body?: unknown } = {},
): Promise<Answer<T>> => {
    const response = await app.request(`${API_ORIGIN}/rpc${path}`, {
        method: opts.method ?? `GET`,
        headers: {
            ...(opts.as === undefined ? {} : { cookie: opts.as.cookie }),
            ...(opts.body === undefined ? {} : { "content-type": `application/json` }),
        },
        ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
    });
    const text = await response.text();
    return { status: response.status, body: (text === `` ? undefined : JSON.parse(text)) as T };
};

interface Refusal {
    readonly code: string;
    readonly message: string;
}

const lastCall = (stripe: FakeStripe, method: string, path: string) =>
    stripe.calls.toReversed().find((call) => call.method === method && call.path === path);

describe.skipIf(!tier.runs)(tier.title, () => {
    let postgres: TestPostgres | undefined;
    let prisma: PrismaClient;
    let stripe: FakeStripe;
    let config: Config;
    let app: App;
    let auth: Auth;
    let fly: FakeFly;
    let alice: Person;
    let sandboxId: string;
    let connectToken: string;
    let subscriptionId: string;
    let customerId: string;

    const state = (as?: Person) => rpc<HostedPlanState>(app, `/hosted-plan`, { as });
    const wake = () => rpc<Partial<Refusal> & { ok?: boolean }>(app, `/sandbox/wake`, { as: alice, method: `POST`, body: { sandboxId } });
    // The buyer's checkout page, still open.
    const openSession = () => [...stripe.sessions.values()].find((one) => one.status === `open` && one.client_reference_id === alice.id)?.id ?? ``;
    const planRow = () => prisma.hostedPlan.findUnique({ where: { userId: alice.id } });

    /* THE DAEMON, PLAYED BY THE SUITE. A machine changed under a sandbox is finished only when the daemon says it came
     * up on the disk it was meant to (hosted-migrate.ts awaitAnnounce), and nothing boots behind the in-memory Fly, so
     * the phone-home has to come from here — through the real route with the real connect token, so a refused one
     * fails this suite instead of leaving it to wait out the deadline.
     *
     * Sent once the machine has been asked to start, never before: the start is issued after the migration read the
     * `lastSeenAt` mark it compares against, so an announce after it cannot be mistaken for the boot before it. The
     * seeded machine is stopped, which is what makes that start happen at all. */
    const announceOnBoot = async (): Promise<void> => {
        await waitFor(() => expect(fly.called(`POST`, `/start`).length).toBeGreaterThan(0), { timeout: 10_000, interval: 10 });
        const said = await app.request(`${API_ORIGIN}/sandbox/announce`, {
            method: `POST`,
            headers: { "content-type": `application/json`, "x-intentic-connect": connectToken },
            body: JSON.stringify({ daemonUrl: `https://${sandboxHostname(config.ingress.zone, connectToken)}` }),
        });
        expect(said.status).toBe(200);
    };

    beforeAll(async () => {
        postgres = await startPostgres();

        // Webhooks reach the api in-process, exactly as Stripe's would reach its port.
        stripe = await startFakeStripe({
            ...STRIPE,
            priceCents: Math.round(ENTRY.priceUsd * 100),
            webhookUrl: `${API_ORIGIN}/hosted-plan/webhook`,
            deliver: async (request) => app.request(request),
        });
        config = configFor(postgres.url, stripe.url);
        prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: postgres.url }) });
        ({ app, auth } = createApp(config, prisma, logger));
        fly = stubFly();

        alice = await seedPerson(prisma, `alice`);
        const session = await auth.api.getSession({ headers: new Headers({ cookie: alice.cookie }) });
        if (session?.user.email !== alice.email) {
            throw new Error(`the seeded session cookie was rejected: the Better Auth cookie recipe in this suite no longer matches the server`);
        }
    }, POSTGRES_START_MS);

    afterAll(async () => {
        unstubAllGlobals();
        await stripe?.close();
        await prisma?.$disconnect();
        await postgres?.stop();
    });

    it(`refuses a wake once the free month is spent, before Fly is asked`, async () => {
        ({ id: sandboxId, token: connectToken } = await seedHostedSandbox(prisma, fly, alice, `alice-box`));
        await prisma.hostedUsage.create({ data: { ownerId: alice.id, sandboxId, month: new Date().toISOString().slice(0, 7), minutes: MONTHLY_HOURS * 60 } });
        const refused = await wake();
        expect({ status: refused.status, code: refused.body.code }).toEqual({ status: 402, code: `PAYMENT_REQUIRED` });
        expect(fly.calls).toEqual([]);
    });

    it(`turns a paid checkout into a live plan, and nothing before it is paid`, async () => {
        expect((await rpc(app, `/hosted-plan/checkout`, { as: alice, method: `POST` })).status).toBe(200);
        // A checkout the buyer abandons leaves nothing behind: the webhook is what makes the plan.
        expect(await planRow()).toBeNull();

        const { subscription, delivered } = await stripe.complete(openSession());
        expect(delivered.status).toBe(200);
        ({ id: subscriptionId, customer: customerId } = subscription);
        const row = await planRow();
        expect(row).toMatchObject({ stripeCustomerId: customerId, stripeSubscriptionId: subscriptionId, status: `active`, cancelAtPeriodEnd: false });
        expect(await prisma.hostedPlanItem.findMany({ where: { planId: row?.id } })).toMatchObject([{ tier: ENTRY.id, stripeItemId: subscription.items[0]?.id, quantity: 1 }]);
        expect((await state(alice)).body).toMatchObject({ onPlan: true, status: `active` });

        // Buying a slot changes no machine: the sandbox still spends the account's free hours, already spent.
        expect(Object.fromEntries(await hostedSlotsOf(prisma, config, alice.id))).toEqual({ [FREE_TIER.id]: 1, [ENTRY.id]: 1 });
        expect((await wake()).status).toBe(402);
    });

    it(`leaves the machine as it was when Fly refuses the move onto the slot, then moves it and lets it wake`, async () => {
        const move = () => rpc<Partial<Refusal> & { state?: string }>(app, `/hosted-plan/tier`, { as: alice, method: `POST`, body: { sandboxId, tier: ENTRY.id } });
        const machine = () => prisma.hostedMachine.findUnique({ where: { sandboxId }, select: { tier: true, cpus: true, memoryMb: true, migratingId: true } });
        const before = await machine();
        fly.fail({ status: 503 });
        const refused = await move();
        fly.fail({});
        // The provider's own words under a gateway code, never a bare 500 the Billing page can only print as such.
        expect({ status: refused.status, code: refused.body.code }).toEqual({ status: 502, code: `BAD_GATEWAY` });
        expect(refused.body.message).toMatch(/^Fly refused /u);
        expect(await machine()).toEqual(before);

        const [moved] = await Promise.all([move(), announceOnBoot()]);
        expect({ status: moved.status, state: moved.body.state }).toEqual({ status: 200, state: `done` });
        expect(await machine()).toEqual({ tier: ENTRY.id, cpus: ENTRY.cpus, memoryMb: ENTRY.memoryMb, migratingId: null });

        // Paid hours of its own now, and a wake flips power without rewriting the config the move just wrote.
        fly.calls.length = 0;
        expect((await wake()).status).toBe(200);
        expect(fly.calls.filter((call) => call.method !== `GET`).map((call) => call.path)).toEqual([expect.stringMatching(/\/start$/u)]);
    });

    it(`sells a second slot with proration, and refuses to sell back the one a machine stands on`, async () => {
        const setSlots = (quantity: number) =>
            rpc<HostedPlanState & Partial<Refusal>>(app, `/hosted-plan/slots`, { as: alice, method: `POST`, body: { tier: ENTRY.id, quantity } });
        const two = await setSlots(2);
        expect({ status: two.status, slots: two.body.hosted?.slotsByTier[ENTRY.id] }).toEqual({ status: 200, slots: 2 });
        expect(lastCall(stripe, `POST`, `/subscriptions/${subscriptionId}`)?.params).toEqual({
            "items[0][id]": stripe.subscriptions.get(subscriptionId)!.items[0]!.id,
            "items[0][quantity]": `2`,
            proration_behavior: `create_prorations`,
        });
        // Stripe's own event for the change followed the api's write; the guard did not roll it back.
        expect(await prisma.hostedPlanItem.findFirst({ where: { tier: ENTRY.id } })).toMatchObject({ quantity: 2 });
        expect((await setSlots(0)).status).toBe(400);
        expect((await setSlots(1)).body.hosted?.slotsByTier[ENTRY.id]).toBe(1);
    });

    it(`follows the subscription as Stripe has it: a cancel to come, a failed charge, and never a stale event's copy`, async () => {
        expect((await stripe.update(subscriptionId, { cancel_at_period_end: true })).status).toBe(200);
        expect((await state(alice)).body).toMatchObject({ onPlan: true, cancelAtPeriodEnd: true });

        // An unpaid charge takes the slot away; the machine keeps its size and spends the account's free hours, spent.
        expect((await stripe.update(subscriptionId, { status: `past_due`, cancel_at_period_end: false })).status).toBe(200);
        expect((await state(alice)).body).toMatchObject({ onPlan: false, status: `past_due`, hosted: { machines: [{ sandboxId, tier: ENTRY.id, hours: { kind: `free` } }] } });
        expect((await hostedSlotsOf(prisma, config, alice.id)).get(ENTRY.id)).toBeUndefined();
        expect((await wake()).status).toBe(402);

        // Paid again, and an event from two minutes ago arrives late: the row follows what Stripe says now.
        expect((await stripe.update(subscriptionId, { status: `active` })).status).toBe(200);
        const stale = { id: subscriptionId, object: `subscription`, customer: customerId, status: `past_due` };
        expect((await stripe.emit(`customer.subscription.updated`, stale, { createdAt: new Date(Date.now() - 120_000) })).status).toBe(200);
        expect((await planRow())?.status).toBe(`active`);
    });

    it(`ends the plan when Stripe ends the subscription, then sells it again to the same customer`, async () => {
        expect((await stripe.update(subscriptionId, { status: `canceled` })).status).toBe(200);
        expect((await state(alice)).body).toMatchObject({ onPlan: false, status: `canceled` });

        expect((await rpc(app, `/hosted-plan/checkout`, { as: alice, method: `POST` })).status).toBe(200);
        const { subscription } = await stripe.complete(openSession());
        expect(subscription.customer).toBe(customerId);
        expect(subscription.id).not.toBe(subscriptionId);
        subscriptionId = subscription.id;

        // One row through the churn, and its one slot mirrored off the new subscription rather than left from the old.
        const row = await planRow();
        expect(row).toMatchObject({ stripeCustomerId: customerId, stripeSubscriptionId: subscriptionId, status: `active` });
        expect(await prisma.hostedPlanItem.findMany({ where: { planId: row?.id } })).toMatchObject([{ stripeItemId: subscription.items[0]?.id, quantity: 1 }]);
    });

    it(`ends the subscription, deletes the customer and destroys the machine before the account goes, through Better Auth's real deletion`, async () => {
        const { appName } = await prisma.hostedMachine.findUniqueOrThrow({ where: { sandboxId }, select: { appName: true } });
        const suspendedAt = new Date(`2026-09-01T00:00:00Z`);
        await prisma.user.update({ where: { id: alice.id }, data: { hostedSuspendedAt: suspendedAt, hostedSuspendedReason: `mining` } });

        expect(await auth.api.deleteUser({ headers: new Headers({ cookie: alice.cookie }), body: {} })).toMatchObject({ success: true });

        expect(stripe.subscriptions.get(subscriptionId)?.status).toBe(`canceled`);
        expect(stripe.customers.has(customerId)).toBe(false);
        expect(fly.apps.has(appName)).toBe(false);
        expect([await prisma.stripeErasure.count(), await prisma.hostedCleanup.count(), await prisma.hostedPlan.count(), await prisma.user.count()]).toEqual([0, 0, 0, 0]);
        // The standing outlived the account, keyed by nothing but the subject's keyed hash.
        expect(await prisma.hostedStanding.findUnique({ where: { subjectHash: standingSubjectHash(config, `google-subject-alice`) } })).toMatchObject({ suspendedAt });
    });
});
