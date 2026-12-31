import type { AnnounceRefusal, BootReport, SetupReport } from "@intentic/api-contract";
import type { Prisma } from "@intentic/prisma";
import { localHostname } from "@intentic/sandbox-contract/ids/hostnames";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import { sandboxIdFromToken } from "@intentic/sandbox-contract/tunnel-ids";
import type { Config } from "../config.js";
import type { OrpcContext } from "../context.js";
import { decryptSecret } from "../crypto.js";
import { activeHostOf } from "./active/active-host.js";
import { duplicateCopiesOf } from "./announce/announce-copies.js";
import { SHOWN_DOMAIN, type ShownDomain, shownDomain } from "./domain/sandbox-domain.js";
import { edgeTransports } from "./edge/edge-transports.js";
import { hostReportsOf, sleepOf } from "./host-report.js";
import { hostedSummaryOf } from "./hosted/fly/hosted-state.js";
import { ingressEnabled } from "./reachability.js";
import { secondSummaryOf, takenOverOf } from "./second/second-host.js";
import { silenceSummaryOf, TOLD_SILENCE } from "./silence/silence.routes.js";

// The relations a summary is made from (`toSummary`).
export const SUMMARISED = { hosted: true, ownDomain: SHOWN_DOMAIN, org: { select: { id: true, name: true } }, silences: TOLD_SILENCE } as const;

// Ingress's wildcard zone when the fabric is configured; a zone default alone must not flag a sandbox.
const intenticZoneOf = (context: OrpcContext): string | undefined => (ingressEnabled(context.config) ? context.config.ingress.zone : undefined);

// Loopback-certified name, from the zone that holds its DNS — not the ingress's reachability zone (they diverged when
// reachability moved off Cloudflare; see cloudflare.ts ensureLocalDnsRecord). Null when there's no local candidate.
const loopbackHostname = (config: Config, encryptedToken: string): string | null => {
    const { apiToken, zone } = config.intenticCloudflare;
    if (apiToken === `` || zone === ``) {
        return null;
    }
    const id = sandboxIdFromToken(decryptSecret(config, encryptedToken));
    return id === undefined ? null : localHostname(id, zone);
};

/* THE CONNECT TOKEN IS THE OWNER'S AND ONLY THE OWNER'S: decrypted onto their row, null on a member's. */
const connectTokenFor = (config: Config, encryptedToken: string, tier: MemberTier): string | null =>
    tier === `owner` ? decryptSecret(config, encryptedToken) : null;

// Every timestamp on the wire is ISO or null; one spelling, so the summary below reads as a list of fields.
const isoOrNull = (at: Date | null): string | null => (at === null ? null : at.toISOString());
// Whether the row is pinned to a listed identity (listed-identity.ts): a key fingerprint is held.
const isPinned = (listedKey: string | null | undefined): boolean => listedKey !== null && listedKey !== undefined;

// Shape a sandbox row for the browser. `tier` is the caller's relationship, owner rows drive management, member
// rows are access-only. daemonUrl is what the browser needs to reach the daemon directly (plus, for the owner,
// the connect token above); daemonUrl + lastSeenAt come from the daemon's announce.
// `providedAddress` flags a daemonUrl under the platform's own zone, the browser reads it to tell a sandbox we
// made reachable (through the edge, down its tunnel) from one the owner attached behind a domain of
// their own.
// `setupCodeClaimedAt` rides along for the setup wizard: it is the platform's only evidence that the pasted
// command reached a machine, and the wizard's wait reads very differently before and after it.
// `hostReport` is what the machine a sandbox runs on last found of it (host-report.ts), the owner's alone like the
// token, and only for a sandbox on a machine of its own: a hosted one is narrated by hostedStatus. `hostReporters` is
// the newest report of each machine and environment that reported, newest first, on the same rows (2026-10-05).
// `sleep` says a sandbox asleep on its own machine and whether that machine can wake it (host-report.ts `sleepOf`), on
// every tier's row, since the report it is read from is the owner's alone (2026-10-29).
// `duplicateCopies` names two copies of the sandbox announcing side by side (announce-copies.ts), on the owner's row:
// only the owner can remove one of them (2026-10-05).
export const toSummary = async (
    sandbox: {
        id: string;
        name: string;
        image: string | null;
        // Absent from a caller that selected columns without it; reads as no colour picked.
        color?: string | null;
        daemonUrl: string | null;
        lastSeenAt: Date | null;
        setupCodeClaimedAt: Date | null;
        setupReport: unknown;
        bootReport: unknown;
        announceRefusal: unknown;
        removedAt: Date | null;
        removedBy: string | null;
        // Absent from a caller that selected columns without it; reads as unknown.
        daemonVersion?: string | null;
        // Absent likewise; reads as no report.
        hostReport?: Prisma.JsonValue;
        // Absent likewise; reads as no keeper ever asking.
        sleepCheckedAt?: Date | null;
        // Absent likewise; reads as one copy announcing.
        seenInstances?: Prisma.JsonValue;
        duplicateSince?: Date | null;
        // Absent likewise; reads as no active copy known.
        activeHost?: Prisma.JsonValue;
        // Absent likewise; reads as pinned to no identity.
        listedKey?: string | null;
        // Absent likewise; reads as having no domain of its own.
        ownDomain?: ShownDomain | null;
        // Absent likewise; reads as personal.
        org?: { id: string; name: string } | null;
        // Absent likewise; read as no second computer named and nothing said of it.
        secondHost?: Prisma.JsonValue;
        takeOverAskedAt?: Date | null;
        takenOver?: Prisma.JsonValue;
        silences?: { since: Date; toldAt: Date | null; tellId: string | null; words: Prisma.JsonValue }[];
        // Hosted machine relation; optional so a caller that skipped the include reads as not-hosted, never crashes.
        hosted?: { region: string; warm: boolean; previousImage?: string | null; appName?: string; machineId?: string } | null;
        token: string;
    },
    tier: MemberTier,
    context: OrpcContext,
) => {
    const zone = intenticZoneOf(context);
    const providedAddress = sandbox.daemonUrl !== null && zone !== undefined && new URL(sandbox.daemonUrl).hostname.endsWith(`.${zone}`);
    const hosted = sandbox.hosted ?? null;
    const ownDomain = shownDomain(sandbox.ownDomain, Date.now());
    const reports = hosted === null ? hostReportsOf(sandbox.hostReport) : [];
    const hostReports = tier === `owner` ? reports : [];
    return {
        id: sandbox.id,
        name: sandbox.name,
        ...(sandbox.org == null ? {} : { org: { id: sandbox.org.id, name: sandbox.org.name } }),
        image: sandbox.image,
        color: sandbox.color ?? null,
        daemonUrl: sandbox.daemonUrl,
        lastSeenAt: isoOrNull(sandbox.lastSeenAt),
        setupCodeClaimedAt: isoOrNull(sandbox.setupCodeClaimedAt),
        // Each report is validated whole on write, so the row holds it as the contract states it.
        setupReport: sandbox.setupReport as SetupReport | null,
        bootReport: sandbox.bootReport as BootReport | null,
        announceRefusal: sandbox.announceRefusal as AnnounceRefusal | null,
        // The removal's own word, and the only thing that lets the browser say "gone" instead of waiting forever.
        removedAt: isoOrNull(sandbox.removedAt),
        removedBy: sandbox.removedBy,
        daemonVersion: sandbox.daemonVersion ?? null,
        hosted: hosted === null ? null : await hostedSummaryOf(context.config, hosted),
        // Every tier's: a member asked to wait for a sleeping sandbox is owed the same answer as its owner.
        sleep:
            hosted === null ? sleepOf({ reports, sleepCheckedAt: sandbox.sleepCheckedAt ?? null, lastSeenAt: sandbox.lastSeenAt }, Date.now()) : null,
        token: connectTokenFor(context.config, sandbox.token, tier),
        hostReport: hostReports[0] ?? null,
        ...(tier === `owner` && hosted === null ? { hostReporters: hostReports } : {}),
        duplicateCopies:
            tier === `owner`
                ? duplicateCopiesOf(sandbox.seenInstances, sandbox.duplicateSince ?? null, new Date(), activeHostOf(sandbox.activeHost ?? null))
                : null,
        tier,
        // Beside `tier` for one release (2026-11-18), for an editor from before the rename.
        role: tier,
        providedAddress,
        // Derived from the loopback zone, never `daemonUrl`: they are two different zones now.
        localHostname: loopbackHostname(context.config, sandbox.token),
        // The edge's own declaration, and only for an address it is in front of; `list` reads it fresh before shaping.
        ...(providedAddress && edgeTransports.held().length > 0 ? { edgeTransports: [...edgeTransports.held()] } : {}),
        identityPinned: isPinned(sandbox.listedKey),
        // Its owner's to know and to press, as the takeover is (second/, silence/).
        ...(tier === `owner` ? { secondHost: secondSummaryOf(sandbox.secondHost, Date.now(), sandbox.takeOverAskedAt), takenOver: takenOverOf(sandbox.takenOver), silence: silenceSummaryOf(sandbox.silences) } : {}),
        ...(ownDomain === undefined ? {} : { ownDomain }),
    };
};
