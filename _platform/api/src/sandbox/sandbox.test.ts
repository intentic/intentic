import { generateKeyPairSync } from "node:crypto";
import type { HostReport } from "@intentic/api-contract";
import { sandboxSubdomain } from "@intentic/sandbox-contract/ids/hostnames";
import { verifyIdentityAssertion, verifyIdentityAssertionPq } from "@intentic/sandbox-contract/identity-assertion";
import { verifyReachabilityGrant } from "@intentic/sandbox-contract/ingress-contract";
import { sandboxIdFromToken, sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { call, ORPCError } from "@orpc/server";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import type { OrpcContext } from "../context.js";
import { heldBy } from "../org/org-holders.js";
import { INGRESS_TEST_PUBLIC_KEY, testIngressConfig } from "../testing.js";
import { RECOVERY_WINDOW_MS } from "../durations.js";
import { identityKeyOf } from "../sign-in.js";
import { grantKeysOf, identitySigningKeyPqOf } from "../token-signing/hybrid-keys.js";
import { sandboxRoutes } from "./sandbox.routes.js";
import { SUMMARISED } from "./sandbox-summary.js";
import { verifyAdoptionTicket } from "./recovery.js";
import { localWakeSignals } from "./local-wake/wake-signals.js";

const user = { id: `u1`, email: `owner@example.com`, name: `Owner`, image: null, emailVerified: true };
const sandboxRow = {
    id: `s1`,
    name: `dev`,
    image: null,
    ownerId: `u1`,
    token: `tok`,
    daemonUrl: null,
    lastSeenAt: null,
    setupCodeClaimedAt: null,
    setupReport: null,
    bootReport: null,
    announceRefusal: null,
    removedAt: null,
    removedBy: null,
    tunnelId: sandboxIdFromToken(`tok`)!,
    // A personal sandbox: no organisation holds it.
    orgId: null,
};

// Minimal prisma stub; each test supplies only the calls its route actually makes.
const fakePrisma = (overrides: Record<string, Record<string, ReturnType<typeof jest.fn>>>) => {
    const prisma = {
        ...overrides,
        $transaction: jest.fn((work: (tx: unknown) => Promise<unknown>) => work(prisma)),
        $queryRaw: jest.fn().mockResolvedValue([]),
        sandbox: {
            // A personal sandbox's row: the delete reads `orgId` under its row lock (sandbox-trash.ts).
            findUnique: jest.fn().mockResolvedValue({ tokenDigest: sha256Hex(`tok`), orgId: null, org: null }),
            findUniqueOrThrow: jest.fn().mockResolvedValue({ ...sandboxRow, hosted: null }),
            update: jest.fn().mockResolvedValue({}),
            ...overrides[`sandbox`],
        },
        hostedCleanup: { upsert: jest.fn().mockResolvedValue({}), findMany: jest.fn().mockResolvedValue([]) },
        sandboxTrash: { create: jest.fn().mockResolvedValue({}), ...overrides[`sandboxTrash`] },
        // A Google account linked, so the free lane is open (free-lane.ts), unless a test is about one without.
        account: { count: jest.fn().mockResolvedValue(1), ...overrides[`account`] },
    };
    return prisma as unknown as OrpcContext[`prisma`];
};

const context = (overrides?: Partial<OrpcContext>): OrpcContext =>
    ({
        prisma: fakePrisma({}),
        config: {
            webOrigin: `https://app.test`,
            intenticCloudflare: { apiToken: ``, zone: ``, reapDryRun: true },
            ingress: { ...testIngressConfig },
            secrets: { key: `` },
            email: { apiKey: ``, from: `` },
            hosted: { flyApiToken: `` },
        },
        user,
        logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        // No proxy in front: the same-source address cap has nothing to read and skips itself.
        headers: new Headers(),
        wakeSignals: localWakeSignals(),
        ...overrides,
    }) as OrpcContext;

afterEach(() => {
    unstubAllGlobals();
});

const expectOrpcCode = async (promise: Promise<unknown>, code: string) => {
    const error = await promise.then(
        () => undefined,
        (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(ORPCError);
    expect((error as ORPCError<string, unknown>).code).toBe(code);
    return error as ORPCError<string, unknown>;
};

describe(`sandbox routes`, () => {
    it(`rejects unauthenticated callers`, async () => {
        await expectOrpcCode(call(sandboxRoutes.list, undefined, { context: context({ user: null }) }), `UNAUTHORIZED`);
    });

    it(`404s owner-only routes for sandboxes the caller does not own`, async () => {
        const prisma = fakePrisma({ sandbox: { findFirst: jest.fn().mockResolvedValue(null) } });
        await expectOrpcCode(call(sandboxRoutes.delete, { sandboxId: `s1` }, { context: context({ prisma }) }), `NOT_FOUND`);
        await expectOrpcCode(
            call(sandboxRoutes.attach, { sandboxId: `s1`, daemonUrl: `https://sandbox.example.com` }, { context: context({ prisma }) }),
            `NOT_FOUND`,
        );
        await expectOrpcCode(call(sandboxRoutes.emailSetupLink, { sandboxId: `s1` }, { context: context({ prisma }) }), `NOT_FOUND`);
    });

    it(`attach rejects a URL the browser could never call: http, junk, or a trailing slash`, async () => {
        const prisma = fakePrisma({ sandbox: { findFirst: jest.fn().mockResolvedValue(sandboxRow), update: jest.fn() } });
        // Web app is HTTPS; an http:// daemon would be blocked as mixed content.
        await expectOrpcCode(
            call(sandboxRoutes.attach, { sandboxId: `s1`, daemonUrl: `http://sandbox.example.com` }, { context: context({ prisma }) }),
            `BAD_REQUEST`,
        );
        await expectOrpcCode(call(sandboxRoutes.attach, { sandboxId: `s1`, daemonUrl: `nonsense` }, { context: context({ prisma }) }), `BAD_REQUEST`);
        // Trailing slash is normalized, not rejected: daemon calls append an absolute path.
        const update = jest.fn().mockResolvedValue({ ...sandboxRow, daemonUrl: `https://sandbox.example.com` });
        const normalizing = fakePrisma({ sandbox: { findFirst: jest.fn().mockResolvedValue(sandboxRow), update } });
        await call(
            sandboxRoutes.attach,
            { sandboxId: `s1`, daemonUrl: `https://sandbox.example.com/` },
            { context: context({ prisma: normalizing }) },
        );
        expect(update).toHaveBeenCalledWith({
            where: { id: `s1` },
            data: { daemonUrl: `https://sandbox.example.com`, lastSeenAt: expect.any(Date), removedAt: null, removedBy: null },
            include: SUMMARISED,
        });
    });

    it(`update writes only the provided fields, a cleared one included`, async () => {
        const update = jest.fn().mockResolvedValue({ ...sandboxRow, name: `renamed` });
        const prisma = fakePrisma({ sandbox: { findFirst: jest.fn().mockResolvedValue(sandboxRow), update } });

        await call(sandboxRoutes.update, { sandboxId: `s1`, name: `renamed` }, { context: context({ prisma }) });
        expect(update).toHaveBeenCalledWith({ where: { id: `s1` }, data: { name: `renamed` }, include: SUMMARISED });

        // `null` must reach the row as a write, or clearing a logo would be silently ignored like an absent field.
        await call(sandboxRoutes.update, { sandboxId: `s1`, image: null }, { context: context({ prisma }) });
        expect(update).toHaveBeenLastCalledWith({ where: { id: `s1` }, data: { image: null }, include: SUMMARISED });
    });

    // The name and the logo are Full access's to change too; anyone below it, or not yet accepted, finds no sandbox.
    it(`update admits Full access, answers with its own tier, and 404s anyone else`, async () => {
        const update = jest.fn().mockResolvedValue({ ...sandboxRow, name: `renamed` });
        const member = jest.fn().mockResolvedValue({ sandboxId: `s1` });
        const prisma = fakePrisma({ sandbox: { findFirst: jest.fn().mockResolvedValue(null), update }, sandboxMember: { findFirst: member } });

        const summary = await call(sandboxRoutes.update, { sandboxId: `s1`, name: `renamed` }, { context: context({ prisma }) });
        expect(member).toHaveBeenCalledWith({
            where: { sandboxId: `s1`, email: user.email.toLowerCase(), acceptedAt: { not: null }, tier: `maintainer` },
            select: { sandboxId: true },
        });
        expect(update).toHaveBeenCalledWith({ where: { id: `s1` }, data: { name: `renamed` }, include: SUMMARISED });
        expect(summary).toMatchObject({ name: `renamed`, tier: `maintainer` });

        member.mockResolvedValue(null);
        update.mockClear();
        await expectOrpcCode(call(sandboxRoutes.update, { sandboxId: `s1`, name: `renamed` }, { context: context({ prisma }) }), `NOT_FOUND`);
        expect(update).not.toHaveBeenCalled();
    });

    it(`leave drops only the caller's own grant, matched on the lowercased session email`, async () => {
        const deleteMany = jest.fn().mockResolvedValue({ count: 1 });
        const prisma = fakePrisma({ sandboxMember: { deleteMany } });

        const result = await call(
            sandboxRoutes.leave,
            { sandboxId: `s1` },
            { context: context({ prisma, user: { ...user, email: `Guest@Example.com` } }) },
        );

        expect(deleteMany).toHaveBeenCalledWith({ where: { sandboxId: `s1`, email: `guest@example.com` } });
        expect(result).toEqual({ ok: true });
    });

    // Only ever mails the caller: there's no recipient input to abuse, and the link carries no credential.
    it(`emailSetupLink mails the caller's own address a link that resumes this sandbox`, async () => {
        const prisma = fakePrisma({ sandbox: { findFirst: jest.fn().mockResolvedValue({ ...sandboxRow, setupCode: `s3cr3t-code` }) } });
        const sent = jest.fn().mockResolvedValue(new Response(`{}`));
        stubGlobal(`fetch`, (_url: string, init?: RequestInit) => sent(JSON.parse(String(init?.body))));
        const config = { ...context().config, email: { apiKey: `re_test`, from: `intentic <no-reply@intentic.dev>` } };

        const result = await call(sandboxRoutes.emailSetupLink, { sandboxId: `s1` }, { context: context({ prisma, config }) });

        expect(result).toEqual({ ok: true });
        const [mail] = sent.mock.calls[0] as [{ to: string; html: string }];
        expect(mail.to).toBe(`owner@example.com`);
        expect(mail.html).toContain(`https://app.test/home?add=sandbox&finish=s1`);
        // Secrets stay off the wire; a mail is stored and forwarded by parties we have no relationship with.
        expect(mail.html).not.toContain(`s3cr3t-code`);
        expect(mail.html).not.toContain(sandboxRow.token);
    });

    // Owner email is lowercased into the payload: the daemon binds that identity as owner.
    it(`setupCode signs the reachability grant into the payload, with no provider call`, async () => {
        const update = jest.fn().mockResolvedValue(sandboxRow);
        const prisma = fakePrisma({ sandbox: { findFirst: jest.fn().mockResolvedValue(sandboxRow), update } });
        const mixedCase = { id: `u1`, email: `Owner@Example.com`, name: `Owner`, image: null, emailVerified: true };
        // Reachability is signed in-process; a fetch here is the regression this stub catches.
        stubGlobal(`fetch`, () => {
            throw new Error(`the mint must call no provider — a grant is signed in-process`);
        });

        const minted = await call(sandboxRoutes.setupCode, { sandboxId: `s1` }, { context: context({ prisma, user: mixedCase }) });

        expect(minted.hostname).toBe(`${sandboxSubdomain(sandboxIdFromToken(`tok`)!)}.sbx.test`);
        const stored = JSON.parse((update.mock.calls.at(-1)![0] as { data: { setupPayload: string } }).data.setupPayload) as Record<string, string>;
        // Verified against the public key naming this sandbox; `expect.any(String)` would also pass an empty payload.
        expect(verifyReachabilityGrant(INGRESS_TEST_PUBLIC_KEY, stored[`SANDBOX_GRANT`]!)?.sandboxId).toBe(sandboxIdFromToken(`tok`));
        expect(stored[`INGRESS_URL`]).toBe(`https://ingress.sbx.test`);
        expect(stored[`SANDBOX_HOSTNAME`]).toBe(minted.hostname);
        expect(stored[`OWNER_EMAIL`]).toBe(`owner@example.com`);
        // Nothing about reachability is written to the row; the payload is the whole handoff.
        expect(Object.keys((update.mock.calls.at(-1)![0] as { data: Record<string, unknown> }).data)).not.toContain(`tunnelId`);
    });

    // The wizard mints on every mount, so this is what a reload does. Rotating here would orphan an install already
    // running: /setup/claim and /setup/report both find the sandbox BY its code, and the claim stamp is the only
    // evidence the wizard has that the command was ever pasted.
    it(`setupCode hands back the live code rather than rotating it, so a reload keeps the claim stamp, and replaces a lapsed one`, async () => {
        const first = jest.fn().mockResolvedValue(sandboxRow);
        const firstPrisma = fakePrisma({ sandbox: { findFirst: jest.fn().mockResolvedValue(sandboxRow), update: first } });
        const minted = await call(sandboxRoutes.setupCode, { sandboxId: `s1` }, { context: context({ prisma: firstPrisma }) });

        // The row as it stands after that mint, with a machine's claim already stamped on it.
        const claimed = {
            ...sandboxRow,
            setupCode: minted.code,
            setupCodeExpiresAt: new Date(minted.expiresAt),
            setupCodeClaimedAt: new Date(),
            setupPayload: (first.mock.calls.at(-1)![0] as { data: { setupPayload: string } }).data.setupPayload,
        };
        const update = jest.fn().mockResolvedValue(claimed);
        const prisma = fakePrisma({ sandbox: { findFirst: jest.fn().mockResolvedValue(claimed), update } });

        const again = await call(sandboxRoutes.setupCode, { sandboxId: `s1` }, { context: context({ prisma }) });

        expect(again.code).toBe(minted.code);
        expect(again.expiresAt).toBe(minted.expiresAt);
        // No write at all is the claim stamp surviving; asserting on the code alone would pass a rewrite of the row.
        expect(update).not.toHaveBeenCalled();

        // A code that ran out no longer buys what the caller asks for, so it is replaced, unclaimed.
        const expired = { ...claimed, setupCodeExpiresAt: new Date(Date.now() - 1000) };
        const lapsed = fakePrisma({ sandbox: { findFirst: jest.fn().mockResolvedValue(expired), update } });
        const fresh = await call(sandboxRoutes.setupCode, { sandboxId: `s1` }, { context: context({ prisma: lapsed }) });
        expect(fresh.code).not.toBe(minted.code);
        expect(update.mock.calls.at(-1)?.[0]).toMatchObject({ data: { setupCodeClaimedAt: null } });
    });

    it(`delete drops the row and calls nothing: the row's absence IS the revocation`, async () => {
        const deleteRow = jest.fn().mockResolvedValue({});
        const trash = jest.fn().mockResolvedValue({});
        stubGlobal(`fetch`, () => {
            throw new Error(`delete must call no provider — revocation is the row going away`);
        });
        const prisma = fakePrisma({
            sandbox: { findFirst: jest.fn().mockResolvedValue(sandboxRow), delete: deleteRow },
            hostedMachine: { findUnique: jest.fn().mockResolvedValue(null) },
            sandboxTrash: { create: trash },
        });
        const before = Date.now();
        await call(sandboxRoutes.delete, { sandboxId: `s1` }, { context: context({ prisma }) });
        const after = Date.now();
        expect(deleteRow).toHaveBeenCalledTimes(1);
        expect(deleteRow).toHaveBeenCalledWith({ where: { id: `s1` } });
        // The identity goes at once; what the owner can still ask for back is this row, and only until it expires.
        expect(trash).toHaveBeenCalledTimes(1);
        const { data } = trash.mock.calls[0]![0] as { data: { name: string; ownerId: string; appName?: string; purgeAfter: Date } };
        expect(data).toMatchObject({ name: sandboxRow.name, ownerId: sandboxRow.ownerId });
        // Nothing to hold on the provider's side for a sandbox that ran on the owner's own computer.
        expect(data.appName).toBeUndefined();
        expect(data.purgeAfter.getTime()).toBeGreaterThanOrEqual(before + RECOVERY_WINDOW_MS);
        expect(data.purgeAfter.getTime()).toBeLessThanOrEqual(after + RECOVERY_WINDOW_MS);
    });

    it(`refuses to delete a sandbox an organisation holds, and touches nothing`, async () => {
        const deleteRow = jest.fn().mockResolvedValue({});
        const trash = jest.fn().mockResolvedValue({});
        // What the delete reads under the row lock: bound, as a bind that committed first left it.
        const prisma = fakePrisma({
            sandbox: {
                findFirst: jest.fn().mockResolvedValue(sandboxRow),
                findUnique: jest.fn().mockResolvedValue({ orgId: `org-1`, org: { name: `Urząd Gminy` } }),
                delete: deleteRow,
            },
            sandboxTrash: { create: trash },
        });
        await expectOrpcCode(call(sandboxRoutes.delete, { sandboxId: `s1` }, { context: context({ prisma }) }), `CONFLICT`);
        expect(deleteRow).not.toHaveBeenCalled();
        expect(trash).not.toHaveBeenCalled();
    });

    it(`reuses a cloud-start request's identity and token on retry`, async () => {
        const upsert = jest.fn().mockResolvedValue(sandboxRow);
        const prisma = fakePrisma({ sandbox: { upsert } });
        const requestId = `56ef8187-00b7-4235-9fa2-27db9121d9ee`;
        const first = await call(sandboxRoutes.create, { name: `cloud`, requestId }, { context: context({ prisma }) });
        const again = await call(sandboxRoutes.create, { name: `cloud again`, requestId }, { context: context({ prisma }) });
        expect({ id: first.id, token: first.token }).toEqual({ id: again.id, token: again.token });
        expect(upsert).toHaveBeenCalledTimes(2);
        expect(upsert.mock.calls[0]?.[0]).toMatchObject({
            where: { id: sha256Hex(JSON.stringify([user.id, requestId])) },
            create: { ownerId: user.id, name: `cloud` },
            update: {},
        });
        expect(upsert.mock.calls[1]?.[0]).toMatchObject({ where: { id: sha256Hex(JSON.stringify([user.id, requestId])) }, update: {} });
    });

    it(`flags providedAddress only for a daemonUrl under the fabric's own zone`, async () => {
        const rows = [
            { ...sandboxRow, id: `s1`, daemonUrl: `https://sandbox-abc.sbx.test` },
            { ...sandboxRow, id: `s2`, daemonUrl: `https://sandbox-def.example.com` },
            { ...sandboxRow, id: `s3` },
        ];
        const config = {
            intenticCloudflare: { apiToken: `cf-api`, zone: `intentic.dev`, reapDryRun: true },
            ingress: { ...testIngressConfig },
            secrets: { key: `` },
        } as OrpcContext[`config`];
        const prisma = fakePrisma({
            sandbox: { findMany: jest.fn().mockResolvedValueOnce(rows) },
            sandboxMember: { findMany: jest.fn().mockResolvedValue([]) },
        });

        const { sandboxes } = await call(sandboxRoutes.list, undefined, { context: context({ prisma, config }) });
        expect(sandboxes.map((sandbox) => sandbox.providedAddress)).toEqual([true, false, false]);

        // Zone defaults even with the fabric off (no signing key); it must not flag on its own.
        const tokenless = {
            intenticCloudflare: { apiToken: ``, zone: `intentic.dev`, reapDryRun: true },
            ingress: { ...testIngressConfig, signingKey: `` },
            secrets: { key: `` },
        } as OrpcContext[`config`];
        const prismaAgain = fakePrisma({
            sandbox: { findMany: jest.fn().mockResolvedValueOnce(rows) },
            sandboxMember: { findMany: jest.fn().mockResolvedValue([]) },
        });
        const { sandboxes: unflagged } = await call(sandboxRoutes.list, undefined, { context: context({ prisma: prismaAgain, config: tokenless }) });
        expect(unflagged.every((sandbox) => !sandbox.providedAddress)).toBe(true);
    });
});

// A sandbox on somebody's own machine: the platform cannot start it, so the wake is a request its keeper collects.
describe(`sandbox.wake on a sandbox intentic does not host`, () => {
    // Told only once stamped (2026-10-19), so the machine's held ask (POST /host-report/wakes) finds it when it looks.
    it(`stamps a wake request, then tells whoever holds the machine's ask`, async () => {
        const order: string[] = [];
        const update = jest.fn(async (args: { data: object }) => order.push(...Object.keys(args.data)));
        const wakeSignals = { ...localWakeSignals(), notify: jest.fn(async (tunnelId: string) => void order.push(`told ${tunnelId}`)) };
        const prisma = fakePrisma({ sandbox: { findFirst: jest.fn().mockResolvedValue({ ...sandboxRow, hosted: null }), update } });
        expect(await call(sandboxRoutes.wake, { sandboxId: `s1` }, { context: context({ prisma, wakeSignals }) })).toEqual({ ok: true, asleep: false });
        expect(order).toEqual([`wakeRequestedAt`, `told ${sandboxRow.tunnelId}`]);
    });

    // A page asks whenever its stream breaks, and a daemon under load breaks it too: only a sandbox its machine put to
    // sleep, and nothing has been heard from since, is one this ask wakes.
    it.each([
        [`put to sleep`, new Date(Date.now() - 60_000), true],
        [`that announced since`, new Date(), false],
    ])(`says whether it slept: one %s`, async (_, lastSeenAt, asleep) => {
        const at = new Date(Date.now() - 30_000).toISOString();
        const hostReport = { source: `agent`, stage: `done`, outcome: `healthy`, machine: `rog`, os: `linux`, asleep: true, checks: [], at };
        const row = { ...sandboxRow, hosted: null, hostReport, sleepCheckedAt: null, lastSeenAt };
        const prisma = fakePrisma({ sandbox: { findFirst: jest.fn().mockResolvedValue(row), update: jest.fn() } });
        expect(await call(sandboxRoutes.wake, { sandboxId: `s1` }, { context: context({ prisma }) })).toEqual({ ok: true, asleep });
    });

    it(`is NOT_FOUND for a removed sandbox, and stamps nothing`, async () => {
        const update = jest.fn();
        const prisma = fakePrisma({
            sandbox: { findFirst: jest.fn().mockResolvedValue({ ...sandboxRow, hosted: null, removedAt: new Date() }), update },
        });
        await expectOrpcCode(call(sandboxRoutes.wake, { sandboxId: `s1` }, { context: context({ prisma }) }), `NOT_FOUND`);
        expect(update).not.toHaveBeenCalled();
    });
});

const hostedConfig = {
    webOrigin: `https://app.test`,
    intenticCloudflare: { apiToken: ``, zone: ``, reapDryRun: true },
    ingress: { ...testIngressConfig },
    secrets: { key: `` },
    email: { apiKey: ``, from: `` },
    hosted: {
        flyApiToken: `fly`,
        flyOrg: `org`,
        monthlyHours: 40,
        perUser: 1,
        newAccountDays: 0,
        newAccountHours: 0,
        provisionsPerIpPerDay: 0,
        provisionsPerDomainPerDay: 0,
    },
    hostedPlan: { compEmails: ``, stripeSecretKey: ``, stripePrices: `` },
    api: { trustedIpHeader: `` },
} as unknown as OrpcContext[`config`];

/* WHO MAY START A HOSTED MACHINE, for a wake and for a new machine alike. A spent month is the platform's own code, which
 * oRPC's unknown-code fallback would report as 500; a suspended owner's machine starts for nobody, not by being released
 * and provisioned again either, and is refused before the meter is read. */
describe(`an owner the hosted lane refuses`, () => {
    const owner = (account: { hostedSuspendedAt: Date | null; hostedSuspendedReason: string | null }, minutes: number) => {
        const usage = jest.fn().mockResolvedValue([{ sandboxId: `s1`, tier: `free`, _sum: { minutes } }]);
        const prisma = fakePrisma({
            sandbox: {
                findFirst: jest
                    .fn()
                    .mockResolvedValue({ ...sandboxRow, hosted: { id: `h1`, appName: `app`, machineId: `m1`, wokeAt: null, tier: `free` } }),
            },
            user: { findUnique: jest.fn().mockResolvedValue(account) },
            hostedPlan: { findUnique: jest.fn().mockResolvedValue(null) },
            hostedUsage: { groupBy: usage },
            hostedMachine: {
                findUnique: jest.fn().mockResolvedValue(null),
                findMany: jest.fn().mockResolvedValue([]),
                count: jest.fn().mockResolvedValue(0),
            },
        });
        return { context: context({ prisma, config: hostedConfig }), usage };
    };
    const starts: [string, (on: OrpcContext) => Promise<unknown>][] = [
        [`a wake`, (on) => call(sandboxRoutes.wake, { sandboxId: `s1` }, { context: on })],
        [`a new machine`, (on) => call(sandboxRoutes.hostedProvision, { sandboxId: `s1`, token: `tok` }, { context: on })],
    ];

    it.each(starts)(`whose month is spent is refused %s with PAYMENT_REQUIRED, carrying HTTP 402`, async (_what, start) => {
        const spent = owner({ hostedSuspendedAt: null, hostedSuspendedReason: null }, 40 * 60);
        expect((await expectOrpcCode(start(spent.context), `PAYMENT_REQUIRED`)).status).toBe(402);
    });

    it.each(starts)(`who is suspended is refused %s naming the reason, and the meter is never read`, async (_what, start) => {
        const suspended = owner({ hostedSuspendedAt: new Date(), hostedSuspendedReason: `mining` }, 0);
        expect((await expectOrpcCode(start(suspended.context), `FORBIDDEN`)).message).toContain(`mining`);
        expect(suspended.usage).not.toHaveBeenCalled();
    });

    it(`who is suspended is offered nothing, and told why`, async () => {
        const suspended = owner({ hostedSuspendedAt: new Date(), hostedSuspendedReason: `mining` }, 0);
        expect(await call(sandboxRoutes.hostedOffer, undefined, { context: suspended.context })).toMatchObject({
            enabled: true,
            remaining: 0,
            suspended: true,
        });
    });
});

/* WHAT ONLY THE OWNER IS TOLD: the connect token, what the machine reported, and that two copies announce. */
it(`sandbox.list withholds the token, the host reports and the duplicate copies from a member's row, and any report from a hosted one`, async () => {
    const report: HostReport = {
        source: `agent`,
        machine: `rog`,
        os: `windows`,
        stage: `done`,
        outcome: `needs-you`,
        checks: [],
        at: `2026-09-30T12:00:00.000Z`,
    };
    const wsl: HostReport = { ...report, os: `wsl`, env: `Ubuntu`, outcome: `fixed`, at: `2026-09-30T12:05:00.000Z` };
    const minutesAgo = (minutes: number): Date => new Date(Date.now() - minutes * 60_000);
    const seen = (instance: string, host: string, at: number) => ({
        instance,
        host,
        firstAt: minutesAgo(80).toISOString(),
        at: minutesAgo(at).toISOString(),
    });
    const row = {
        ...sandboxRow,
        hostReport: { reporters: { "rog|windows|": report, "rog|wsl|Ubuntu": wsl } },
        seenInstances: [seen(`a`, `rog`, 2), seen(`b`, `omen`, 20)],
        duplicateSince: minutesAgo(30),
        hosted: null,
    };
    const prisma = fakePrisma({
        sandbox: { findMany: jest.fn().mockResolvedValue([row, { ...row, id: `s3`, hosted: { region: `iad`, warm: false, previousImage: null } }]) },
        sandboxMember: { findMany: jest.fn().mockResolvedValue([{ tier: `writer`, sandbox: { ...row, id: `s2`, ownerId: `u2`, token: `theirs` } }]) },
    });
    const { sandboxes } = await call(sandboxRoutes.list, undefined, { context: context({ prisma }) });
    const duplicateCopies = { hosts: [`rog`, `omen`], since: row.duplicateSince.toISOString() };
    expect(
        sandboxes.map(({ id, tier, token, hostReport, hostReporters, duplicateCopies: copies }) => ({
            id,
            tier,
            token,
            hostReport,
            hostReporters,
            duplicateCopies: copies,
        })),
    ).toEqual([
        { id: `s1`, tier: `owner`, token: `tok`, hostReport: wsl, hostReporters: [wsl, report], duplicateCopies },
        { id: `s3`, tier: `owner`, token: `tok`, hostReport: null, hostReporters: undefined, duplicateCopies },
        { id: `s2`, tier: `writer`, token: null, hostReport: null, hostReporters: undefined, duplicateCopies: null },
    ]);
});

describe(`sandbox.delete on a hosted sandbox`, () => {
    // A hosted machine as the trash has to record it: everything a restore needs to land on the same disk.
    const hostedMachineRow = {
        id: `h1`,
        sandboxId: `s1`,
        appName: `intentic-sbx-a`,
        machineId: `m1`,
        volumeId: `vol1`,
        region: `iad`,
        image: `registry/overlay:1`,
        baseImage: `registry/base:1`,
        baseDigest: `sha256:${`1`.repeat(64)}`,
        environmentHash: `abc123`,
        tier: `free`,
        cpuKind: `shared`,
        cpus: 4,
        memoryMb: 4096,
        volumeGb: 10,
    };

    // Trash racing a wake (specs/HostedStretch.tla): the wake opened a newer stretch after the trash read the row.
    it(`charges the stretch the row holds at the delete, and stops the machine only once the row is gone`, async () => {
        const read = new Date(Date.now() - 90 * 60_000);
        const held = new Date(Date.now() - 10 * 60_000);
        const month = held.toISOString().slice(0, 7);
        const events: string[] = [];
        const upsert = jest.fn().mockResolvedValue({});
        stubGlobal(`fetch`, (url: string, init?: RequestInit) => {
            events.push(`${init?.method ?? `GET`} ${url.split(`/`).pop()}`);
            return Promise.resolve(new Response(``, { status: 200 }));
        });
        const prisma = fakePrisma({
            sandbox: {
                findFirst: jest.fn().mockResolvedValue(sandboxRow),
                findUniqueOrThrow: jest.fn().mockResolvedValue({ ...sandboxRow, hosted: { ...hostedMachineRow, wokeAt: read } }),
                delete: jest.fn(async () => {
                    events.push(`delete sandbox`);
                    return {};
                }),
            },
            hostedMachine: {
                findUnique: jest.fn().mockResolvedValue({ ...hostedMachineRow, wokeAt: held }),
                delete: jest.fn().mockResolvedValue({}),
            },
            hostedUsage: { upsert },
        });
        await call(sandboxRoutes.delete, { sandboxId: `s1` }, { context: context({ prisma, config: hostedConfig }) });
        expect(upsert).toHaveBeenCalledTimes(1);
        expect(upsert).toHaveBeenCalledWith({
            where: { sandboxId_month_tier: { sandboxId: `s1`, month, tier: `free` } },
            create: { sandboxId: `s1`, ownerId: `u1`, month, tier: `free`, minutes: 10 },
            update: { minutes: { increment: 10 } },
        });
        expect(events).toEqual([`delete sandbox`, `POST stop`]);
    });

    it(`stops a deleted sandbox's machine and keeps its app, so the disk is there to restore onto`, async () => {
        const calls: { method: string; url: string }[] = [];
        stubGlobal(`fetch`, (url: string, init?: RequestInit) => {
            calls.push({ method: init?.method ?? `GET`, url });
            return Promise.resolve(new Response(``, { status: 200 }));
        });
        const trash = jest.fn().mockResolvedValue({});
        const prisma = fakePrisma({
            sandbox: {
                findFirst: jest.fn().mockResolvedValue(sandboxRow),
                findUniqueOrThrow: jest.fn().mockResolvedValue({ ...sandboxRow, hosted: { ...hostedMachineRow, wokeAt: null } }),
                delete: jest.fn().mockResolvedValue({}),
            },
            hostedMachine: { findUnique: jest.fn().mockResolvedValue(hostedMachineRow), delete: jest.fn().mockResolvedValue({}) },
            sandboxTrash: { create: trash },
        });
        await call(sandboxRoutes.delete, { sandboxId: `s1` }, { context: context({ prisma, config: hostedConfig }) });
        // Stopped, so it bills nothing; NOT deleted, which on Fly takes the volume with the app.
        expect(calls.filter((entry) => entry.method === `DELETE`)).toHaveLength(0);
        expect(calls.some((entry) => entry.method === `POST` && entry.url.endsWith(`/machines/m1/stop`))).toBe(true);
        const { data } = trash.mock.calls[0]![0] as { data: Record<string, unknown> };
        // The app, machine, volume and overlay are what a restore needs; the sandbox's own `image` is its logo.
        expect(data).toMatchObject({
            appName: hostedMachineRow.appName,
            machineId: hostedMachineRow.machineId,
            volumeId: hostedMachineRow.volumeId,
            region: hostedMachineRow.region,
            flyImage: hostedMachineRow.image,
            baseImage: hostedMachineRow.baseImage,
            baseDigest: hostedMachineRow.baseDigest,
            environmentHash: hostedMachineRow.environmentHash,
        });
    });
});

/* THE RECOVERY COMMAND'S FIX CODE: the owner's, for a sandbox on a machine of their own that is still there. */
// The platform's word that the caller controls their address (identity-assertion.ts): for a sandbox they own or joined,
// verifiable with the identity key alone, and only for an address a code or Google confirmed.
describe(`sandbox.identityAssertion`, () => {
    const keys = generateKeyPairSync(`ed25519`, {
        publicKeyEncoding: { type: `spki`, format: `pem` },
        privateKeyEncoding: { type: `pkcs8`, format: `pem` },
    });
    const signingConfig = (signingKey: string, email = true): OrpcContext[`config`] =>
        // SAFETY: the route reads only these sections of config, and the suite's context() builds its config as the same
        // partial object.
        ({ ...context().config, signIn: { email }, identity: { signingKey }, betterAuth: { secret: `s` } }) as OrpcContext[`config`];
    const signing = (signingKey: string): Partial<OrpcContext> => ({ config: signingConfig(signingKey) });
    const owned = (found: { token: string; daemonTokens?: string[] } | null, googleAccounts = 0) => {
        // A row from a daemon that named no version-2 tokens, unless the case says otherwise.
        const findFirst = jest.fn().mockResolvedValue(found === null ? null : { daemonTokens: [], ...found });
        return {
            findFirst,
            prisma: fakePrisma({ sandbox: { findFirst }, account: { count: jest.fn().mockResolvedValue(googleAccounts) } }),
        };
    };

    it(`signs the caller's address for a sandbox they own or accepted an invitation to, named by its tunnel id`, async () => {
        const { prisma, findFirst } = owned({ token: `tok` });
        const minted = await call(
            sandboxRoutes.identityAssertion,
            { sandboxId: `s1` },
            { context: context({ ...signing(keys.privateKey), prisma, user: { ...user, email: `Owner@Example.com` } }) },
        );
        expect(verifyIdentityAssertion(keys.publicKey, minted.assertion, Date.now())).toMatchObject({
            sandboxId: sandboxIdFromToken(`tok`),
            email: `owner@example.com`,
            method: `email`,
        });
        // How the platform confirmed the address is said too: Google, for an account with Google linked.
        const linked = context({ ...signing(keys.privateKey), prisma: owned({ token: `tok` }, 1).prisma });
        const { assertion } = await call(sandboxRoutes.identityAssertion, { sandboxId: `s1` }, { context: linked });
        expect(verifyIdentityAssertion(keys.publicKey, assertion, Date.now())).toMatchObject({ method: `google` });
        expect(findFirst).toHaveBeenCalledWith({
            where: { id: `s1`, OR: [heldBy({ id: `u1`, email: `owner@example.com` }), { members: { some: { email: `owner@example.com`, acceptedAt: { not: null } } } }] },
            select: { token: true, daemonTokens: true },
        });
    });

    // (2026-12-01) A daemon that said on its announce that it verifies pa2 is handed one, signed with the hybrid key.
    it(`signs with the hybrid key for a daemon that verifies pa2, and the classical one for every other`, async () => {
        const config = signingConfig(keys.privateKey);
        const mint = async (daemonTokens: string[]) =>
            (
                await call(
                    sandboxRoutes.identityAssertion,
                    { sandboxId: `s1` },
                    { context: context({ config, prisma: owned({ token: `tok`, daemonTokens }).prisma }) },
                )
            ).assertion;
        const hybrid = await mint([`pa2`, `sp2`]);
        expect(hybrid.startsWith(`pa2.`)).toBe(true);
        expect(verifyIdentityAssertionPq(identitySigningKeyPqOf(config).public, hybrid, Date.now())).toMatchObject({
            sandboxId: sandboxIdFromToken(`tok`),
        });
        const classical = await mint([`sp2`]);
        expect(classical.startsWith(`pa1.`)).toBe(true);
        expect(verifyIdentityAssertion(keys.publicKey, classical, Date.now())).toMatchObject({ sandboxId: sandboxIdFromToken(`tok`) });
    });

    // 2026-10-26: production had no IDENTITY_SIGNING_KEY, and this answered NOT_FOUND to every invited email member.
    it(`signs with the key derived from the session secret when none is configured`, async () => {
        const unset = signingConfig(``);
        const minted = await call(
            sandboxRoutes.identityAssertion,
            { sandboxId: `s1` },
            { context: context({ config: unset, prisma: owned({ token: `tok` }).prisma }) },
        );
        expect(verifyIdentityAssertion(identityKeyOf(unset), minted.assertion, Date.now())).toMatchObject({
            sandboxId: sandboxIdFromToken(`tok`),
        });
    });

    it(`vouches for nothing where email sign-in is off, for an unconfirmed address, or for a sandbox the caller is not in`, async () => {
        await expect(
            call(
                sandboxRoutes.identityAssertion,
                { sandboxId: `s1` },
                {
                    context: context({ config: signingConfig(keys.privateKey, false), prisma: owned({ token: `tok` }).prisma }),
                },
            ),
        ).rejects.toMatchObject({
            code: `NOT_FOUND`,
        });
        await expect(
            call(
                sandboxRoutes.identityAssertion,
                { sandboxId: `s1` },
                {
                    context: context({
                        ...signing(keys.privateKey),
                        prisma: owned({ token: `tok` }).prisma,
                        user: { ...user, emailVerified: false },
                    }),
                },
            ),
        ).rejects.toMatchObject({ code: `FORBIDDEN` });
        await expect(
            call(
                sandboxRoutes.identityAssertion,
                { sandboxId: `s1` },
                { context: context({ ...signing(keys.privateKey), prisma: owned(null).prisma }) },
            ),
        ).rejects.toMatchObject({
            code: `NOT_FOUND`,
        });
    });
});

describe(`sandbox.fixCode`, () => {
    const asking = (row: object | null = sandboxRow, hosted: { id: string } | null = null) => {
        const update = jest.fn().mockResolvedValue({});
        const prisma = fakePrisma({
            sandbox: { findFirst: jest.fn().mockResolvedValue(row), update },
            hostedMachine: { findUnique: jest.fn().mockResolvedValue(hosted) },
        });
        return { asked: call(sandboxRoutes.fixCode, { sandboxId: `s1` }, { context: context({ prisma }) }), update };
    };

    it(`mints a code valid for thirty minutes onto the owner's row`, async () => {
        const before = Date.now();
        const { asked, update } = asking();
        const minted = await asked;
        expect(Date.parse(minted.expiresAt) - before).toBeWithin(30 * 60_000, 31 * 60_000);
        expect(update).toHaveBeenCalledWith({ where: { id: `s1` }, data: { fixCode: minted.code, fixCodeExpiresAt: new Date(minted.expiresAt) } });
    });

    it.each<[string, object | null, { id: string } | null]>([
        [`a sandbox the caller does not own`, null, null],
        [`a hosted sandbox`, sandboxRow, { id: `h1` }],
        [`a sandbox whose container was removed`, { ...sandboxRow, removedAt: new Date(), removedBy: `rog` }, null],
    ])(`is NOT_FOUND for %s, and writes nothing`, async (_what, row, hosted) => {
        const { asked, update } = asking(row, hosted);
        await expectOrpcCode(asked, `NOT_FOUND`);
        expect(update).not.toHaveBeenCalled();
    });
});

/* ASLEEP ON ITS OWN MACHINE, ON EVERY ROLE'S ROW (2026-10-29): the report it is read from stays the owner's, but whether
 * the sandbox sleeps and whether its machine can start it are owed to anyone who would otherwise read it as broken. */
describe(`sandbox.list and a sleeping sandbox`, () => {
    it(`says asleep and wakeable on the owner's row and a member's alike, and nothing for a hosted sandbox`, async () => {
        const at = new Date(Date.now() - 30_000);
        const asleep: HostReport = {
            source: `agent`,
            machine: `omen`,
            os: `windows`,
            stage: `done`,
            outcome: `healthy`,
            checks: [],
            asleep: true,
            at: at.toISOString(),
        };
        const row = { ...sandboxRow, hostReport: asleep, sleepCheckedAt: null, lastSeenAt: new Date(Date.now() - 60 * 60_000), hosted: null };
        const prisma = fakePrisma({
            sandbox: {
                findMany: jest.fn().mockResolvedValue([row, { ...row, id: `s3`, hosted: { region: `iad`, warm: false, previousImage: null } }]),
            },
            sandboxMember: { findMany: jest.fn().mockResolvedValue([{ tier: `viewer`, sandbox: { ...row, id: `s2`, ownerId: `u2` } }]) },
        });
        const { sandboxes } = await call(sandboxRoutes.list, undefined, { context: context({ prisma }) });
        expect(sandboxes.map(({ id, sleep, hostReport }) => ({ id, sleep, reported: hostReport !== null }))).toEqual([
            { id: `s1`, sleep: { heardAt: at.toISOString(), wakeable: true }, reported: true },
            { id: `s3`, sleep: null, reported: false },
            { id: `s2`, sleep: { heardAt: at.toISOString(), wakeable: true }, reported: false },
        ]);
    });
});

// The recovery screen's two questions of the registry (recovery.ts): what it holds of ids the editor remembers, and a
// ticket to adopt one it holds nothing of. A ticket is never minted for an id it holds (anyone's) or deleted.
describe(`recovery`, () => {
    const SANDBOX = `0123456789ab`;
    const registry = (rows: { id: string; tunnelId: string; ownerId: string }[], tombstones: string[]) =>
        fakePrisma({
            sandbox: { findMany: jest.fn().mockResolvedValue(rows) },
            sandboxTombstone: { findMany: jest.fn().mockResolvedValue(tombstones.map((tunnelId) => ({ tunnelId }))) },
        });
    it(`tickets an id the registry has no record of, for the signed-in account`, async () => {
        const answer = await call(sandboxRoutes.adoptionTicket, { sandboxId: SANDBOX }, { context: context({ prisma: registry([], []) }) });
        // at2, signed with the hybrid twin of the ingress key (hybrid-keys.ts).
        expect(answer.ticket.startsWith(`at2.`)).toBe(true);
        expect(verifyAdoptionTicket(grantKeysOf(context().config), answer.ticket, Date.now())).toEqual({
            sandboxId: SANDBOX,
            userId: `u1`,
            expiresAt: Math.floor(Date.parse(answer.expiresAt) / 1000) * 1000,
        });
    });

    it.each<[string, { ownerId: string }[], string[], string]>([
        [`the caller's own`, [{ ownerId: `u1` }], [], `CONFLICT`],
        [`another account's`, [{ ownerId: `u2` }], [], `CONFLICT`],
        [`deleted`, [], [SANDBOX], `NOT_FOUND`],
    ])(`refuses a ticket for an id that is %s`, async (_what, rows, tombstones, code) => {
        const prisma = registry(
            rows.map((row) => ({ ...row, id: `s1`, tunnelId: SANDBOX })),
            tombstones,
        );
        await expectOrpcCode(call(sandboxRoutes.adoptionTicket, { sandboxId: SANDBOX }, { context: context({ prisma }) }), code);
    });
});

/* EVERY LIST CARRIES A READ OF FLY: a hung provider once held the editor's sandbox list for Fly's own 30 s deadline. */
describe(`hosted machine state on a sandbox summary`, () => {
    const listed = async () => {
        const prisma = fakePrisma({
            sandbox: {
                findMany: jest
                    .fn()
                    .mockResolvedValue([{ ...sandboxRow, hosted: { appName: `test-app`, machineId: `m1`, region: `iad`, warm: false } }]),
            },
            sandboxMember: { findMany: jest.fn().mockResolvedValue([]) },
        });
        const { sandboxes } = await call(sandboxRoutes.list, undefined, { context: context({ prisma, config: hostedConfig }) });
        return sandboxes[0]?.hosted?.state;
    };

    it(`reads Fly's word on a short deadline, and a failed read as unknown, never asleep`, async () => {
        const deadline = jest.spyOn(AbortSignal, `timeout`);
        stubGlobal(`fetch`, async () => Response.json({ id: `m1`, state: `stopped` }));
        expect(await listed()).toBe(`asleep`);
        expect(deadline.mock.calls.map(([ms]) => ms)).toContain(2_000);
        deadline.mockRestore();
        stubGlobal(`fetch`, async () => new Response(`unavailable`, { status: 503 }));
        expect(await listed()).toBe(`unknown`);
    });
});
