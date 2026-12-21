import { type AnnounceRefusal, apiContract, type BootReport, HostedStatusSchema, type SetupReport } from "@intentic/api-contract";
import { hostedOfferFor } from "./hosted-offer.js";
import type { Prisma } from "@intentic/prisma";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import { GrantedTierSchema } from "@intentic/sandbox-contract/schemas/shared";
import { localHostname } from "@intentic/sandbox-contract/ids/hostnames";
import { implement, ORPCError } from "@orpc/server";
import type { Config } from "../config.js";
import type { OrpcContext } from "../context.js";
import { sandboxIdFromToken } from "@intentic/sandbox-contract/tunnel-ids";
import { clientIp } from "../client-ip.js";
import { decryptSecret } from "../crypto.js";
import { requireFullAccess, requireOwnedSandbox, requireUser } from "../guards.js";
import { CloudflareTokenError, listZoneNames } from "./cloudflare.js";
import { edgeTransports } from "./edge-transports.js";
import { getMachine, isFlyGone } from "./hosted/fly/fly.js";
import { HostedAppNotOurs, HostedNothingKept, hostedEnabled, HostedSlotsExhausted, provisionHosted, rollbackHosted } from "./hosted/hosted.js";
import { rebuildOnMovedBase } from "./hosted/build/base-rebuild.js";
import { HostedBuildRefused, hostedBuildStatus, requestHostedBuild } from "./hosted/build/hosted-build.js";
import { HostedAtCapacity } from "./hosted/hosted-capacity.js";
import { HostedImageKept } from "./hosted/gate/state-gate.js";
import { kickHostedPool } from "./hosted/hosted-pool.js";
import {
    assertHostedIdentity,
    HostedAlreadyProvisioned,
    HostedProvisionCancelled,
    kickHostedCleanup,
    releaseHosted,
} from "./hosted/hosted-cleanup.js";
import { recordHostedProvision } from "./hosted/abuse/hosted-source.js";
import { hostedRegionFor } from "./hosted/region.js";
import { hostReportsOf, mintFixCode, sleepOf } from "./host-report.js";
import { duplicateCopiesOf } from "./announce/announce-copies.js";
import { activeHostOf } from "./active/active-host.js";
import { mintSandbox } from "./mint-sandbox.js";
import { listTrash, restoreSandbox, SandboxHeldByOrganisation, trashSandbox, TrashedSandboxGone } from "./sandbox-trash.js";
import { arrivalMode, definitionSeedFor } from "./profiles/profiles.js";
import { mintSetupCodeFor, ReachabilityUnavailable } from "./setup-code.js";
import { sendSetupLinkEmail } from "./setup-email.js";
import { OWNER_TICKET_TTL_MS } from "@intentic/sandbox-contract/owner-ticket";
import { arrivalTier, hostedArrivalFor } from "./hosted/abuse/free-lane.js";
import { mintIdentityAssertionFor } from "./identity-assertion.js";
import { mintTicketFor } from "../token-signing/platform-tokens.js";
import { wakeHostedSandbox } from "./hosted/wake/hosted-wake.js";
import { ingressEnabled } from "./reachability.js";
import { ADOPTION_TICKET_TTL_MS, mintAdoptionTicketFor, standingsOf } from "./recovery.js";
import { hostedSummaryOf } from "./hosted/fly/hosted-state.js";
import { buildRefusal } from "./hosted-refusals.js";
import { pinListedIdentity } from "../directory/listed-identity.js";
import {
    assertHostedAllowance,
    keptVersion,
    openStretchOrStop,
    ownedHostedMachine,
    requireHostedStanding,
    restartOrRebuild,
    stopForChange,
} from "./hosted-changes.js";

const os = implement(apiContract).$context<OrpcContext>();

// States the browser narrates, taken from the contract so the two can't drift; anything else is `unknown`.
const MACHINE_STATES = HostedStatusSchema.shape.machine.options;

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
const toSummary = async (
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
    const reports = hosted === null ? hostReportsOf(sandbox.hostReport) : [];
    const hostReports = tier === `owner` ? reports : [];
    return {
        id: sandbox.id,
        name: sandbox.name,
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
        sleep: hosted === null ? sleepOf({ reports, sleepCheckedAt: sandbox.sleepCheckedAt ?? null, lastSeenAt: sandbox.lastSeenAt }, Date.now()) : null,
        token: connectTokenFor(context.config, sandbox.token, tier),
        hostReport: hostReports[0] ?? null,
        ...(tier === `owner` && hosted === null ? { hostReporters: hostReports } : {}),
        duplicateCopies: tier === `owner` ? duplicateCopiesOf(sandbox.seenInstances, sandbox.duplicateSince ?? null, new Date(), activeHostOf(sandbox.activeHost ?? null)) : null,
        tier,
        // Beside `tier` for one release (2026-11-18), for an editor from before the rename.
        role: tier,
        providedAddress,
        // Derived from the loopback zone, never `daemonUrl`: they are two different zones now.
        localHostname: loopbackHostname(context.config, sandbox.token),
        // The edge's own declaration, and only for an address it is in front of; `list` reads it fresh before shaping.
        ...(providedAddress && edgeTransports.held().length > 0 ? { edgeTransports: [...edgeTransports.held()] } : {}),
        identityPinned: isPinned(sandbox.listedKey),
    };
};

export const sandboxRoutes = {
    // Every sandbox the caller owns or was granted access to, owned first; includes token + daemonUrl so the browser
    // can reach each daemon directly.
    list: os.sandbox.list.handler(async ({ context }) => {
        const user = requireUser(context);
        const [owned, memberships] = await Promise.all([
            context.prisma.sandbox.findMany({ where: { ownerId: user.id }, include: { hosted: true }, orderBy: { createdAt: `asc` } }),
            // Only accepted memberships surface a shared sandbox; queried through the membership row (not `some`)
            // because it carries the caller's tier.
            context.prisma.sandboxMember.findMany({
                where: { email: user.email.toLowerCase(), acceptedAt: { not: null } },
                include: { sandbox: { include: { hosted: true } } },
                orderBy: { sandbox: { createdAt: `asc` } },
            }),
            // Beside the rows, never after them: what the edge declares, which each row the edge fronts carries.
            ingressEnabled(context.config) ? edgeTransports.read(context.config) : undefined,
        ]);
        return {
            sandboxes: await Promise.all([
                ...owned.map((sandbox) => toSummary(sandbox, `owner`, context)),
                // Same fallback as toInviteRecord: an unrecognized stored tier degrades to the safest one.
                ...memberships.map((membership) => toSummary(membership.sandbox, GrantedTierSchema.catch(`viewer`).parse(membership.tier), context)),
            ]),
        };
    }),
    // Mints a new sandbox; unlimited per owner. Nothing is provisioned yet — reachability is a signature the first
    // setup mint or hosted provision computes in-process.
    create: os.sandbox.create.handler(async ({ context, input }) => {
        const user = requireUser(context);
        const { sandbox } = await mintSandbox(context.prisma, context.config, { name: input.name, ownerId: user.id }, input.requestId);
        return toSummary(sandbox, `owner`, context);
    }),
    // Renames and/or sets the switcher logo and the colour (`null` clears either); the `!== undefined` guards keep the
    // three fields independent. The owner or Full access, and the summary carries the caller's own tier, since the editor files it
    // over the caller's row.
    update: os.sandbox.update.handler(async ({ context, input }) => {
        const tier = await requireFullAccess(context, input.sandboxId);
        const sandbox = await context.prisma.sandbox.update({
            where: { id: input.sandboxId },
            data: {
                ...(input.name !== undefined && { name: input.name }),
                ...(input.image !== undefined && { image: input.image }),
                // Stored lower-case, so two editors comparing it agree on one spelling.
                ...(input.color !== undefined && { color: input.color === null ? null : input.color.toLowerCase() }),
            },
            include: { hosted: true },
        });
        return toSummary(sandbox, tier, context);
    }),
    // The identity goes now; the disk under it is held for the recovery window (sandbox-trash.ts), which is also
    // why no cleanup is kicked here — there is nothing yet to tear down.
    // A sandbox an organisation holds is not its owner's to delete (sandbox-trash.ts `SandboxHeldByOrganisation`, checked
    // under the row lock a bind takes): an admin of the organisation releases it first (org.unbindSandbox).
    delete: os.sandbox.delete.handler(async ({ context, input }) => {
        await requireOwnedSandbox(context, input.sandboxId);
        try {
            await trashSandbox(context.prisma, context.config, context.logger, input.sandboxId);
        } catch (error) {
            if (error instanceof SandboxHeldByOrganisation) {
                throw new ORPCError(`CONFLICT`, { message: error.message });
            }
            throw error;
        }
        return { ok: true };
    }),
    trash: os.sandbox.trash.handler(async ({ context }) => {
        const user = requireUser(context);
        const sandboxes = await listTrash(context.prisma, user.id);
        return {
            sandboxes: sandboxes.map((row) => ({
                ...row,
                deletedAt: row.deletedAt.toISOString(),
                purgeAfter: row.purgeAfter.toISOString(),
            })),
        };
    }),
    restore: os.sandbox.restore.handler(async ({ context, input }) => {
        const user = requireUser(context);
        try {
            const { sandbox } = await restoreSandbox(context.prisma, context.config, user.id, input.trashId);
            return toSummary(sandbox, `owner`, context);
        } catch (error) {
            if (error instanceof TrashedSandboxGone) {
                throw new ORPCError(`NOT_FOUND`, { message: error.message });
            }
            if (error instanceof HostedSlotsExhausted) {
                throw new ORPCError(`CONFLICT`, { message: error.message });
            }
            throw error;
        }
    }),
    // Drops the caller's own membership; sandbox, owner and daemon are untouched, idempotent.
    leave: os.sandbox.leave.handler(async ({ context, input }) => {
        const user = requireUser(context);
        await context.prisma.sandboxMember.deleteMany({ where: { sandboxId: input.sandboxId, email: user.email.toLowerCase() } });
        return { ok: true };
    }),
    // Zones a pasted Cloudflare token can see, for the setup screen's own-zone option.
    // Token used once here, never persisted or logged.
    zones: os.sandbox.zones.handler(async ({ context, input }) => {
        requireUser(context);
        try {
            return { zones: await listZoneNames(input.token) };
        } catch (error) {
            if (error instanceof CloudflareTokenError) {
                throw new ORPCError(`BAD_REQUEST`, { message: error.message });
            }
            throw error;
        }
    }),
    // Whether this platform hosts sandboxes at all, and how many more the caller may create; read before the editor or
    // wizard offers anything. `projects` says a provision here reads `project` (hosted.ts): a fact about this code, so it
    // is said whatever else the offer says.
    hostedOffer: os.sandbox.hostedOffer.handler(({ context, input }) => hostedOfferFor(context, input?.tier)),
    // Gives an existing sandbox a machine; idempotent (an existing machine is returned, never duplicated). A warm claim
    // changes the row's token, digest and id, so the summary is re-read after provisioning rather than reused.
    hostedProvision: os.sandbox.hostedProvision.handler(async ({ context, input }) => {
        const user = requireUser(context);
        if (!hostedEnabled(context.config)) {
            throw new ORPCError(`NOT_FOUND`, { message: `hosted sandboxes are not enabled on this platform` });
        }
        const sandbox = await requireOwnedSandbox(context, input.sandboxId);
        try {
            await assertHostedIdentity(context.prisma, sandbox.id, input.token);
        } catch (error) {
            if (error instanceof HostedProvisionCancelled) {
                throw new ORPCError(`CONFLICT`, { message: error.message });
            }
            throw error;
        }
        const existing = await context.prisma.hostedMachine.findUnique({ where: { sandboxId: sandbox.id } });
        if (existing !== null) {
            const already = await context.prisma.sandbox.findUniqueOrThrow({ where: { id: sandbox.id }, include: { hosted: true } });
            return toSummary(already, `owner`, context);
        }
        const source = { userId: user.id, email: user.email, ip: clientIp(context.headers, context.config) };
        const arrival = await hostedArrivalFor(context.prisma, context.config, user.id, input.tier);
        const admitted = await assertHostedAllowance(context, source, arrival);
        if (!ingressEnabled(context.config)) {
            throw new ORPCError(`NOT_FOUND`, { message: `this platform has no reachability fabric configured` });
        }
        try {
            const provisioned = await provisionHosted(context.prisma, context.config, context.logger, {
                sandboxId: sandbox.id,
                connectToken: input.token,
                ownerEmail: user.email.toLowerCase(),
                region: hostedRegionFor(context.config.hosted, context.headers),
                tier: arrivalTier(admitted),
                mode: arrivalMode(input),
                project: input.project,
            });
            // Written once the machine exists, so a refused build leaves no count behind; a lost write costs the
            // caps one row, never the owner a machine.
            await recordHostedProvision(context.prisma, { ...source, appName: provisioned.appName }).catch((error: unknown) =>
                context.logger.error({ err: error, sandboxId: sandbox.id }, `hosted provision: recording the source failed`),
            );
        } catch (error) {
            // The sandbox's own app holds a machine this platform did not make (hosted.ts heldAppOf): nobody's fault here,
            // and nothing a retry changes until an operator says whose it is.
            if (error instanceof HostedProvisionCancelled || error instanceof HostedAppNotOurs) {
                throw new ORPCError(`CONFLICT`, { message: error.message });
            }
            // The `existing` check above has no lock, so a concurrent provision can slip past it; answered with the
            // machine that now exists rather than a gateway error.
            // No machine to give (hosted-capacity.ts), never this caller's fault: SERVICE_UNAVAILABLE, not BAD_GATEWAY,
            // since only the first means come back or use another rung.
            if (error instanceof HostedAtCapacity) {
                throw new ORPCError(`SERVICE_UNAVAILABLE`, { message: error.message });
            }
            /* A concurrent allocation can fail at the locked row write after the early check passes. */
            if (error instanceof HostedSlotsExhausted) {
                throw new ORPCError(`BAD_REQUEST`, { message: error.message });
            }
            if (!(error instanceof HostedAlreadyProvisioned)) {
                throw new ORPCError(`BAD_GATEWAY`, { message: error instanceof Error ? error.message : `creating the hosted machine failed` });
            }
            context.logger.info({ sandboxId: sandbox.id }, `hosted provision: a concurrent provision won; answering with its machine`);
        }
        // Restocks the pool now rather than waiting for the next tick; fire-and-forget, never this caller's wait.
        kickHostedPool(context.prisma, context.config, context.logger);
        const fresh = await context.prisma.sandbox.findUniqueOrThrow({ where: { id: sandbox.id }, include: { hosted: true } });
        return toSummary(fresh, `owner`, context);
    }),
    // Platform vouches for the owner (owner-ticket.ts); hosted-only, since only there does it already control the
    // machine and its env. Owner-only, short-lived, spent once on the daemon's session exchange.
    ownerTicket: os.sandbox.ownerTicket.handler(async ({ context, input }) => {
        const user = requireUser(context);
        if (!hostedEnabled(context.config)) {
            throw new ORPCError(`NOT_FOUND`, { message: `hosted sandboxes are not enabled on this platform` });
        }
        const sandbox = await requireOwnedSandbox(context, input.sandboxId);
        const hosted = await context.prisma.hostedMachine.findUnique({ where: { sandboxId: sandbox.id }, select: { id: true } });
        if (hosted === null) {
            throw new ORPCError(`NOT_FOUND`, { message: `this sandbox does not run on a machine the platform hosts` });
        }
        const sandboxId = sandboxIdFromToken(decryptSecret(context.config, sandbox.token)) ?? ``;
        const issuedAtMs = Date.now();
        return {
            // `ot2` for a daemon that said it verifies one, `ot1` otherwise (platform-tokens.ts).
            ticket: mintTicketFor(context.config, sandbox.daemonTokens, { sandboxId, email: user.email.toLowerCase(), issuedAtMs }),
            expiresAt: new Date(issuedAtMs + OWNER_TICKET_TTL_MS).toISOString(),
        };
    }),
    // The platform's word that the caller controls their address, for a sandbox they own or joined (identity-assertion.ts).
    identityAssertion: os.sandbox.identityAssertion.handler(({ context, input }) => mintIdentityAssertionFor(context, input.sandboxId)),
    // The recovery screen's question about sandboxes the editor remembers and the list lacks (recovery.ts).
    lookup: os.sandbox.lookup.handler(async ({ context, input }) => {
        const user = requireUser(context);
        return { sandboxes: await standingsOf(context.prisma, user.id, input.sandboxIds) };
    }),
    // Only for a sandbox the registry has no record of: one it holds is listed already or someone else's, and one it
    // deleted stays deleted. The ticket is spent by the daemon at POST /sandbox/adopt, never by this browser.
    adoptionTicket: os.sandbox.adoptionTicket.handler(async ({ context, input }) => {
        const user = requireUser(context);
        if (!ingressEnabled(context.config)) {
            throw new ORPCError(`PRECONDITION_FAILED`, {
                message: `this platform hands out no addresses, so it cannot vouch for a sandbox: connect it by its address instead`,
            });
        }
        const [held] = await standingsOf(context.prisma, user.id, [input.sandboxId]);
        if (held?.standing === `yours` || held?.standing === `other`) {
            throw new ORPCError(`CONFLICT`, {
                message: held.standing === `yours` ? `this sandbox is already in your list` : `this sandbox is registered to another account`,
            });
        }
        if (held?.standing === `deleted`) {
            throw new ORPCError(`NOT_FOUND`, { message: `this sandbox was deleted from intentic: restore it from the trash, or set up a new one` });
        }
        const issuedAtMs = Date.now();
        return {
            ticket: mintAdoptionTicketFor(context.config, { sandboxId: input.sandboxId, userId: user.id, issuedAtMs }),
            expiresAt: new Date(issuedAtMs + ADOPTION_TICKET_TTL_MS).toISOString(),
        };
    }),
    // A boot announcement cannot make setup uncancellable.
    hostedRelease: os.sandbox.hostedRelease.handler(async ({ context, input }) => {
        const sandbox = await requireOwnedSandbox(context, input.sandboxId);
        await releaseHosted(context.prisma, context.config, sandbox.id);
        kickHostedCleanup(context.prisma, context.config, context.logger);
        const fresh = await context.prisma.sandbox.findUniqueOrThrow({ where: { id: sandbox.id }, include: { hosted: true } });
        return toSummary(fresh, `owner`, context);
    }),
    // What the machine itself is doing, the only signal that exists before the daemon does. The setup wait polls this
    // for Fly's own states and `gone` (keep waiting versus stop); a summary carries only the coarse hint of
    // hosted-state.ts. Every failure degrades to `unknown` rather than throwing.
    hostedStatus: os.sandbox.hostedStatus.handler(async ({ context, input }) => {
        const sandbox = await requireOwnedSandbox(context, input.sandboxId);
        const hosted = await context.prisma.hostedMachine.findUnique({ where: { sandboxId: sandbox.id } });
        if (hosted === null || !hostedEnabled(context.config)) {
            return { machine: `unknown` as const };
        }
        const state = await getMachine(context.config.hosted.flyApiToken, hosted.appName, hosted.machineId).catch((error: unknown) => {
            // Reported as `gone`, not `unknown`: the wait's two readings are opposites — keep waiting versus stop.
            if (isFlyGone(error)) {
                return `gone` as const;
            }
            context.logger.warn({ err: error, app: hosted.appName }, `hosted status: reading the machine failed`);
            return undefined;
        });
        if (state === `gone`) {
            return { machine: `gone` as const };
        }
        const known = MACHINE_STATES.find((candidate) => candidate === state?.state);
        return { machine: known ?? (`unknown` as const) };
    }),
    // Reboots via stop, refresh, start; nothing destroyed (volume, files, address survive). When the provider has lost
    // the machine entirely, builds a replacement with the same identity instead of 404ing forever.
    hostedRestart: os.sandbox.hostedRestart.handler(async ({ context, input }) => {
        const { sandbox, hosted, user } = await ownedHostedMachine(context, input.sandboxId);
        const args = await stopForChange(context, { sandbox, hosted, user }, `restart`);
        try {
            const rebuilt = await restartOrRebuild(context, args, hosted, sandbox.ownerId);
            // A rebuild stamps `wokeAt` at creation; opening a stretch here too would meter one boot twice.
            if (!rebuilt) {
                await openStretchOrStop(context, hosted, sandbox.ownerId);
                // Restart keeps the existing overlay; a moved base image triggers a background rebuild under the
                // owner's limits.
                await rebuildOnMovedBase(context.prisma, context.config, context.logger, hosted, { id: user.id, email: user.email.toLowerCase() });
            }
        } catch (error) {
            if (error instanceof ORPCError) {
                throw error;
            }
            if (error instanceof HostedImageKept) {
                throw await keptVersion(context, hosted, sandbox.ownerId, error);
            }
            // The rebuild half provisions too, so it can meet a full fleet like any other provision; the sandbox and
            // its address survive regardless.
            if (error instanceof HostedAtCapacity) {
                throw new ORPCError(`SERVICE_UNAVAILABLE`, { message: error.message });
            }
            // The rebuild dropped this sandbox's row and found the owner's slots taken by then (a plan with fewer
            // slots than machines): the owner's own words, not a gateway's.
            if (error instanceof HostedSlotsExhausted) {
                throw new ORPCError(`BAD_REQUEST`, { message: error.message });
            }
            if (error instanceof HostedAppNotOurs) {
                throw new ORPCError(`CONFLICT`, { message: error.message });
            }
            throw new ORPCError(`BAD_GATEWAY`, { message: error instanceof Error ? error.message : `restarting the machine failed` });
        }
        return { ok: true };
    }),
    // Back onto the image the machine ran before its last image change, through the same state gate as any change
    // (hosted.ts rollbackHosted); pressed again, it goes forward. Owner-only like a restart, and the platform's own act,
    // so it works while the daemon is down. CONFLICT, before anything is stopped, when no earlier image is kept.
    hostedRollback: os.sandbox.hostedRollback.handler(async ({ context, input }) => {
        const { sandbox, hosted, user } = await ownedHostedMachine(context, input.sandboxId);
        if ((hosted.previousImage ?? null) === null) {
            throw new ORPCError(`CONFLICT`, { message: `this sandbox has no earlier version kept to go back to` });
        }
        const args = await stopForChange(context, { sandbox, hosted, user }, `rollback`);
        try {
            await rollbackHosted(context.config, args, hosted, context.logger, {
                prisma: context.prisma,
                hostedMachineId: hosted.id,
                sandboxId: sandbox.id,
            });
            await openStretchOrStop(context, hosted, sandbox.ownerId);
        } catch (error) {
            if (error instanceof ORPCError) {
                throw error;
            }
            if (error instanceof HostedImageKept) {
                throw await keptVersion(context, hosted, sandbox.ownerId, error);
            }
            if (error instanceof HostedNothingKept) {
                throw new ORPCError(`CONFLICT`, { message: error.message });
            }
            if (isFlyGone(error)) {
                throw new ORPCError(`NOT_FOUND`, { message: `the machine this sandbox ran on no longer exists; restart it to give it a new one` });
            }
            throw new ORPCError(`BAD_GATEWAY`, { message: error instanceof Error ? error.message : `going back to the earlier version failed` });
        }
        return { ok: true };
    }),
    // Builds the approved overlay into this sandbox's image (hosted-build.ts); owner-only from a session, never the
    // connect token. Content is re-hashed against the approved hash; every refusal is answered before anything is
    // spent.
    hostedRebuild: os.sandbox.hostedRebuild.handler(async ({ context, input }) => {
        const user = requireUser(context);
        if (!hostedEnabled(context.config)) {
            throw new ORPCError(`NOT_FOUND`, { message: `hosted sandboxes are not enabled on this platform` });
        }
        const sandbox = await requireOwnedSandbox(context, input.sandboxId);
        await requireHostedStanding(context, user.id);
        try {
            return await requestHostedBuild(context.prisma, context.config, context.logger, {
                sandboxId: sandbox.id,
                ownerId: user.id,
                ownerEmail: user.email.toLowerCase(),
                hash: input.hash,
                content: input.content,
                requestedBy: user.email.toLowerCase(),
            });
        } catch (error) {
            if (error instanceof HostedBuildRefused) {
                if (error.code === `ceiling`) {
                    // Platform-wide brake, at error level: a spent daily ceiling means a busy day, or somebody farming
                    // builds.
                    context.logger.error({ sandboxId: sandbox.id, ownerId: user.id }, `hosted build: the platform's daily build ceiling was reached`);
                }
                throw buildRefusal(error.code, error.message);
            }
            context.logger.error({ err: error, sandboxId: sandbox.id, ownerId: user.id }, `hosted build: starting the build failed`);
            throw new ORPCError(`BAD_GATEWAY`, { message: error instanceof Error ? error.message : `starting the build failed` });
        }
    }),
    // Build the Environment card is watching, and what this machine last booted with.
    hostedBuildStatus: os.sandbox.hostedBuildStatus.handler(async ({ context, input }) => {
        const sandbox = await requireOwnedSandbox(context, input.sandboxId);
        const hosted = await context.prisma.hostedMachine.findUnique({ where: { sandboxId: sandbox.id }, select: { id: true } });
        if (hosted === null) {
            return { build: null, applied: null };
        }
        return hostedBuildStatus(context.prisma, hosted.id);
    }),
    // Wakes a hosted machine for any authorized browser that finds the daemon unreachable; idempotent. Also the free
    // lane's only gate: hours bill to the owner, never the caller, on a shared sandbox too.
    wake: os.sandbox.wake.handler(async ({ context, input }) => {
        const user = requireUser(context);
        const sandbox = await context.prisma.sandbox.findFirst({
            where: {
                id: input.sandboxId,
                OR: [{ ownerId: user.id }, { members: { some: { email: user.email.toLowerCase(), acceptedAt: { not: null } } } }],
            },
            include: { hosted: true, owner: { select: { email: true } } },
        });
        if (!sandbox || sandbox.removedAt !== null) {
            throw new ORPCError(`NOT_FOUND`, { message: `sandbox not found` });
        }
        // On somebody's own machine the platform cannot start anything: the request waits here for that machine's keeper,
        // which asks while a sandbox of its sleeps (host-report.ts, POST /host-report/wakes). Restamped on every ask, so the
        // newest browser's request is the one that lives. (2026-10-19) Then said to whichever replica holds the keeper's
        // ask, which answers it at once; saying it never fails the wake, since the stamp is what that ask reads, and it
        // reads it again on its own.
        if (sandbox.hosted === null) {
            await context.prisma.sandbox.update({ where: { id: sandbox.id }, data: { wakeRequestedAt: new Date() } });
            await context.wakeSignals.notify(sandbox.tunnelId);
            return { ok: true };
        }
        const { hosted } = sandbox;
        await wakeHostedSandbox(context, { ...sandbox, hosted }, "person");
        return { ok: true };
    }),
    // Whether this platform mints addresses, the same switch setupCode enforces; asked here so the wizard never draws a
    // lane it has to take back down.
    addressOffer: os.sandbox.addressOffer.handler(({ context }) => {
        requireUser(context);
        return { enabled: ingressEnabled(context.config) };
    }),
    // Mints the short-lived code the install command carries instead of raw tokens, with the reachability grant signed
    // and stashed in its payload. Re-claimable until expiry; re-minting is safe since the grant is the same claim
    // either way.
    setupCode: os.sandbox.setupCode.handler(async ({ context, input }) => {
        const user = requireUser(context);
        const sandbox = await requireOwnedSandbox(context, input.sandboxId);
        try {
            // The mode's own sandbox, for the lane where the machine is the owner's: the connect script exports the minted
            // map, and the daemon applies the definition once, on a workspace that arrived empty.
            return await mintSetupCodeFor(context.prisma, context.config, sandbox, {
                ownerEmail: user.email,
                definitionSeed: definitionSeedFor(arrivalMode(input)),
            });
        } catch (error) {
            if (error instanceof ReachabilityUnavailable) {
                throw new ORPCError(`NOT_FOUND`, { message: error.message });
            }
            throw error;
        }
    }),
    // The code the recovery panel's command carries so its run can report back (host-report.ts); a fresh one on every
    // call, replacing the last. Owner-only, and only for a sandbox on a machine of the owner's own that is still there.
    fixCode: os.sandbox.fixCode.handler(async ({ context, input }) => {
        const sandbox = await requireOwnedSandbox(context, input.sandboxId);
        const hosted = await context.prisma.hostedMachine.findUnique({ where: { sandboxId: sandbox.id }, select: { id: true } });
        if (hosted !== null) {
            throw new ORPCError(`NOT_FOUND`, { message: `this sandbox runs on a machine the platform hosts, which reports its own state` });
        }
        if (sandbox.removedAt !== null) {
            throw new ORPCError(`NOT_FOUND`, { message: `this sandbox's container was removed from its machine` });
        }
        return mintFixCode(context.prisma, sandbox.id);
    }),
    // Mails a setup link to the session's own email, never an input — never usable to mail anyone else. Not plan-gated
    // or specially rate-limited: it's an escape hatch that costs nothing to ignore.
    emailSetupLink: os.sandbox.emailSetupLink.handler(async ({ context, input }) => {
        const user = requireUser(context);
        const sandbox = await requireOwnedSandbox(context, input.sandboxId);
        await sendSetupLinkEmail(context.config, context.logger, { to: user.email, sandboxName: sandbox.name, sandboxId: sandbox.id });
        return { ok: true };
    }),
    // Owner-asserted counterpart to the daemon's announce, for a daemon that can't phone home. The browser already
    // probed and was authorized by the daemon first; the platform never dials into a sandbox, so that's the only
    // verification there is.
    attach: os.sandbox.attach.handler(async ({ context, input }) => {
        await requireOwnedSandbox(context, input.sandboxId);
        const sandbox = await context.prisma.sandbox.update({
            where: { id: input.sandboxId },
            // Clears the removal tombstone for the same reason an announce does: the browser has just reached a daemon
            // at this address, which is a live contradiction of "its container was deleted".
            data: { daemonUrl: input.daemonUrl, lastSeenAt: new Date(), removedAt: null, removedBy: null },
            include: { hosted: true },
        });
        return toSummary(sandbox, `owner`, context);
    }),
    // (2026-12-14) Pins an attached row to the s2s identity of a sandbox whose home is another platform, on its signed
    // consent for this platform and the session's email (listed-identity.ts), so the directory takes its card tokenless.
    pinIdentity: os.sandbox.pinIdentity.handler(async ({ context, input }) => {
        const row = await requireOwnedSandbox(context, input.sandboxId);
        return toSummary(await pinListedIdentity(context, row, input), `owner`, context);
    }),
};
