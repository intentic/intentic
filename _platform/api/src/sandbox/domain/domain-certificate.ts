import { createPrivateKey, X509Certificate } from "node:crypto";
import { obtainCertificate, resolveTxtAuthoritatively } from "@intentic/base/acme";
import { errorMessage } from "@intentic/base/errors";
import type { PrismaClient } from "@intentic/prisma";
import type { Logger } from "pino";
import type { Config } from "../../config.js";
import { decryptSecret, encryptSecret } from "../../crypto.js";
import { DAY_MS, MINUTE_MS } from "../../durations.js";
import { acmeChallengeHolds, setAcmeChallenge } from "../cloudflare.js";
import { newKey, pem } from "../edge/edge-certificate.js";
import { challengeName, type DomainTarget } from "./domain-dns.js";

// The certificate of a sandbox's own domain: the domain and every name under it, on one order. A certificate per name
// would publish each forwarded port's unguessable name in the public CT logs, and meet the CA's limit of fifty a week
// for one registered domain. Ordered on the edge certificate's ACME account, whose key the CA counts its limits by.

// Renewed with this much life left, as the edge's own is.
const RENEW_WITHIN_MS = 30 * DAY_MS;

// How long an order that failed is left before the next one: the CA allows five failed validations an hour for a name.
const ORDER_AGAIN_MS = 15 * MINUTE_MS;

// How long after the first certificate every edge machine has asked for the list again (own_domains.blood asks every 30 s).
const EDGE_HEARS_MS = 40_000;

export interface DomainDeps {
    readonly prisma: PrismaClient;
    readonly config: Config;
    readonly logger: Pick<Logger, "info" | "warn">;
}

export const certificateDue = (row: { readonly certificate: string | null; readonly notAfter: Date | null }, now: number): boolean =>
    row.certificate === null || row.notAfter === null || row.notAfter.getTime() - now < RENEW_WITHIN_MS;

// Places one order for the domain when none was placed within `again`, and keeps what came of it; answers whether it
// placed one. The caller has seen the domain's DNS name this sandbox.
export const orderDomainCertificate = async (
    { prisma, config, logger }: DomainDeps,
    {
        row,
        target,
        again = ORDER_AGAIN_MS,
    }: { readonly row: { readonly sandboxId: string; readonly readyAt: Date | null }; readonly target: DomainTarget; readonly again?: number },
    order: typeof obtainCertificate = obtainCertificate,
): Promise<boolean> => {
    const { domain } = target;
    const here = { sandboxId: row.sandboxId, domain };
    const placed = new Date();
    // The claim: of two replicas, or a press and the sweep, one writes this row and orders.
    const claimed = await prisma.sandboxDomain.updateMany({
        where: { ...here, OR: [{ orderedAt: null }, { orderedAt: { lt: new Date(placed.getTime() - again) } }] },
        data: { orderedAt: placed },
    });
    if (claimed.count === 0) {
        return false;
    }
    const { apiToken, zone: dnsZone } = config.intenticCloudflare;
    const challenge = challengeName(target);
    try {
        const edge = await prisma.edgeCertificate.findUnique({ where: { zone: config.ingress.zone }, select: { accountKey: true } });
        if (edge === null) {
            throw new Error(`the edge has no certificate of its own yet`);
        }
        const certificateKey = newKey();
        const { certificate } = await order({
            directoryUrl: config.ingress.acmeDirectory,
            accountKey: createPrivateKey(decryptSecret(config, edge.accountKey)),
            certificateKey,
            hostnames: [`*.${domain}`, domain],
            // The CA asks at the owner's name and follows it here (`challengeName`).
            publishChallenge: (_asked, value) => setAcmeChallenge(apiToken, dnsZone, challenge, value),
            removeChallenge: () => setAcmeChallenge(apiToken, dnsZone, challenge, undefined),
            resolveTxt: () => resolveTxtAuthoritatively(challenge),
            confirmChallenge: (_asked, value) => acmeChallengeHolds(apiToken, dnsZone, challenge, value),
            warn: (message) => logger.warn({ domain }, `own domain certificate: ${message}`),
        });
        const issuedAt = new Date();
        const notAfter = new Date(new X509Certificate(certificate).validTo);
        await prisma.$transaction([
            // The domain's DNS names this sandbox now, so any other's claim on it is over.
            prisma.sandboxDomain.updateMany({
                where: { domain, sandboxId: { not: row.sandboxId } },
                data: { certificate: null, privateKey: null, notAfter: null, issuedAt: null, readyAt: null, servedAt: null },
            }),
            prisma.sandboxDomain.updateMany({
                where: here,
                data: {
                    certificate,
                    privateKey: encryptSecret(config, pem(certificateKey)),
                    notAfter,
                    issuedAt,
                    orderError: null,
                    readyAt: row.readyAt ?? new Date(issuedAt.getTime() + EDGE_HEARS_MS),
                },
            }),
        ]);
        logger.info({ domain, notAfter }, `own domain certificate issued`);
    } catch (error) {
        logger.warn({ domain, err: error }, `own domain certificate: the order failed`);
        await prisma.sandboxDomain.updateMany({ where: here, data: { orderError: errorMessage(error).slice(0, 500) } });
    }
    return true;
};
