import { generateKeyPairSync } from "node:crypto";
import type { NameLookup, obtainCertificate } from "@intentic/base/acme";
import type { PrismaClient, SandboxDomain } from "@intentic/prisma";
import type { Logger } from "pino";
import type { Config } from "../../config.js";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "../../durations.js";
import { testIngressConfig } from "../../testing.js";
import { CERTIFICATE, NOT_AFTER } from "../edge/edge-certificate.testing.js";
import { orderDomainCertificate } from "./domain-certificate.js";
import { challengeName, type DomainDns } from "./domain-dns.js";
import {
    announcedDomain,
    certify,
    domainTargetOf,
    domainView,
    edgeDomainsFor,
    isPlatformName,
    setDomain,
    shownDomain,
    sweepDomains,
} from "./sandbox-domain.js";

// An own domain from the owner's claim to the edge and the sandbox answering at it, over one table held in memory.

const config = {
    secrets: { key: `` },
    intenticCloudflare: { apiToken: `cf`, zone: `test-platform.test` },
    ingress: { ...testIngressConfig, platformToken: `edge-token`, acmeDirectory: `https://ca.test/directory` },
} as unknown as Config;

const logger = { info: () => undefined, warn: () => undefined } as unknown as Logger;
const accountKey = generateKeyPairSync(`ec`, { namedCurve: `P-256` }).privateKey.export({ type: `pkcs8`, format: `pem` }).toString();

const TUNNELS: Record<string, string> = { mine: `abcdef012345`, theirs: `0123456789ab` };

type Where = Record<string, unknown>;
const holds = (row: SandboxDomain, where: Where): boolean =>
    Object.entries(where).every(([key, wanted]) => {
        if (key === `OR`) {
            return (wanted as Where[]).some((each) => holds(row, each));
        }
        const value = row[key as keyof SandboxDomain];
        if (wanted === null || typeof wanted !== `object`) {
            return value === wanted;
        }
        const { not, lt, lte } = wanted as { not?: unknown; lt?: Date; lte?: Date };
        return (
            (not === undefined || value !== not) &&
            (lt === undefined || (value instanceof Date && value < lt)) &&
            (lte === undefined || (value instanceof Date && value <= lte))
        );
    });

const EMPTY = {
    certificate: null,
    privateKey: null,
    notAfter: null,
    issuedAt: null,
    orderedAt: null,
    orderError: null,
    readyAt: null,
    servedAt: null,
};

// The `sandbox_domain` table, as the queries here use it.
const table = () => {
    const rows = new Map<string, SandboxDomain>();
    const found = (where: Where): SandboxDomain[] => [...rows.values()].filter((row) => holds(row, where));
    const withSandbox = (row: SandboxDomain) => ({ ...row, sandbox: { tunnelId: TUNNELS[row.sandboxId] ?? `` } });
    const sandboxDomain = {
        findUnique: async ({ where }: { where: Where }) => found(where)[0] ?? null,
        findMany: async ({ where }: { where: Where }) => found(where).map(withSandbox),
        create: async ({ data }: { data: Partial<SandboxDomain> }) => {
            const row = { ...EMPTY, createdAt: new Date(), ...data } as SandboxDomain;
            rows.set(row.sandboxId, row);
            return row;
        },
        updateMany: async ({ where, data }: { where: Where; data: Partial<SandboxDomain> }) => {
            const hit = found(where);
            for (const row of hit) {
                rows.set(row.sandboxId, { ...row, ...data });
            }
            return { count: hit.length };
        },
        deleteMany: async ({ where }: { where: Where }) => {
            const hit = found(where);
            for (const row of hit) {
                rows.delete(row.sandboxId);
            }
            return { count: hit.length };
        },
        aggregate: async ({ where }: { where: Where }) => {
            const hit = found(where);
            const newest = Math.max(0, ...hit.map((row) => row.issuedAt?.getTime() ?? 0));
            return { _count: { sandboxId: hit.length }, _max: { issuedAt: newest === 0 ? null : new Date(newest) } };
        },
    };
    const prisma = {
        sandboxDomain,
        edgeCertificate: { findUnique: async () => ({ accountKey }) },
        $transaction: (work: Promise<unknown>[]) => Promise.all(work),
    } as unknown as PrismaClient;
    const patch = (sandboxId: string, data: Partial<SandboxDomain>): void => {
        const row = rows.get(sandboxId);
        if (row !== undefined) {
            rows.set(sandboxId, { ...row, ...data });
        }
    };
    return { prisma, row: (sandboxId: string) => rows.get(sandboxId), patch };
};

const EDGE = `198.51.100.9`;
const mine = { id: `mine`, tunnelId: `abcdef012345` };
const theirs = { id: `theirs`, tunnelId: `0123456789ab` };
const target = domainTargetOf(config, mine.tunnelId, `dev.acme.test`);

// DNS where the domain and the names under it are at the edge, and the challenge names `sandboxId`'s sandbox (none yet).
const dnsNaming = (sandboxId: string | undefined): DomainDns => ({
    zoneOf: async () => ({ zone: `acme.test`, nameservers: [] }),
    addresses: async () => [EDGE],
    lookUp: async (name): Promise<NameLookup | undefined> => {
        if (sandboxId === undefined) {
            return undefined;
        }
        return name.startsWith(`_acme-challenge.`)
            ? { cname: challengeName({ sandboxId, zone: `sbx.test` }), addresses: [] }
            : { cname: `ingress.sbx.test`, addresses: [] };
    },
});

const issues = () => jest.fn(async (_options: Parameters<typeof obtainCertificate>[0]) => ({ certificate: CERTIFICATE }));
const ordering =
    (order: typeof obtainCertificate): typeof orderDomainCertificate =>
    (deps, asked) =>
        orderDomainCertificate(deps, asked, order);

it(`goes from the owner's claim to live: records, certificate, the edge's list, the sandbox's announce`, async () => {
    const { prisma, row, patch } = table();
    const deps = { prisma, config, logger };
    const view = () => domainView(target, row(`mine`)!, Date.now());

    await setDomain(deps, mine, `dev.acme.test`, { dns: dnsNaming(undefined) });
    expect(view().state).toBe(`records`);
    expect(view().records.map(({ state }) => state)).toEqual([`missing`, `missing`, `missing`]);
    // Nobody has to press anything: the sweep finds the records once they are made.
    expect(row(`mine`)!.nextCheckAt.getTime() - Date.now()).toBeLessThanOrEqual(MINUTE_MS);

    patch(`mine`, { nextCheckAt: new Date(Date.now() - 1) });
    const order = issues();
    expect(await sweepDomains(deps, { dns: dnsNaming(mine.tunnelId), order: ordering(order) })).toBe(1);
    expect(order).toHaveBeenCalledTimes(1);
    expect(order.mock.calls[0]?.[0].hostnames).toEqual([`*.dev.acme.test`, `dev.acme.test`]);
    expect(row(`mine`)).toMatchObject({ certificate: CERTIFICATE, notAfter: NOT_AFTER, orderError: null });

    // Not announced before every edge machine has asked for the list again.
    expect(view().state).toBe(`certificate`);
    expect(await announcedDomain(prisma, { id: `mine`, ownDomain: row(`mine`)! }, true, new Date())).toEqual({ ownDomain: null });
    patch(`mine`, { readyAt: new Date(Date.now() - 1) });
    expect(view().state).toBe(`sandbox`);
    expect(shownDomain(row(`mine`), Date.now())).toBeUndefined();

    expect(await announcedDomain(prisma, { id: `mine`, ownDomain: row(`mine`)! }, true, new Date())).toEqual({ ownDomain: `dev.acme.test` });
    expect(view().state).toBe(`live`);
    expect(shownDomain(row(`mine`), Date.now())).toBe(`dev.acme.test`);
});

it(`hands an edge every certified domain once, and 304 until something changes`, async () => {
    const { prisma, patch } = table();
    const deps = { prisma, config, logger };
    await setDomain(deps, mine, `dev.acme.test`, { dns: dnsNaming(mine.tunnelId) });
    const none = await edgeDomainsFor(prisma, config, `Bearer edge-token`, undefined);
    expect(none).toMatchObject({ status: 200, body: { domains: [] } });

    patch(`mine`, { certificate: CERTIFICATE, privateKey: `the key`, issuedAt: new Date() });
    const one = await edgeDomainsFor(prisma, config, `Bearer edge-token`, none.status === 200 ? none.version : undefined);
    expect(one).toMatchObject({
        status: 200,
        body: { domains: [{ domain: `dev.acme.test`, sandboxId: `abcdef012345`, certificate: CERTIFICATE, privateKey: `the key` }] },
    });
    const version = one.status === 200 ? one.version : ``;
    expect(await edgeDomainsFor(prisma, config, `Bearer edge-token`, version)).toEqual({ status: 304, version });

    expect((await edgeDomainsFor(prisma, config, `Bearer another`, version)).status).toBe(401);
    expect(
        (await edgeDomainsFor(prisma, { ...config, intenticCloudflare: { apiToken: ``, zone: `` } } as Config, `Bearer edge-token`, version)).status,
    ).toBe(404);
});

it(`gives a domain to the sandbox its DNS names, and takes it from the one it named before`, async () => {
    const { prisma, row } = table();
    const deps = { prisma, config, logger };
    const order = issues();
    const theirTarget = domainTargetOf(config, theirs.tunnelId, `dev.acme.test`);
    await setDomain(deps, mine, `dev.acme.test`, { dns: dnsNaming(mine.tunnelId) });
    await certify(deps, row(`mine`)!, target, undefined, { order: ordering(order) });

    // A claim alone changes nothing: its proof names the other sandbox.
    await setDomain(deps, theirs, `dev.acme.test`, { dns: dnsNaming(mine.tunnelId) });
    await certify(deps, row(`theirs`)!, theirTarget, undefined, { order: ordering(order) });
    expect(order).toHaveBeenCalledTimes(1);
    expect(row(`mine`)?.certificate).toBe(CERTIFICATE);

    await setDomain(deps, { ...theirs }, `other.acme.test`, { dns: dnsNaming(undefined) });
    await setDomain(deps, theirs, `dev.acme.test`, { dns: dnsNaming(theirs.tunnelId) });
    await certify(deps, row(`theirs`)!, theirTarget, undefined, { order: ordering(order) });
    expect(row(`theirs`)?.certificate).toBe(CERTIFICATE);
    expect(row(`mine`)).toMatchObject({ certificate: null, privateKey: null, servedAt: null });
});

it(`says why an order failed, waits before the next, and never places two at once`, async () => {
    const { prisma, row, patch } = table();
    const deps = { prisma, config, logger };
    await setDomain(deps, mine, `dev.acme.test`, { dns: dnsNaming(mine.tunnelId) });
    const refused = jest.fn(async () => {
        throw new Error(`the CA could not validate dev.acme.test`);
    });
    await Promise.all([1, 2].map(() => certify(deps, row(`mine`)!, target, undefined, { order: ordering(refused) })));
    expect(refused).toHaveBeenCalledTimes(1);
    expect(domainView(target, row(`mine`)!, Date.now())).toMatchObject({
        state: `certificate`,
        orderError: `the CA could not validate dev.acme.test`,
    });

    const order = issues();
    await certify(deps, row(`mine`)!, target, undefined, { order: ordering(order) });
    expect(order).not.toHaveBeenCalled();
    patch(`mine`, { orderedAt: new Date(Date.now() - HOUR_MS) });
    await certify(deps, row(`mine`)!, target, undefined, { order: ordering(order) });
    expect(row(`mine`)).toMatchObject({ certificate: CERTIFICATE, orderError: null });
});

it(`renews with a month left, and leaves a fresher certificate and its readiness alone`, async () => {
    const { prisma, row, patch } = table();
    const deps = { prisma, config, logger };
    const order = issues();
    await setDomain(deps, mine, `dev.acme.test`, { dns: dnsNaming(mine.tunnelId) });
    const readyAt = new Date(Date.now() - 60 * DAY_MS);
    patch(`mine`, { certificate: `held`, notAfter: new Date(Date.now() + 40 * DAY_MS), readyAt, servedAt: readyAt });
    await certify(deps, row(`mine`)!, target, undefined, { order: ordering(order) });
    expect(order).not.toHaveBeenCalled();
    patch(`mine`, { notAfter: new Date(Date.now() + 20 * DAY_MS) });
    await certify(deps, row(`mine`)!, target, undefined, { order: ordering(order) });
    expect(row(`mine`)).toMatchObject({ certificate: CERTIFICATE, readyAt, servedAt: readyAt });
});

it(`shows the minted address again when a record is taken away or the daemon goes back to one too old`, async () => {
    const { prisma, row, patch } = table();
    const deps = { prisma, config, logger };
    await setDomain(deps, mine, `dev.acme.test`, { dns: dnsNaming(mine.tunnelId) });
    const past = new Date(Date.now() - 1);
    patch(`mine`, { certificate: CERTIFICATE, notAfter: new Date(Date.now() + 80 * DAY_MS), readyAt: past, servedAt: past, nextCheckAt: past });
    expect(shownDomain(row(`mine`), Date.now())).toBe(`dev.acme.test`);

    await sweepDomains(deps, { dns: dnsNaming(undefined) });
    expect(shownDomain(row(`mine`), Date.now())).toBeUndefined();
    expect(domainView(target, row(`mine`)!, Date.now()).state).toBe(`live`);

    expect(await announcedDomain(prisma, { id: `mine`, ownDomain: row(`mine`)! }, false, new Date())).toEqual({});
    expect(row(`mine`)?.servedAt).toBeNull();
});

it(`keeps the platform's own names out`, () => {
    expect(isPlatformName(config, `sbx.test`)).toBe(true);
    expect(isPlatformName(config, `x.test-platform.test`)).toBe(true);
    expect(isPlatformName(config, `notsbx.test`)).toBe(false);
});
