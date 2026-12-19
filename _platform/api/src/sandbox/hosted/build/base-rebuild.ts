import type { HostedBuildState } from "@intentic/api-contract";
import type { PrismaClient } from "@intentic/prisma";
import type { Logger } from "pino";
import type { Config } from "../../../config.js";
import { BUILD_STATES, baseMoved, platformDigestOf, requestHostedBuild } from "./hosted-build.js";

// A hosted machine's approved environment rebuilt on the platform's new base image (hosted-build.ts builds it): after
// an owner's restart onto a new release, and when a hosted sandbox updates itself once it is idle (../self-change/).

// The machine a base move is judged for: its overlay, and the base that overlay was built on.
export interface HostedOverlayMachine {
    readonly id: string;
    readonly sandboxId: string;
    readonly image: string | null;
    readonly baseImage: string | null;
    readonly baseDigest?: string | null;
    readonly environmentHash: string | null;
    readonly skippedDigest?: string | null;
}

/* THE SAME APPROVED RECIPE ON THE PLATFORM'S NEW BASE, through the build flow (its swap goes through the state gate)
 * and under the owner's limits, which throw HostedBuildRefused. Undefined when there is nothing to rebuild: no overlay, a
 * base that has not moved (by digest: `:stable` moves under the same string), a base the owner rolled back from while
 * `:stable` still names it, or no finished build of this recipe to take the content from. `requestedBy` is who asked:
 * `platform` after an owner's restart, `sandbox` (2026-12-19) for a hosted sandbox updating itself once it is idle. */
export const rebuildOnNewBase = async (
    prisma: PrismaClient,
    config: Config,
    logger: Logger,
    hosted: HostedOverlayMachine,
    owner: { id: string; email: string },
    requestedBy: string,
): Promise<HostedBuildState | undefined> => {
    // Falsy, not `=== null`: a row missing these columns has no overlay to rebuild either.
    if (!hosted.image || !hosted.environmentHash) {
        return undefined;
    }
    const platformDigest = platformDigestOf(config, logger);
    if (!(await baseMoved(config, hosted, platformDigest))) {
        return undefined;
    }
    const current = await platformDigest();
    if (current !== undefined && current === hosted.skippedDigest) {
        logger.info({ sandboxId: hosted.sandboxId, skipped: current }, `hosted build: the owner went back from this base; not rebuilding on it until :stable moves`);
        return undefined;
    }
    const last = await prisma.hostedBuild.findFirst({
        where: { hostedMachineId: hosted.id, hash: hosted.environmentHash, state: BUILD_STATES.built },
        orderBy: { createdAt: `desc` },
        select: { hash: true, content: true },
    });
    if (last === null) {
        return undefined;
    }
    return requestHostedBuild(prisma, config, logger, {
        sandboxId: hosted.sandboxId,
        ownerId: owner.id,
        ownerEmail: owner.email,
        hash: last.hash,
        content: last.content,
        requestedBy,
    });
};

// After an owner's restart, which keeps the current overlay: the rebuild on a moved base (rebuildOnNewBase), whose
// refusal is logged, not surfaced as a restart failure.
export const rebuildOnMovedBase = async (
    prisma: PrismaClient,
    config: Config,
    logger: Logger,
    hosted: HostedOverlayMachine,
    owner: { id: string; email: string },
): Promise<void> => {
    try {
        await rebuildOnNewBase(prisma, config, logger, hosted, owner, `platform`);
    } catch (error) {
        logger.warn(
            { err: error, sandboxId: hosted.sandboxId },
            `hosted build: rebuilding the overlay on the new base was refused; the owner can ask again`,
        );
    }
};
