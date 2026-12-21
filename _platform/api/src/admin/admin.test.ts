import { FLY_VOLUME_GB_USD, FREE_TIER, type HostedTier, hostedTier, PAID_TIERS } from "@intentic/constants";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import type { Logger } from "pino";
import type { PrismaClient } from "@intentic/prisma";
import type { StripeGateway } from "../sandbox/hosted/plan/hosted-plan-stripe.js";
import type { Config } from "../config.js";
import type { OrpcContext } from "../context.js";
import { requireAdmin } from "../guards.js";
import { deleteUserAccount, liftUserHosted, stopHostedMachine, suspendUserHosted } from "./admin-actions.js";
import { adminAttention } from "./admin-attention.js";
import { adminCosts } from "./admin-costs.js";
import { sendAdminDigest } from "./admin-digest.js";
import { adminFunnel } from "./admin-funnel.js";
import { adminOverview } from "./admin-overview.js";
import { adminRoutes } from "./admin.routes.js";
import { rollupAdminDaily } from "./admin-rollup.js";
import { adminTrends } from "./admin-trends.js";
import { adminUserDetail } from "./admin-user.js";
import { adminUsers } from "./admin-users.js";
import { fakeAccountStore } from "../testing.js";

// The admin surface's security story is one guard: an empty allowlist refuses everyone, a non-admin gets FORBIDDEN,
// matching is by address not spelling. Reads are pinned on arithmetic that would drift silently.

const NOW = new Date(`2026-08-25T10:30:00Z`);

// The rung a slot is counted at when the overview totals what Stripe is charging.
const ENTRY = PAID_TIERS[0] as HostedTier;

// The panel rounds to the cent; the expectation derives the same way rather than transcribing a figure.
const round2 = (value: number): number => Math.round(value * 100) / 100;

// The slice of Config the admin modules read, cast whole rather than parsed, so tests stay decoupled from unrelated
// knobs' defaults.
const configWith = (overrides?: Record<string, unknown>): Config =>
    ({
        admin: { emails: `radarsu@gmail.com`, mutations: false },
        hostedPlan: { stripeSecretKey: `sk`, stripePrices: `${ENTRY.id}=price_${ENTRY.id}`, compEmails: `` },
        hosted: { monthlyHours: 40, poolSize: 2, image: `ghcr.io/intentic/sandbox:stable`, flyApiToken: ``, flyOrg: `` },
        ingress: { url: ``, signingKey: ``, zone: `sbx.test` },
        trial: { keys: `k1`, dailyMessages: 12 },
        wallet: { custodyUrl: ``, custodyKey: `` },
        // Cards off, so an erasure has no card rail to release anything at (card-lifecycle.ts releaseWalletCards).
        walletCards: { stripeKey: ``, stripeWebhookSecret: ``, stripePanAttested: false },
        link: { clientId: `` },
        apns: { keyP8: `` },
        email: { apiKey: ``, from: `` },
        webOrigin: `https://app.test`,
        // What standing is hashed under (carried-standing.ts), read by a suspension's lift and an erasure.
        betterAuth: { secret: `admin-test-secret` },
        ...overrides,
    }) as unknown as Config;

// The admin gate's whole input: the allowlist, how an admin must have proven their address, the caller, and whether a
// Google account is linked to them.
const contextWith = (
    emails: string,
    user: { email: string; emailVerified?: boolean } | null,
    proof: { signIn?: `google` | `any`; googleAccounts?: number } = {},
): OrpcContext =>
    ({
        user: user ? { id: `u1`, email: user.email, name: `x`, image: null, emailVerified: user.emailVerified ?? true } : null,
        config: { admin: { emails, signIn: proof.signIn ?? `google` } },
        prisma: { account: { count: async () => proof.googleAccounts ?? 1 } },
    }) as unknown as OrpcContext;

describe(`requireAdmin`, () => {
    it(`refuses an unauthenticated caller with UNAUTHORIZED, before any allowlist reading`, async () => {
        await expect(requireAdmin(contextWith(`radarsu@gmail.com`, null))).rejects.toMatchObject({ code: `UNAUTHORIZED` });
    });

    it(`refuses everyone when the allowlist is empty — the unconfigured platform has no admin surface`, async () => {
        await expect(requireAdmin(contextWith(``, { email: `radarsu@gmail.com` }))).rejects.toMatchObject({ code: `FORBIDDEN` });
    });

    it(`refuses a signed-in account that is not on the list`, async () => {
        await expect(requireAdmin(contextWith(`radarsu@gmail.com`, { email: `visitor@example.com` }))).rejects.toMatchObject({ code: `FORBIDDEN` });
    });

    it(`admits a listed email and returns the session user`, async () => {
        expect((await requireAdmin(contextWith(`radarsu@gmail.com`, { email: `radarsu@gmail.com` }))).email).toBe(`radarsu@gmail.com`);
    });

    it(`matches by address, not by spelling: case-folded on both sides, whitespace trimmed, several entries`, async () => {
        const context = contextWith(` Ops@Example.COM , radarsu@gmail.com `, { email: `RADARSU@gmail.com` });
        expect((await requireAdmin(context)).email).toBe(`RADARSU@gmail.com`);
    });

    it(`does not admit on a stray empty entry (",," never matches the empty string)`, async () => {
        await expect(requireAdmin(contextWith(`,,`, { email: `visitor@example.com` }))).rejects.toMatchObject({ code: `FORBIDDEN` });
    });

    // An address on the list is an admin only once proven the way the deployment asks: an inbox alone must not open a
    // panel that reads every account.
    it(`refuses a listed address that was never confirmed, and one with no Google account linked unless ADMIN_SIGN_IN=any`, async () => {
        await expect(requireAdmin(contextWith(`ops@example.com`, { email: `ops@example.com`, emailVerified: false }))).rejects.toMatchObject({
            code: `FORBIDDEN`,
            message: `an admin's address must be confirmed first`,
        });
        await expect(requireAdmin(contextWith(`ops@example.com`, { email: `ops@example.com` }, { googleAccounts: 0 }))).rejects.toMatchObject({
            code: `FORBIDDEN`,
            message: `admin access needs a Google account linked to this one (ADMIN_SIGN_IN)`,
        });
        expect((await requireAdmin(contextWith(`ops@example.com`, { email: `ops@example.com` }, { googleAccounts: 0, signIn: `any` }))).email).toBe(`ops@example.com`);
    });
});

describe(`adminOverview`, () => {
    it(`assembles counts, the plan book, activity windows and lanes — absent group-by rows zero-filled`, async () => {
        // The sandbox mock answers by window: the where's gte names which count is being asked for.
        const windows = new Map([
            [new Date(`2026-08-25T10:25:00Z`).getTime(), 3], // 5 min: connected now
            [new Date(`2026-08-24T10:30:00Z`).getTime(), 4], // 24h
            [new Date(`2026-08-18T10:30:00Z`).getTime(), 5], // 7d
            [new Date(`2026-07-26T10:30:00Z`).getTime(), 6], // 30d
        ]);
        const prisma = {
            user: { count: async () => 7 },
            sandbox: {
                count: async (args?: { where?: { lastSeenAt?: { gte: Date } } }) => {
                    const gte = args?.where?.lastSeenAt?.gte;
                    return gte ? (windows.get(gte.getTime()) ?? -1) : 9;
                },
            },
            hostedPlan: {
                groupBy: async () => [
                    { status: `active`, _count: { _all: 2 } },
                    { status: `past_due`, _count: { _all: 1 } },
                ],
                count: async () => 1,
            },
            // Slots at two rungs, which is why the total is a sum of prices rather than a count times one.
            hostedPlanItem: {
                groupBy: async () => [
                    { tier: ENTRY.id, _sum: { quantity: 2 } },
                    { tier: `max`, _sum: { quantity: 1 } },
                ],
            },
            hostedMachine: { count: async () => 5 },
        } as unknown as PrismaClient;

        const overview = await adminOverview(prisma, configWith(), () => NOW);
        expect(overview).toEqual({
            users: 7,
            sandboxes: 9,
            activeDaemons: 3,
            activeSandboxes: { day: 4, week: 5, month: 6 },
            plans: { active: 2, trialing: 0, pastDue: 1, canceled30d: 1, mrrUsd: ENTRY.priceUsd * 2 + hostedTier(`max`).priceUsd },
            hostedMachines: 5,
            // trial has a key and the plan has Stripe; hosted, wallet and push are unconfigured.
            lanes: { trial: true, hostedPlan: true, hosted: false, wallet: false, push: false },
            mutationsEnabled: false,
        });
    });
});

describe(`adminFunnel`, () => {
    // The lists the funnel reads (internal-accounts.ts) and the hosted app prefix it names apps by.
    const config = {
        admin: { emails: `owner@intentic.test` },
        hosted: { canaryEmail: `canary@intentic.test`, appPrefix: `sbx` },
        telemetry: { internalAccounts: `@qa.test` },
    };
    const day = (iso: string) => new Date(iso);
    const RECENT = day(`2026-08-24T12:00:00Z`);
    const OLD = day(`2026-08-01T12:00:00Z`);
    // Before the activation window's 30 days.
    const LONG_AGO = day(`2026-06-01T12:00:00Z`);
    interface SandboxStub {
        id?: string;
        tunnelId?: string;
        setupCodeClaimedAt?: Date | null;
        lastSeenAt?: Date | null;
        firstAnnouncedAt?: Date | null;
        firstTurnAt?: Date | null;
        hosted?: { id: string } | null;
    }
    let made = 0;
    const account = (email: string, createdAt: Date, sandboxes: SandboxStub[] = [], hostedApps: string[] = []) => ({
        id: email,
        email,
        createdAt,
        sandboxes: sandboxes.map((sandbox) => {
            made += 1;
            return {
                id: sandbox.id ?? `sb${made}`,
                tunnelId: sandbox.tunnelId ?? `tn${made}`,
                setupCodeClaimedAt: sandbox.setupCodeClaimedAt ?? null,
                lastSeenAt: sandbox.lastSeenAt ?? null,
                firstAnnouncedAt: sandbox.firstAnnouncedAt ?? null,
                firstTurnAt: sandbox.firstTurnAt ?? null,
                hosted: sandbox.hosted ?? null,
            };
        }),
        hostedProvisions: hostedApps.map((appName) => ({ appName })),
    });
    const prismaWith = (accounts: ReturnType<typeof account>[]) => ({ user: { findMany: async () => accounts } }) as unknown as PrismaClient;

    it(`buckets signups per UTC day, zero-filled to exactly 30 entries oldest-first`, async () => {
        const accounts = [
            account(`a@x.test`, day(`2026-08-25T09:00:00Z`)),
            account(`b@x.test`, day(`2026-08-25T01:00:00Z`)),
            account(`c@x.test`, day(`2026-08-20T23:59:00Z`)),
            account(`d@x.test`, day(`2026-01-01T00:00:00Z`)),
        ];
        const funnel = await adminFunnel(prismaWith(accounts), config, () => NOW);
        expect(funnel.signupSeries).toHaveLength(30);
        expect(funnel.signupSeries[0]).toEqual({ day: `2026-07-27`, count: 0 });
        expect(funnel.signupSeries.at(-1)).toEqual({ day: `2026-08-25`, count: 2 });
        expect(funnel.signupSeries.find((entry) => entry.day === `2026-08-20`)).toEqual({ day: `2026-08-20`, count: 1 });
        expect(funnel.signups).toEqual({ today: 2, last7: 3, last30: 3, total: 4 });
    });

    it(`counts each stage as distinct accounts, each a superset of the next`, async () => {
        const accounts = [
            account(`none@x.test`, OLD),
            account(`made@x.test`, OLD, [{}, {}]),
            account(`claimed@x.test`, OLD, [{ setupCodeClaimedAt: OLD }]),
            account(`hostedonly@x.test`, OLD, [{ hosted: { id: `m1` } }]),
            account(`gone@x.test`, LONG_AGO, [{ lastSeenAt: OLD, firstAnnouncedAt: LONG_AGO, firstTurnAt: LONG_AGO }]),
            account(`active@x.test`, LONG_AGO, [{ lastSeenAt: RECENT, firstAnnouncedAt: LONG_AGO, firstTurnAt: LONG_AGO }, { lastSeenAt: OLD }]),
            // Up all week and never a person's finished turn: connected, but neither activated nor active.
            account(`idle@x.test`, LONG_AGO, [{ lastSeenAt: RECENT, firstAnnouncedAt: LONG_AGO }]),
            // Activated on one sandbox that has since gone quiet, and another up all week that nobody has used: active
            // asks both of the same sandbox, so this account is activated but not active.
            account(`split@x.test`, LONG_AGO, [
                { lastSeenAt: OLD, firstAnnouncedAt: LONG_AGO, firstTurnAt: LONG_AGO },
                { lastSeenAt: RECENT, firstAnnouncedAt: LONG_AGO },
            ]),
        ];
        const funnel = await adminFunnel(prismaWith(accounts), config, () => NOW);
        expect(funnel.funnel).toEqual({ accounts: 8, withSandbox: 7, setupEngaged: 6, connected: 4, firstTurn: 3, activeLast7: 1 });
        // Nobody activated in the window: the honest answer is null, never zero hours.
        expect(funnel.activation).toBeNull();
        // Nobody who signed up in the window has had a first turn either.
        expect(funnel.toFirstTurn).toBeNull();
    });

    it(`reads a first turn only on a sandbox that announced, so the stage never outgrows connected`, async () => {
        const accounts = [account(`odd@x.test`, OLD, [{ firstTurnAt: OLD }])];
        const funnel = await adminFunnel(prismaWith(accounts), config, () => NOW);
        expect(funnel.funnel).toEqual({ accounts: 1, withSandbox: 1, setupEngaged: 0, connected: 0, firstTurn: 0, activeLast7: 0 });
    });

    it(`leaves the team's own accounts out of every figure, and keeps them in the unfiltered stages`, async () => {
        const accounts = [
            account(`person@x.test`, RECENT, [{ lastSeenAt: RECENT, firstAnnouncedAt: RECENT, firstTurnAt: RECENT }]),
            account(`Owner@Intentic.test`, RECENT, [{ lastSeenAt: RECENT, firstAnnouncedAt: RECENT, firstTurnAt: RECENT }]),
            account(`canary@intentic.test`, RECENT, [{ hosted: { id: `m1` }, lastSeenAt: RECENT }]),
            account(`bot@qa.test`, RECENT, [{ lastSeenAt: OLD }]),
        ];
        const funnel = await adminFunnel(prismaWith(accounts), config, () => NOW);
        expect(funnel.funnel).toEqual({ accounts: 1, withSandbox: 1, setupEngaged: 1, connected: 1, firstTurn: 1, activeLast7: 1 });
        expect(funnel.signups.total).toBe(1);
        expect(funnel.signups.last7).toBe(1);
        expect(funnel.internalAccounts).toBe(3);
        expect(funnel.unfiltered).toEqual({ accounts: 4, withSandbox: 4, setupEngaged: 4, connected: 4, firstTurn: 2, activeLast7: 2 });
        expect(funnel.lanes).toEqual({
            hosted: { connected: 0, firstTurn: 0, activeLast7: 0 },
            ownMachine: { connected: 1, firstTurn: 1, activeLast7: 1 },
        });
        expect(funnel.activation).toEqual({ medianHours: 0, count: 1 });
        expect(funnel.toFirstTurn).toEqual({ medianHours: 0, count: 1 });
    });

    it(`splits connected and active by lane, a collected hosted sandbox still hosted, and one of each counted in both`, async () => {
        const accounts = [
            // A hosted machine that is still there, used.
            account(`h@x.test`, OLD, [{ hosted: { id: `m1` }, lastSeenAt: RECENT, firstTurnAt: OLD }]),
            // Hosted once: the machine row is gone, its provision names the app by the sandbox's tunnel id.
            account(`collected@x.test`, OLD, [{ tunnelId: `tn-c`, lastSeenAt: OLD, firstTurnAt: OLD }], [`sbx-tn-c`]),
            // A sandbox on the owner's own machine, up and never used.
            account(`own@x.test`, OLD, [{ lastSeenAt: RECENT }]),
            // One of each: counted in both lanes, once in `connected`; only the own machine has had a first turn.
            account(`both@x.test`, OLD, [{ hosted: { id: `m2` }, lastSeenAt: OLD }, { lastSeenAt: RECENT, firstTurnAt: RECENT }], [`sbx-other`]),
        ];
        const funnel = await adminFunnel(prismaWith(accounts), config, () => NOW);
        expect(funnel.funnel.connected).toBe(4);
        expect(funnel.funnel.firstTurn).toBe(3);
        expect(funnel.lanes).toEqual({
            hosted: { connected: 3, firstTurn: 2, activeLast7: 1 },
            ownMachine: { connected: 2, firstTurn: 1, activeLast7: 1 },
        });
    });

    it(`medians sign-up → first announce per account, leaving out accounts that had activated before the window`, async () => {
        const accounts = [
            // Alice: signed up at 00:00, first announce 2h later; a second sandbox later must not count.
            account(`alice@x.test`, day(`2026-08-20T00:00:00Z`), [
                { firstAnnouncedAt: day(`2026-08-20T02:00:00Z`) },
                { firstAnnouncedAt: day(`2026-08-22T00:00:00Z`) },
            ]),
            // Bob: 10h to activate.
            account(`bob@x.test`, day(`2026-08-21T00:00:00Z`), [{ firstAnnouncedAt: day(`2026-08-21T10:00:00Z`) }]),
            // Carol activated a sandbox this window but was already active before it: not a first activation.
            account(`carol@x.test`, day(`2026-01-01T00:00:00Z`), [{ firstAnnouncedAt: day(`2026-08-22T01:00:00Z`) }, { firstAnnouncedAt: day(`2026-02-01T00:00:00Z`) }]),
        ];
        const funnel = await adminFunnel(prismaWith(accounts), config, () => NOW);
        // Alice 2h, Bob 10h: median 6h over 2 accounts.
        expect(funnel.activation).toEqual({ medianHours: 6, count: 2 });
    });

    it(`medians sign-up → first finished turn per account, over accounts that signed up in the window`, async () => {
        const accounts = [
            // Alice: signed up at 00:00, her first turn finished 3h later; a later one on a second sandbox must not count.
            account(`alice@x.test`, day(`2026-08-20T00:00:00Z`), [
                { lastSeenAt: RECENT, firstTurnAt: day(`2026-08-20T03:00:00Z`) },
                { lastSeenAt: RECENT, firstTurnAt: day(`2026-08-22T00:00:00Z`) },
            ]),
            // Bob: 9h to his first turn.
            account(`bob@x.test`, day(`2026-08-21T00:00:00Z`), [{ lastSeenAt: RECENT, firstTurnAt: day(`2026-08-21T09:00:00Z`) }]),
            // Carol signed up long before the window, and her sandbox reported its first turn inside it: what a sandbox
            // used before its daemon recorded the moment reports, so not a first turn that took her months.
            account(`carol@x.test`, day(`2026-01-01T00:00:00Z`), [{ lastSeenAt: RECENT, firstTurnAt: day(`2026-08-22T01:00:00Z`) }]),
            // Dan signed up in the window and is connected, with no finished turn yet.
            account(`dan@x.test`, day(`2026-08-23T00:00:00Z`), [{ lastSeenAt: RECENT, firstAnnouncedAt: day(`2026-08-23T01:00:00Z`) }]),
        ];
        const funnel = await adminFunnel(prismaWith(accounts), config, () => NOW);
        // Alice 3h, Bob 9h: median 6h over 2 accounts.
        expect(funnel.toFirstTurn).toEqual({ medianHours: 6, count: 2 });
        // The time to connect is its own figure, over Dan alone here.
        expect(funnel.activation).toEqual({ medianHours: 1, count: 1 });
    });
});

describe(`adminAttention`, () => {
    const emptyPrisma = () =>
        ({
            sandbox: { findMany: async () => [] },
            hostedPlan: { findMany: async () => [] },
            hostedPoolMachine: { findMany: async () => [] },
            hostedStrike: { findMany: async () => [] },
            user: { findMany: async () => [] },
        }) as unknown as PrismaClient;

    it(`answers empty and untruncated when nothing needs a human`, async () => {
        expect(await adminAttention(emptyPrisma(), () => NOW)).toEqual({ items: [], truncated: false });
    });

    it(`composes sentences server-side, orders danger before warning then newest, and anchors drill-downs`, async () => {
        const prisma = emptyPrisma();
        // A stuck setup with a failure (danger), a warm-pool claim that crashed (danger), a plan past due (warning).
        (prisma.sandbox as { findMany: unknown }).findMany = async (args: { where: Record<string, unknown> }) =>
            args.where[`setupCodeClaimedAt`]
                ? [
                      {
                          id: `sb1`,
                          name: `dev box`,
                          setupCodeClaimedAt: new Date(`2026-08-25T08:00:00Z`),
                          setupReport: {
                              stage: `creating-tunnel`,
                              failed: [{ check: `tunnel`, problem: `the ingress refused the grant`, remedy: `` }],
                              at: `x`,
                          },
                          owner: { email: `alice@example.com` },
                      },
                  ]
                : [];
        (prisma.hostedPoolMachine as { findMany: unknown }).findMany = async (args: { where: Record<string, unknown> }) =>
            args.where[`state`] === `claimed` ? [{ appName: `intentic-sbx-warm`, region: `arn`, updatedAt: new Date(`2026-08-25T07:00:00Z`) }] : [];
        (prisma.hostedPlan as { findMany: unknown }).findMany = async () => [
            { currentPeriodEnd: new Date(`2026-08-20T00:00:00Z`), updatedAt: new Date(`2026-08-24T00:00:00Z`), user: { email: `late@example.com` } },
        ];

        const attention = await adminAttention(prisma, () => NOW);
        expect(attention.truncated).toBe(false);
        expect(attention.items.map((item) => item.kind)).toEqual([`stuck-setup`, `pool-claim-lingering`, `plan-past-due`]);
        const [stuck, claim, pastDue] = attention.items;
        expect(stuck).toMatchObject({
            severity: `danger`,
            title: `Setup stuck for alice@example.com (“dev box”)`,
            detail: `tunnel: the ingress refused the grant`,
            email: `alice@example.com`,
            sandboxId: `sb1`,
        });
        expect(claim).toMatchObject({ severity: `danger`, title: `Warm-pool machine intentic-sbx-warm (arn) stuck in “claimed”` });
        expect(pastDue).toMatchObject({ severity: `warning`, title: `late@example.com's hosted plan is past due`, email: `late@example.com` });
        expect(pastDue?.detail).toContain(`2026-08-20`);
    });

    it(`ages event-shaped rows off the feed, so a row nothing can ever clear stops nagging every morning`, async () => {
        const prisma = emptyPrisma();
        const inside = new Date(`2026-08-25T08:00:00Z`);
        // Claimed, announced or refused weeks ago: only a daemon that boots again would clear these, and it never will.
        const dead = new Date(`2026-07-10T10:30:00Z`);
        const boundOf = (where: Record<string, unknown>, key: string): Date | undefined => {
            const filter = where[key];
            return typeof filter === `object` && filter !== null && `gt` in filter ? (filter as { gt: Date }).gt : undefined;
        };
        // Filters like the database would, so the window is proved rather than just passed along.
        (prisma.sandbox as { findMany: unknown }).findMany = async (args: { where: Record<string, unknown> }) => {
            const field = [`setupCodeClaimedAt`, `lastSeenAt`, `updatedAt`].find((key) => boundOf(args.where, key) !== undefined);
            const gt = field === undefined ? undefined : boundOf(args.where, field);
            if (field === undefined || gt === undefined) {
                return [];
            }
            return [inside, dead]
                .filter((date) => date > gt)
                .map((date) => ({
                    id: `sb-${field}`,
                    name: `box`,
                    owner: { email: `alice@example.com` },
                    bootReport: null,
                    setupReport: null,
                    announceRefusal: { announced: `elsewhere`, expected: `here` },
                    [field]: date,
                }));
        };

        const attention = await adminAttention(prisma, () => NOW);
        expect(attention.items.map((item) => item.kind)).toEqual([`unreachable-sandbox`, `announce-refusal`, `stuck-setup`]);
        // One survivor each: the July rows are gone, and with them the daily email they were re-sending.
        expect(attention.items.map((item) => item.at)).toEqual([inside, inside, inside].map((date) => date.toISOString()));
    });

    it(`says truncated when any category hits its cap, so a bounded feed never reads as complete`, async () => {
        const prisma = emptyPrisma();
        (prisma.hostedPlan as { findMany: unknown }).findMany = async () =>
            Array.from({ length: 20 }, (_, index) => ({
                currentPeriodEnd: new Date(`2026-08-01T00:00:00Z`),
                updatedAt: new Date(`2026-08-20T00:00:00Z`),
                user: { email: `user${index}@example.com` },
            }));
        const attention = await adminAttention(prisma, () => NOW);
        expect(attention.items).toHaveLength(20);
        expect(attention.truncated).toBe(true);
    });
});

describe(`adminCosts`, () => {
    it(`aggregates the month's hosted spend and the trial week against their config knobs`, async () => {
        const captured: { usageWhere?: unknown; trialWeekWhere?: unknown } = {};
        const prisma = {
            hostedMachine: {
                count: async (args?: { where?: Record<string, unknown> }) => (args?.where?.[`wokeAt`] ? 2 : args?.where?.[`idleWarnedAt`] ? 1 : 6),
                groupBy: async () => [
                    { tier: FREE_TIER.id, _count: { _all: 4 } },
                    { tier: ENTRY.id, _count: { _all: 2 } },
                ],
                // Which rung each machine is on, and the disk standing under it whether it is awake or not.
                findMany: async () => [
                    { sandboxId: `s1`, tier: FREE_TIER.id, volumeGb: FREE_TIER.volumeGb },
                    { sandboxId: `s2`, tier: ENTRY.id, volumeGb: ENTRY.volumeGb },
                ],
            },
            hostedUsage: {
                aggregate: async (args: { where: unknown }) => {
                    captured.usageWhere = args.where;
                    return { _sum: { minutes: 480 } };
                },
                groupBy: async () => [
                    { sandboxId: `s1`, _sum: { minutes: 180 } },
                    { sandboxId: `s2`, _sum: { minutes: 300 } },
                ],
                findMany: async () => [
                    { minutes: 300, ownerId: `u1` },
                    { minutes: 180, ownerId: `gone` },
                ],
            },
            hostedPoolMachine: {
                findMany: async () => [
                    { region: `iad`, state: `ready`, image: `ghcr.io/intentic/sandbox:stable` },
                    { region: `iad`, state: `building`, image: `ghcr.io/intentic/sandbox:old` },
                    { region: `arn`, state: `claimed`, image: `ghcr.io/intentic/sandbox:stable` },
                ],
            },
            trialUsage: {
                aggregate: async () => ({ _sum: { messages: 9 }, _count: { _all: 4 } }),
                findMany: async (args: { where: unknown }) => {
                    captured.trialWeekWhere = args.where;
                    return [
                        { userId: `u1`, messages: 5, lastModel: `gemini-2.5-flash` },
                        { userId: `u1`, messages: 3, lastModel: `gemini-2.5-pro` },
                        { userId: `u2`, messages: 1, lastModel: `gemini-2.5-flash` },
                        { userId: `u3`, messages: 2, lastModel: null },
                    ];
                },
            },
            user: { findMany: async () => [{ id: `u1`, email: `heavy@example.com` }] },
        } as unknown as PrismaClient;

        const costs = await adminCosts(prisma, configWith(), () => NOW);
        expect(costs.hosted).toEqual({
            machines: 6,
            awakeOrUncounted: 2,
            idleWarned: 1,
            monthMinutes: 480,
            monthlyHoursCap: 40,
            // The unresolvable owner is dropped, never invented: the schema promises real addresses.
            topOwners: [{ email: `heavy@example.com`, minutes: 300 }],
            /* What each rung actually cost, priced from the ladder rather than typed: awake hours at that rung's
             * published rate, plus every disk on it whether its machine was awake or not. Dearest first, because
             * that is the row an operator is looking for. */
            byTier: [
                {
                    tier: ENTRY.id,
                    machines: 2,
                    minutes: 300,
                    flyUsd: round2((300 / 60) * ENTRY.flyHourUsd + ENTRY.volumeGb * FLY_VOLUME_GB_USD),
                    priceUsd: ENTRY.priceUsd * 2,
                },
                {
                    tier: FREE_TIER.id,
                    machines: 4,
                    minutes: 180,
                    flyUsd: round2((180 / 60) * FREE_TIER.flyHourUsd + FREE_TIER.volumeGb * FLY_VOLUME_GB_USD),
                    priceUsd: 0,
                },
            ],
            pool: [
                { region: `arn`, building: 0, ready: 0, claimed: 1, staleImage: 0 },
                { region: `iad`, building: 1, ready: 1, claimed: 0, staleImage: 1 },
            ],
            poolSize: 2,
            image: `ghcr.io/intentic/sandbox:stable`,
        });
        expect(costs.trial).toEqual({
            enabled: true,
            dailyMessages: 12,
            messagesToday: 9,
            usersToday: 4,
            messages7d: 11,
            users7d: 3,
            // Accounts per model, distinct: u1 served by two rungs counts once under each.
            models: [
                { model: `gemini-2.5-flash`, accounts: 2 },
                { model: `gemini-2.5-pro`, accounts: 1 },
            ],
        });
        // The month key and the week's day keys are the same strings the meters bill by.
        expect(captured.usageWhere).toEqual({ month: `2026-08` });
        expect(captured.trialWeekWhere).toEqual({
            day: { in: [`2026-08-19`, `2026-08-20`, `2026-08-21`, `2026-08-22`, `2026-08-23`, `2026-08-24`, `2026-08-25`] },
        });
    });
});

describe(`adminUserDetail`, () => {
    it(`answers null when neither id nor email matches`, async () => {
        const prisma = { user: { findFirst: async () => null } } as unknown as PrismaClient;
        expect(await adminUserDetail(prisma, `nobody@example.com`, () => NOW)).toBeNull();
    });

    it(`assembles the support page: sandboxes with their operational columns, the plan and the meters`, async () => {
        const captured: { lookup?: unknown } = {};
        const prisma = {
            user: {
                findFirst: async (args: { where: unknown }) => {
                    captured.lookup = args.where;
                    return {
                        id: `u1`,
                        email: `Alice@Example.com`,
                        name: `Alice`,
                        image: null,
                        createdAt: new Date(`2026-08-01T00:00:00Z`),
                        termsVersion: `2026-05`,
                    };
                },
            },
            session: {
                findMany: async () => [
                    {
                        createdAt: new Date(`2026-08-25T09:00:00Z`),
                        expiresAt: new Date(`2026-09-25T09:00:00Z`),
                        ipAddress: `1.2.3.4`,
                        userAgent: `Firefox`,
                    },
                ],
            },
            account: { findMany: async () => [{ providerId: `google` }, { providerId: `google` }] },
            hostedPlan: { findUnique: async () => ({ status: `active`, currentPeriodEnd: new Date(`2026-09-01T00:00:00Z`), items: [] }) },
            trialUsage: { findMany: async () => [{ day: `2026-08-25`, messages: 3, lastModel: `gemini-2.5-flash` }] },
            hostedUsage: { aggregate: async () => ({ _sum: { minutes: 120 } }) },
            wallet: { findMany: async () => [{ id: `w1`, network: `eip155:8453`, address: `0xabc`, perPaymentMaxUsd: `1.00`, dailyCapUsd: `5.00` }] },
            walletPayment: { count: async () => 4 },
            sandbox: {
                findMany: async () => [
                    {
                        id: `sb1`,
                        name: `dev box`,
                        createdAt: new Date(`2026-08-02T00:00:00Z`),
                        lastSeenAt: null,
                        daemonUrl: null,
                        setupCodeClaimedAt: new Date(`2026-08-02T01:00:00Z`),
                        setupReport: { stage: `pulling-image`, failed: [], at: `x` },
                        bootReport: null,
                        announceRefusal: null,
                        hosted: { region: `arn`, appName: `intentic-sbx-1`, wokeAt: new Date(`2026-08-25T08:00:00Z`), idleWarnedAt: null },
                        members: [{ email: `bob@example.com`, tier: `collaborator`, acceptedAt: null }],
                    },
                ],
            },
            sandboxMember: {
                findMany: async () => [
                    {
                        tier: `viewer`,
                        acceptedAt: new Date(`2026-08-10T00:00:00Z`),
                        sandbox: { name: `team box`, owner: { email: `boss@example.com` } },
                    },
                ],
            },
            hostedStrike: {
                findMany: async () => [
                    {
                        appName: `intentic-sbx-1`,
                        kind: `cpu`,
                        measure: 0.97,
                        windowMinutes: 90,
                        action: `stopped`,
                        createdAt: new Date(`2026-08-24T10:00:00Z`),
                    },
                ],
            },
        } as unknown as PrismaClient;

        const detail = await adminUserDetail(prisma, ` alice@example.COM `, () => NOW);
        // The lookup tried both identities, email case-insensitively, needle trimmed.
        expect(captured.lookup).toEqual({
            OR: [{ id: `alice@example.COM` }, { email: { equals: `alice@example.COM`, mode: `insensitive` } }],
        });
        expect(detail?.user).toMatchObject({ id: `u1`, email: `Alice@Example.com`, termsVersion: `2026-05` });
        expect(detail?.providers).toEqual([`google`]);
        expect(detail?.plan).toEqual({ status: `active`, currentPeriodEnd: `2026-09-01T00:00:00.000Z` });
        expect(detail?.hostedMonthMinutes).toBe(120);
        expect(detail?.wallets).toEqual([
            { network: `eip155:8453`, address: `0xabc`, perPaymentMaxUsd: `1.00`, dailyCapUsd: `5.00`, payments30d: 4 },
        ]);
        expect(detail?.sandboxes[0]).toMatchObject({
            id: `sb1`,
            setupClaimedAt: `2026-08-02T01:00:00.000Z`,
            setupReport: { stage: `pulling-image` },
            hosted: { region: `arn`, wokeAt: `2026-08-25T08:00:00.000Z`, idleWarnedAt: null },
            members: [{ email: `bob@example.com`, tier: `collaborator`, accepted: false }],
        });
        expect(detail?.memberOf).toEqual([{ sandboxName: `team box`, ownerEmail: `boss@example.com`, tier: `viewer`, accepted: true }]);
        // Standing and the watch's verdicts ride along, the strike in the page's own units.
        expect(detail?.hostedSuspended).toBeNull();
        expect(detail?.strikes).toEqual([
            { appName: `intentic-sbx-1`, kind: `cpu`, measure: 0.97, windowMinutes: 90, action: `stopped`, at: `2026-08-24T10:00:00.000Z` },
        ]);
    });
});

describe(`adminUsers`, () => {
    const row = (id: string, extra?: { plan?: { status: string } | null; sandboxes?: number }) => ({
        id,
        email: `${id}@example.com`,
        name: `User ${id}`,
        image: null,
        createdAt: new Date(`2026-08-01T00:00:00Z`),
        hostedPlan: extra?.plan ?? null,
        _count: { sandboxes: extra?.sandboxes ?? 0 },
    });

    const prismaWith = (rows: ReturnType<typeof row>[], total: number, captured: { findArgs?: Record<string, unknown>; countArgs?: unknown }) =>
        ({
            user: {
                findMany: async (args: Record<string, unknown>) => {
                    captured.findArgs = args;
                    return rows;
                },
                count: async (args: unknown) => {
                    captured.countArgs = args;
                    return total;
                },
            },
        }) as unknown as PrismaClient;

    it(`maps rows to the wire shape: ISO createdAt, sandbox count, plan status only when one exists`, async () => {
        const captured: { findArgs?: Record<string, unknown> } = {};
        const prisma = prismaWith([row(`a`, { plan: { status: `active` }, sandboxes: 2 }), row(`b`)], 2, captured);
        const result = await adminUsers(prisma, { limit: 50 });
        expect(result).toEqual({
            total: 2,
            users: [
                {
                    id: `a`,
                    email: `a@example.com`,
                    name: `User a`,
                    image: null,
                    createdAt: `2026-08-01T00:00:00.000Z`,
                    sandboxCount: 2,
                    planStatus: `active`,
                },
                { id: `b`, email: `b@example.com`, name: `User b`, image: null, createdAt: `2026-08-01T00:00:00.000Z`, sandboxCount: 0 },
            ],
        });
        // No overflow row came back, so there is no next page and no cursor.
        expect(result.nextCursor).toBeUndefined();
    });

    it(`pages by one-row overflow: limit rows returned, nextCursor names the last RENDERED row`, async () => {
        const captured = {};
        const prisma = prismaWith([row(`a`), row(`b`), row(`c`)], 10, captured);
        const result = await adminUsers(prisma, { limit: 2 });
        expect(result.users.map((user) => user.id)).toEqual([`a`, `b`]);
        expect(result.nextCursor).toBe(`b`);
    });

    it(`passes the cursor through as an exclusive boundary (skip 1) and asks for limit+1 rows`, async () => {
        const captured: { findArgs?: Record<string, unknown> } = {};
        await adminUsers(prismaWith([], 0, captured), { limit: 2, cursor: `b` });
        expect(captured.findArgs).toMatchObject({ take: 3, cursor: { id: `b` }, skip: 1 });
    });

    it(`filters email OR name case-insensitively, and the SAME filter feeds the total`, async () => {
        const captured: { findArgs?: Record<string, unknown>; countArgs?: unknown } = {};
        await adminUsers(prismaWith([], 0, captured), { limit: 50, query: `  Radarsu ` });
        const where = {
            OR: [{ email: { contains: `Radarsu`, mode: `insensitive` } }, { name: { contains: `Radarsu`, mode: `insensitive` } }],
        };
        expect(captured.findArgs?.[`where`]).toEqual(where);
        expect(captured.countArgs).toEqual({ where });
    });
});

// The panel is a plain fetch against the OpenAPI surface, so this pins the whole path: query params coerced into
// contract input, the guard as an HTTP status, and the audit line.
describe(`admin over the OpenAPI wire`, () => {
    const logLines: unknown[] = [];
    const logger = { info: (fields: unknown) => logLines.push(fields), warn: () => {}, error: () => {}, debug: () => {} } as unknown as Logger;

    const serve = async (url: string, user: { email: string } | null, prisma: PrismaClient, options?: { mutations?: boolean; body?: unknown }) => {
        const handler = new OpenAPIHandler({ admin: adminRoutes });
        const context = {
            prisma,
            config: {
                // The gate's own proofs are requireAdmin's suite's; here any confirmed listed address will do.
                admin: { emails: `radarsu@gmail.com`, mutations: options?.mutations ?? false, signIn: `any` },
                hosted: { flyApiToken: ``, flyOrg: `` },
                hostedPlan: { compEmails: `` },
                betterAuth: { secret: `admin-test-secret` },
            },
            user: user ? { id: `u1`, email: user.email, name: `x`, image: null, emailVerified: true } : null,
            logger,
        } as unknown as OrpcContext;
        const request = options?.body
            ? new Request(`http://api.test${url}`, {
                  method: `POST`,
                  headers: { "content-type": `application/json` },
                  body: JSON.stringify(options.body),
              })
            : new Request(`http://api.test${url}`);
        const result = await handler.handle(request, { context, prefix: `/rpc` });
        if (!result.matched) {
            throw new Error(`route did not match`);
        }
        return result.response;
    };

    it(`parses ?limit=&query= off the query string, coerces limit, and answers the page as JSON`, async () => {
        let findArgs: Record<string, unknown> | undefined;
        const prisma = {
            user: {
                findMany: async (args: Record<string, unknown>) => {
                    findArgs = args;
                    return [];
                },
                count: async () => 0,
            },
        } as unknown as PrismaClient;
        const response = await serve(`/rpc/admin/users?limit=2&query=radar`, { email: `radarsu@gmail.com` }, prisma);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ users: [], total: 0 });
        // limit=2 arrived as a string and reached the query as the number 3 (limit plus the overflow row).
        expect(findArgs).toMatchObject({ take: 3 });
        expect(logLines).toContainEqual({ admin: `radarsu@gmail.com`, route: `admin.users` });
    });

    it(`answers 404 for an unknown account on /admin/user, and 400 when idOrEmail is missing`, async () => {
        const prisma = { user: { findFirst: async () => null } } as unknown as PrismaClient;
        expect((await serve(`/rpc/admin/user?idOrEmail=nobody`, { email: `radarsu@gmail.com` }, prisma)).status).toBe(404);
        expect((await serve(`/rpc/admin/user`, { email: `radarsu@gmail.com` }, prisma)).status).toBe(400);
    });

    it(`answers 403 to a signed-in non-admin and 401 to no session, as HTTP statuses the panel reads`, async () => {
        const prisma = {} as PrismaClient;
        expect((await serve(`/rpc/admin/overview`, { email: `visitor@example.com` }, prisma)).status).toBe(403);
        expect((await serve(`/rpc/admin/overview`, null, prisma)).status).toBe(401);
    });

    it(`refuses every mutation while ADMIN_MUTATIONS is off, even for a verified admin`, async () => {
        const prisma = {} as PrismaClient;
        const response = await serve(`/rpc/admin/machine/stop`, { email: `radarsu@gmail.com` }, prisma, {
            body: { sandboxId: `sb1`, confirm: `sb1` },
        });
        expect(response.status).toBe(403);
        expect(((await response.json()) as { message: string }).message).toContain(`ADMIN_MUTATIONS`);
    });

    it(`a mistyped confirmation is a 400 before anything is touched; a correct one reaches the action`, async () => {
        let touched = false;
        const prisma = {
            hostedMachine: {
                findUnique: async () => {
                    touched = true;
                    return null;
                },
            },
        } as unknown as PrismaClient;
        const wrong = await serve(`/rpc/admin/machine/stop`, { email: `radarsu@gmail.com` }, prisma, {
            mutations: true,
            body: { sandboxId: `sb1`, confirm: `sb2` },
        });
        expect(wrong.status).toBe(400);
        expect(touched).toBe(false);
        // The gate passed; the action answers now, declining in a sentence rather than throwing (no hosted lane).
        const right = await serve(`/rpc/admin/machine/stop`, { email: `radarsu@gmail.com` }, prisma, {
            mutations: true,
            body: { sandboxId: `sb1`, confirm: `sb1` },
        });
        expect(right.status).toBe(200);
        expect((await right.json()) as { ok: boolean }).toMatchObject({ ok: false });
    });

    it(`suspension demands the account's email retyped and a reason, refuses the admin's own account, and lifts the same way`, async () => {
        const stub = {
            user: { findUnique: async () => ({ id: `u2`, email: `victim@example.com`, hostedSuspendedAt: null, hostedSuspendedReason: null }) },
            // Nothing carried from a deleted account under the address's key.
            hostedStanding: { findUnique: async () => null },
        } as unknown as PrismaClient;
        const mismatch = await serve(`/rpc/admin/user/suspend`, { email: `radarsu@gmail.com` }, stub, {
            mutations: true,
            body: { userId: `u2`, reason: `mining`, confirmEmail: `wrong@example.com` },
        });
        expect(mismatch.status).toBe(400);
        const reasonless = await serve(`/rpc/admin/user/suspend`, { email: `radarsu@gmail.com` }, stub, {
            mutations: true,
            body: { userId: `u2`, reason: ``, confirmEmail: `victim@example.com` },
        });
        expect(reasonless.status).toBe(400);
        const self = {
            user: { findUnique: async () => ({ id: `u1`, email: `radarsu@gmail.com` }) },
        } as unknown as PrismaClient;
        const own = await serve(`/rpc/admin/user/suspend`, { email: `radarsu@gmail.com` }, self, {
            mutations: true,
            body: { userId: `u1`, reason: `mining`, confirmEmail: `radarsu@gmail.com` },
        });
        expect(own.status).toBe(400);
        // The gate passed; with no hosted lane the action declines in a sentence rather than throwing.
        const right = await serve(`/rpc/admin/user/suspend`, { email: `radarsu@gmail.com` }, stub, {
            mutations: true,
            body: { userId: `u2`, reason: `mining`, confirmEmail: `victim@example.com` },
        });
        expect(right.status).toBe(200);
        expect((await right.json()) as { ok: boolean }).toMatchObject({ ok: false });
        // Lifting an account in good standing is a sentence too, not an error.
        const lift = await serve(`/rpc/admin/user/unsuspend`, { email: `radarsu@gmail.com` }, stub, {
            mutations: true,
            body: { userId: `u2`, confirmEmail: `victim@example.com` },
        });
        expect(lift.status).toBe(200);
        expect((await lift.json()) as { ok: boolean; message: string }).toMatchObject({
            ok: false,
            message: expect.stringContaining(`not suspended`),
        });
    });

    it(`erasure demands the account's email retyped and refuses the admin's own account`, async () => {
        const prisma = {
            user: { findUnique: async () => ({ id: `u2`, email: `victim@example.com` }) },
        } as unknown as PrismaClient;
        const mismatch = await serve(`/rpc/admin/user/delete`, { email: `radarsu@gmail.com` }, prisma, {
            mutations: true,
            body: { userId: `u2`, confirmEmail: `wrong@example.com` },
        });
        expect(mismatch.status).toBe(400);
        const self = {
            user: { findUnique: async () => ({ id: `u1`, email: `radarsu@gmail.com` }) },
        } as unknown as PrismaClient;
        const own = await serve(`/rpc/admin/user/delete`, { email: `radarsu@gmail.com` }, self, {
            mutations: true,
            body: { userId: `u1`, confirmEmail: `radarsu@gmail.com` },
        });
        expect(own.status).toBe(400);
        expect(((await mismatch.json()) as { message: string }).message).not.toBe(((await own.json()) as { message: string }).message);
    });

    it(`hides a directory card only for an admin, with mutations on and the sandbox id retyped, keeping the reason`, async () => {
        const updates: unknown[] = [];
        // SAFETY: the one delegate the hide reads and writes, in the shape it selects.
        const prisma: PrismaClient = {
            directoryListing: {
                findUnique: async () => ({ name: `ops`, hiddenAt: null }),
                update: async (args: unknown) => void updates.push(args),
            },
        } as never;
        const body = { sandboxId: `sb1`, reason: `impersonates a bank`, confirm: `sb1` };
        expect((await serve(`/rpc/admin/directory/hide`, { email: `visitor@example.com` }, prisma, { mutations: true, body })).status).toBe(403);
        expect((await serve(`/rpc/admin/directory/hide`, { email: `radarsu@gmail.com` }, prisma, { body })).status).toBe(403);
        const wrong = await serve(`/rpc/admin/directory/hide`, { email: `radarsu@gmail.com` }, prisma, { mutations: true, body: { ...body, confirm: `sb2` } });
        expect(wrong.status).toBe(400);
        expect(updates).toEqual([]);
        const right = await serve(`/rpc/admin/directory/hide`, { email: `radarsu@gmail.com` }, prisma, { mutations: true, body });
        expect(right.status).toBe(200);
        expect(updates).toEqual([{ where: { sandboxId: `sb1` }, data: { hiddenAt: expect.any(Date), hiddenReason: `impersonates a bank` } }]);
    });
});

describe(`rollupAdminDaily`, () => {
    const prismaWith = (existing: boolean, captured: { windows: unknown[]; upsert?: Record<string, unknown> }) =>
        ({
            user: {
                count: async (args?: { where?: unknown }) => {
                    if (args?.where) {
                        captured.windows.push(args.where);
                    }
                    return args?.where ? 4 : 100;
                },
            },
            trialUsage: { aggregate: async () => ({ _sum: { messages: 33 } }) },
            sandbox: { count: async () => 12 },
            hostedPlan: { count: async () => 5 },
            hostedMachine: { count: async () => 6 },
            adminDailyStat: {
                findUnique: async () => (existing ? { id: `row` } : null),
                upsert: async (args: Record<string, unknown>) => {
                    captured.upsert = args;
                    return {};
                },
            },
        }) as unknown as PrismaClient;

    it(`freezes YESTERDAY under its UTC day key and reports the day's first run as created`, async () => {
        const captured: { windows: unknown[]; upsert?: Record<string, unknown> } = { windows: [] };
        const rollup = await rollupAdminDaily(prismaWith(false, captured), () => NOW);
        expect(rollup).toEqual({ day: `2026-08-24`, created: true });
        // The window is exactly yesterday's UTC day, half-open.
        expect(captured.windows[0]).toMatchObject({
            createdAt: { gte: new Date(`2026-08-24T00:00:00Z`), lt: new Date(`2026-08-25T00:00:00Z`) },
        });
        expect(captured.upsert).toMatchObject({
            where: { day: `2026-08-24` },
            create: { day: `2026-08-24`, newUsers: 4, trialMessages: 33, totalUsers: 100, plansActive: 5 },
        });
    });

    it(`re-runs as an update, not a second row, and says created: false`, async () => {
        const captured: { windows: unknown[] } = { windows: [] };
        expect((await rollupAdminDaily(prismaWith(true, captured), () => NOW)).created).toBe(false);
    });
});

describe(`adminTrends`, () => {
    it(`serves the newest 90 rows oldest-first, so a chart draws left to right`, async () => {
        const prisma = {
            adminDailyStat: {
                findMany: async (args: { take: number }) => {
                    expect(args.take).toBe(90);
                    return [
                        { day: `2026-08-24`, newUsers: 2 },
                        { day: `2026-08-23`, newUsers: 1 },
                    ];
                },
            },
        } as unknown as PrismaClient;
        const trends = await adminTrends(prisma);
        expect(trends.days.map((row) => row.day)).toEqual([`2026-08-23`, `2026-08-24`]);
    });
});

describe(`sendAdminDigest`, () => {
    const logged: { info: { fields?: Record<string, unknown>; message?: string }[]; warn: { fields?: Record<string, unknown>; message?: string }[] } =
        {
            info: [],
            warn: [],
        };
    const logger = {
        info: (fields: unknown, message?: string) =>
            logged.info.push(
                typeof fields === `object` && fields !== null && message !== undefined
                    ? { fields: fields as Record<string, unknown>, message }
                    : { message: String(fields) },
            ),
        warn: (fields: unknown, message?: string) =>
            logged.warn.push(
                typeof fields === `object` && fields !== null && message !== undefined
                    ? { fields: fields as Record<string, unknown>, message }
                    : { message: String(fields) },
            ),
        error: () => {},
        debug: () => {},
    } as unknown as Logger;

    const attentionPrisma = (latchWins: boolean, pastDue: number) =>
        ({
            adminDailyStat: { updateMany: async () => ({ count: latchWins ? 1 : 0 }) },
            sandbox: { findMany: async () => [] },
            hostedPlan: {
                findMany: async () =>
                    Array.from({ length: pastDue }, (_, index) => ({
                        currentPeriodEnd: new Date(`2026-08-01T00:00:00Z`),
                        updatedAt: new Date(`2026-08-20T00:00:00Z`),
                        user: { email: `user${index}@example.com` },
                    })),
            },
            hostedPoolMachine: { findMany: async () => [] },
            hostedStrike: { findMany: async () => [] },
            user: { findMany: async () => [] },
        }) as unknown as PrismaClient;

    it(`sends once per day: the latch losing means somebody else already sent`, async () => {
        logged.info.length = 0;
        await sendAdminDigest(attentionPrisma(false, 3), configWith(), logger, `2026-08-24`, () => NOW);
        expect(logged.info.some((entry) => entry.fields?.[`items`] !== undefined)).toBe(false);
    });

    it(`an empty feed mails nobody — the digest only exists when something needs a human`, async () => {
        logged.info.length = 0;
        await sendAdminDigest(attentionPrisma(true, 0), configWith(), logger, `2026-08-24`, () => NOW);
        expect(logged.info.some((entry) => entry.fields?.[`items`] !== undefined)).toBe(false);
    });

    it(`with items and the latch won it goes to every admin (unconfigured mailer logs the decline, still counted sent)`, async () => {
        logged.info.length = 0;
        logged.warn.length = 0;
        await sendAdminDigest(
            attentionPrisma(true, 2),
            configWith({ admin: { emails: `radarsu@gmail.com, ops@example.com`, mutations: false } }),
            logger,
            `2026-08-24`,
            () => NOW,
        );
        expect(logged.info.some((entry) => entry.fields?.[`items`] === 2 && entry.fields?.[`admins`] === 2)).toBe(true);
        // The unconfigured mailer declined twice, once per admin, instead of throwing.
        expect(logged.warn.filter((entry) => entry.message === `email unconfigured, logging link instead of sending`)).toHaveLength(2);
    });

    // (2026-10-05) What the day's sweeps left for a human rides along, and is reason enough to mail on a quiet feed: the
    // hosted reaper's forgotten apps exist only in the pass that found them.
    it(`mails the sweeps' own lines, even when the attention feed is empty`, async () => {
        logged.info.length = 0;
        const lines = [{ severity: `warning` as const, title: `2 hosted app(s) belong to sandboxes this database has no record of` }];
        await sendAdminDigest(
            attentionPrisma(true, 0),
            configWith({ admin: { emails: `ops@example.com`, mutations: false } }),
            logger,
            `2026-08-24`,
            () => NOW,
            lines,
        );
        expect(logged.info.some((entry) => entry.fields?.[`items`] === 1 && entry.message === `admin digest sent`)).toBe(true);
    });
});

describe(`admin actions`, () => {
    it(`machine stop refuses cleanly when the hosted lane is off, and when the sandbox has no machine`, async () => {
        expect((await stopHostedMachine({} as PrismaClient, configWith(), `sb1`)).ok).toBe(false);
        const hostedOn = configWith({
            hosted: { monthlyHours: 40, poolSize: 2, image: `x`, flyApiToken: `t`, flyOrg: `o` },
            ingress: { url: `https://ingress.sbx.test`, signingKey: `k`, zone: `sbx.test` },
        });
        const prisma = { hostedMachine: { findUnique: async () => null } } as unknown as PrismaClient;
        const result = await stopHostedMachine(prisma, hostedOn, `sb1`);
        expect(result.ok).toBe(false);
        expect(result.message).toContain(`sb1`);
    });

    it(`suspension stops the account's running machines now and writes the reason; lifting clears it`, async () => {
        const hostedOn = configWith({
            hosted: { monthlyHours: 40, poolSize: 2, image: `x`, flyApiToken: `t`, flyOrg: `o` },
            ingress: { url: `https://ingress.sbx.test`, signingKey: `k`, zone: `sbx.test` },
        });
        const updates: Record<string, unknown>[] = [];
        const stopped: string[] = [];
        stubGlobal(`fetch`, (url: URL | string, init?: RequestInit) => {
            const href = String(url);
            if (href.endsWith(`/stop`)) {
                stopped.push(href);
                return Promise.resolve(new Response(``, { status: 200 }));
            }
            return Promise.resolve(new Response(JSON.stringify({ id: `m1`, state: `started` })));
        });
        let standing: { hostedSuspendedAt: Date | null; hostedSuspendedReason: string | null } = {
            hostedSuspendedAt: null,
            hostedSuspendedReason: null,
        };
        const prisma = {
            user: {
                findUnique: async () => standing,
                update: async (args: { data: { hostedSuspendedAt: Date | null; hostedSuspendedReason: string | null } }) => {
                    updates.push(args.data);
                    standing = args.data;
                    return {};
                },
            },
            hostedMachine: { findMany: async () => [{ id: `h1`, appName: `intentic-sbx-a`, machineId: `m1`, sandbox: { ownerId: `u2` } }] },
        } as unknown as PrismaClient;
        const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as unknown as Logger;
        try {
            const suspended = await suspendUserHosted(prisma, hostedOn, logger, { id: `u2`, email: `victim@example.com` }, `mining`);
            expect(suspended.ok).toBe(true);
            expect(suspended.message).toContain(`one running machine was stopped`);
            expect(stopped).toEqual([expect.stringContaining(`/apps/intentic-sbx-a/machines/m1/stop`)]);
            expect(updates[0]).toMatchObject({ hostedSuspendedReason: `mining` });
            expect((await suspendUserHosted(prisma, hostedOn, logger, { id: `u2`, email: `victim@example.com` }, `again`)).ok).toBe(false);
            expect((await liftUserHosted(prisma, hostedOn, logger, { id: `u2`, email: `victim@example.com` })).ok).toBe(true);
            expect(updates[1]).toEqual({ hostedSuspendedAt: null, hostedSuspendedReason: null });
        } finally {
            unstubAllGlobals();
        }
    });

    // One sandbox with no machine, a user row to delete, and a plan row (or none): the account store the erase path
    // reads (testing.ts), with nothing hosted, so no provider is asked anything.
    const erasureStore = (plan: { stripeSubscriptionId: string; status: string } | null) =>
        fakeAccountStore({
            users: [{ id: `u1`, email: `gone@example.com`, createdAt: NOW, hostedSuspendedAt: null, hostedSuspendedReason: null }],
            sandboxes: [{ id: `sb1`, ownerId: `u1` }],
            plans: plan === null ? [] : [{ userId: `u1`, stripeCustomerId: `cus_1`, items: [], ...plan }],
        });

    it(`erasure deletes the user row and reports the address it erased (no hosted, no plan: nothing external)`, async () => {
        const store = erasureStore(null);
        const result = await deleteUserAccount(store.prisma, configWith(), logger, `u1`);
        expect(result).toEqual({ ok: true, message: `gone@example.com erased: sandboxes, grants and the hosted plan are gone with the account.` });
        expect(store.db.user.delete).toHaveBeenCalledWith({ where: { id: `u1` }, select: { email: true } });
        expect(store.rows.users).toEqual([]);
        expect(store.rows.sandboxes).toEqual([]);
    });

    it(`erasure cancels the account's live subscription and deletes its Stripe customer before the cascade takes its row`, async () => {
        const order: string[] = [];
        const store = erasureStore({ stripeSubscriptionId: `sub_1`, status: `active` });
        store.db.user.delete.mockImplementationOnce(async () => {
            order.push(`delete`);
            return { id: `u1`, email: `gone@example.com`, createdAt: NOW, hostedSuspendedAt: null, hostedSuspendedReason: null };
        });
        const gateway = {
            cancelSubscription: async (id: string) => {
                order.push(`cancel ${id}`);
                return { id, customer: `cus_1`, status: `canceled`, currentPeriodEnd: new Date(), cancelAtPeriodEnd: false, items: [] };
            },
            deleteCustomer: async (id: string) => {
                order.push(`delete customer ${id}`);
            },
        } as unknown as StripeGateway;
        const result = await deleteUserAccount(store.prisma, configWith(), logger, `u1`, gateway);
        expect(result.ok).toBe(true);
        expect(order).toEqual([`cancel sub_1`, `delete customer cus_1`, `delete`]);
        expect(store.rows.erasures).toEqual([]);
    });

    it(`erasure says so when Stripe would not delete the customer, which stays queued for the daily sweep`, async () => {
        const store = erasureStore({ stripeSubscriptionId: `sub_1`, status: `active` });
        const gateway = {
            cancelSubscription: async () => {
                throw new Error(`Stripe refused: down`);
            },
            deleteCustomer: async () => {
                throw new Error(`Stripe refused: down`);
            },
        } as unknown as StripeGateway;
        const result = await deleteUserAccount(store.prisma, configWith(), logger, `u1`, gateway);
        expect(result).toEqual({
            ok: true,
            message: `gone@example.com erased: sandboxes, grants and the hosted plan are gone with the account; the Stripe customer is queued for deletion.`,
        });
        expect(store.rows.erasures).toEqual([{ customerId: `cus_1`, subscriptionId: `sub_1` }]);
    });

    const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as unknown as Logger;
});
