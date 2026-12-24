import type { EdgeDomains, SandboxDomain } from "@intentic/api-contract";
import type { PrismaClient, SandboxDomain as DomainRow } from "@intentic/prisma";
import type { Config } from "../../config.js";
import { decryptSecret } from "../../crypto.js";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "../../durations.js";
import { sameToken } from "../edge/edge-certificate.js";
import { ingressEnabled } from "../reachability.js";
import { certificateDue, type DomainDeps, orderDomainCertificate } from "./domain-certificate.js";
import { allThere, type DomainDns, type DomainLook, DomainLookSchema, type DomainTarget, lookAtDomain, recordsOf } from "./domain-dns.js";

/* A SANDBOX'S OWN DOMAIN, from the claim to the edge and the sandbox answering at it. A row says what its owner asked
 * for and what the last look at their DNS found (domain-dns.ts). Once the records are there one certificate is ordered
 * (domain-certificate.ts), every edge machine reads it on its next ask (`edgeDomainsFor`), and the sandbox is told the
 * domain on its next announce (`announcedDomain`). Nothing else about the sandbox changes: its minted address is still
 * what it announces, what the editor talks to and what everything signed for it names. */

export const domainTargetOf = (config: Config, tunnelId: string, domain: string): DomainTarget => ({
    domain,
    sandboxId: tunnelId,
    edgeHost: new URL(config.ingress.url).hostname,
    zone: config.ingress.zone,
});

// Everything a certificate for a domain of somebody else's takes: the edge's own, and the zone its challenges go in.
export const ownDomainsConfigured = (config: Config): boolean =>
    ingressEnabled(config) &&
    config.ingress.platformToken !== `` &&
    config.intenticCloudflare.apiToken !== `` &&
    config.intenticCloudflare.zone !== ``;

// Names of the platform's own, which no sandbox may be pointed at by.
export const isPlatformName = (config: Config, domain: string): boolean =>
    [config.ingress.zone, config.intenticCloudflare.zone].some((zone) => zone !== `` && (domain === zone || domain.endsWith(`.${zone}`)));

// Parsed on the way out, since the column is JSON: a look this build cannot read is one still to be taken.
const lookOf = (row: Pick<DomainRow, `look`>): DomainLook => {
    const parsed = DomainLookSchema.safeParse(row.look);
    return parsed.success ? parsed.data : { sandbox: { state: `missing` }, apps: { state: `missing` }, proof: { state: `missing` } };
};

const isReady = (row: Pick<DomainRow, `certificate` | `readyAt`>, now: number): boolean =>
    row.certificate !== null && row.readyAt !== null && row.readyAt.getTime() <= now;

export const domainView = (target: DomainTarget, row: DomainRow, now: number): SandboxDomain => {
    const look = lookOf(row);
    const state = isReady(row, now)
        ? row.servedAt === null
            ? `sandbox`
            : `live`
        : row.certificate !== null || allThere(look)
          ? `certificate`
          : `records`;
    return {
        domain: row.domain,
        state,
        records: recordsOf(target, look),
        checkedAt: row.checkedAt.toISOString(),
        ...(row.orderError === null ? {} : { orderError: row.orderError }),
    };
};

// The domain a sandbox's addresses are shown, opened and copied under: only while both of its names reach the edge, so a
// record somebody removed sends people back to the minted address.
export type ShownDomain = Pick<DomainRow, `domain` | `certificate` | `readyAt` | `servedAt` | `look`>;
export const SHOWN_DOMAIN = { select: { domain: true, certificate: true, readyAt: true, servedAt: true, look: true } } as const;
export const shownDomain = (row: ShownDomain | null | undefined, now: number): string | undefined => {
    if (row === null || row === undefined || row.servedAt === null || !isReady(row, now)) {
        return undefined;
    }
    const look = lookOf(row);
    return look.sandbox.state === `ok` && look.apps.state === `ok` ? row.domain : undefined;
};

// When a row is looked at again by itself: soon while somebody is likely making the records or its certificate is still
// to come, and a few times a day for one that is set up, whose records may be taken away.
const nextLook = (row: Pick<DomainRow, `createdAt` | `certificate`>, look: DomainLook, now: number): Date => {
    const age = now - row.createdAt.getTime();
    const settled = allThere(look) ? row.certificate !== null : age > DAY_MS;
    return new Date(now + (settled ? 6 * HOUR_MS : allThere(look) || age < HOUR_MS ? MINUTE_MS : 10 * MINUTE_MS));
};

export interface DomainTools {
    readonly dns?: DomainDns;
    readonly order?: typeof orderDomainCertificate;
}

// Claims `domain` for a sandbox in place of the one it had, with a first look at its records.
export const setDomain = async (
    deps: DomainDeps,
    sandbox: { readonly id: string; readonly tunnelId: string },
    domain: string,
    tools: DomainTools = {},
): Promise<DomainRow> => {
    const { prisma, config } = deps;
    const held = await prisma.sandboxDomain.findUnique({ where: { sandboxId: sandbox.id } });
    if (held?.domain === domain) {
        return held;
    }
    const look = await lookAtDomain(domainTargetOf(config, sandbox.tunnelId, domain), tools.dns);
    const now = new Date();
    const row = {
        sandboxId: sandbox.id,
        domain,
        look,
        checkedAt: now,
        nextCheckAt: nextLook({ createdAt: now, certificate: null }, look, now.getTime()),
    };
    const [, made] = await prisma.$transaction([
        prisma.sandboxDomain.deleteMany({ where: { sandboxId: sandbox.id } }),
        prisma.sandboxDomain.create({ data: row }),
    ]);
    return made;
};

// Looks at a row's records again and writes down what it found; undefined when the row changed or went meanwhile.
export const lookAgain = async (deps: DomainDeps, row: DomainRow, target: DomainTarget, tools: DomainTools = {}): Promise<DomainRow | undefined> => {
    const look = await lookAtDomain(target, tools.dns);
    const now = new Date();
    const seen = { look, checkedAt: now, nextCheckAt: nextLook(row, look, now.getTime()) };
    const written = await deps.prisma.sandboxDomain.updateMany({ where: { sandboxId: row.sandboxId, domain: row.domain }, data: seen });
    return written.count === 0 ? undefined : { ...row, ...seen };
};

// Orders the certificate of a row that needs one, as long as its DNS names this sandbox.
export const certify = async (deps: DomainDeps, row: DomainRow, target: DomainTarget, again?: number, tools: DomainTools = {}): Promise<void> => {
    if (lookOf(row).proof.state === `ok` && certificateDue(row, Date.now())) {
        await (tools.order ?? orderDomainCertificate)(deps, { row, target, ...(again === undefined ? {} : { again }) });
    }
};

// How many rows one pass of the sweep takes; the rest are due again on the next, a minute later.
const PER_PASS = 20;

// Every row whose look is due, looked at and certified; a failure of one is said and costs only that one.
export const sweepDomains = async (deps: DomainDeps, tools: DomainTools = {}): Promise<number> => {
    const { prisma, config, logger } = deps;
    const now = new Date();
    const due = await prisma.sandboxDomain.findMany({
        where: { nextCheckAt: { lte: now } },
        include: { sandbox: { select: { tunnelId: true } } },
        orderBy: { nextCheckAt: `asc` },
        take: PER_PASS,
    });
    await Promise.all(
        due.map(async ({ sandbox, ...row }) => {
            const target = domainTargetOf(config, sandbox.tunnelId, row.domain);
            try {
                const seen = await lookAgain(deps, row, target, tools);
                if (seen !== undefined) {
                    await certify(deps, seen, target, undefined, tools);
                }
            } catch (error) {
                logger.warn({ domain: row.domain, err: error }, `own domain: its check failed`);
            }
        }),
    );
    return due.length;
};

export type EdgeDomainsAnswer =
    | { readonly status: 200; readonly body: EdgeDomains; readonly version: string }
    | { readonly status: 304; readonly version: string }
    | { readonly status: 401 | 404; readonly error: string };

// What an edge machine asking with `authorization` serves, or 304 when it holds that version already.
export const edgeDomainsFor = async (
    prisma: PrismaClient,
    config: Config,
    authorization: string | undefined,
    held: string | undefined,
): Promise<EdgeDomainsAnswer> => {
    if (!ownDomainsConfigured(config)) {
        return { status: 404, error: `this platform serves no own domains` };
    }
    const presented = authorization?.startsWith(`Bearer `) === true ? authorization.slice(`Bearer `.length) : ``;
    if (!sameToken(presented, config.ingress.platformToken)) {
        return { status: 401, error: `an edge presents the platform token` };
    }
    const issued = { certificate: { not: null } };
    // A domain added or renewed is issued now, and one removed is one fewer: no change leaves both as they were.
    const { _count, _max } = await prisma.sandboxDomain.aggregate({ where: issued, _count: { sandboxId: true }, _max: { issuedAt: true } });
    const version = `"${_count.sandboxId}-${_max.issuedAt?.getTime() ?? 0}"`;
    if (held === version) {
        return { status: 304, version };
    }
    const rows = await prisma.sandboxDomain.findMany({
        where: issued,
        include: { sandbox: { select: { tunnelId: true } } },
        orderBy: { issuedAt: `asc` },
    });
    const domains = rows.flatMap(({ domain, certificate, privateKey, sandbox }) =>
        certificate === null || privateKey === null
            ? []
            : [{ domain, sandboxId: sandbox.tunnelId, certificate, privateKey: decryptSecret(config, privateKey) }],
    );
    return { status: 200, body: { domains }, version };
};

// The columns of a row that say whether its sandbox is told the domain, read with the sandbox's own on an announce.
export const ANNOUNCED_DOMAIN = { select: { domain: true, certificate: true, readyAt: true, servedAt: true } } as const;

// What a daemon that answers at own domains is told on its announce: the domain, once every edge serves it, and null for
// none. The first telling is what makes it live. A daemon too old to is told nothing, and its domain is live no longer.
export const announcedDomain = async (
    prisma: PrismaClient,
    sandbox: { readonly id: string; readonly ownDomain?: Omit<ShownDomain, `look`> | null },
    answers: boolean,
    now: Date,
): Promise<{ ownDomain?: string | null }> => {
    const row = sandbox.ownDomain ?? null;
    const domain = row !== null && isReady(row, now.getTime()) ? row.domain : null;
    const serves = answers && domain !== null;
    if (row !== null && serves !== (row.servedAt !== null)) {
        await prisma.sandboxDomain.updateMany({ where: { sandboxId: sandbox.id, domain: row.domain }, data: { servedAt: serves ? now : null } });
    }
    return answers ? { ownDomain: domain } : {};
};
