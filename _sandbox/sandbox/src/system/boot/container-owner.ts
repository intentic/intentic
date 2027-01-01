import { homedir } from "node:os";
import { join } from "node:path";
import { sleep } from "@intentic/base/async";
import { writeFileAtomicSync } from "@intentic/base/fs";
import { z } from "zod";
import { readJsonMarker, readJsonMarkerSync } from "../../store/plain-files/json-marker.js";
import type { Logger } from "pino";
import { type LastingIdentity, lastingIdentity, sameProcess } from "@intentic/base/proc-stat";

// Ensures one daemon per container: converging HOME, sweeping leftover processes, and holding singleton ports all
// assume a single owner. A claim on `roots` (may converge these volumes) is separate from a claim on `container` (may
// own container-wide state); a daemon started from inside an agent session claims neither.

const CLAIM_FILE = ".intentic-daemon.json";

// Marks a daemon started from inside an agent conversation; set on the process env and inherited by children.
export const AGENT_SESSION_ENV = "INTENTIC_AGENT_SESSION";

// The volumes a daemon was given: the workspace it converges and the history holding its journal and marker.
interface DaemonRoots {
    readonly workspaceRoot: string;
    readonly historyRoot: string;
}

interface ContainerClaim extends DaemonRoots, LastingIdentity {}

// What this run may claim; both false is a guest that serves without owning anything here before it.
export interface ContainerRole {
    readonly container: boolean;
    readonly roots: boolean;
}

const claimPath = (home: string): string => join(home, CLAIM_FILE);

const ContainerClaimSchema = z.object({
    pid: z.number(),
    startTimeTicks: z.number(),
    // The claim is in the container's own layer, which a reboot of the machine leaves as it was.
    bootId: z.string().exactOptional(),
    workspaceRoot: z.string(),
    historyRoot: z.string(),
});

// Who holds the container right now. No parseable claim means none exists yet, and a run is free to take the container.
// For the boot, before the daemon serves; a running daemon asks claimHolderNow.
export const claimHolder = (home: string = homedir()): ContainerClaim | undefined => readJsonMarkerSync(claimPath(home), ContainerClaimSchema);

export const claimHolderNow = (home: string = homedir()): Promise<ContainerClaim | undefined> => readJsonMarker(claimPath(home), ContainerClaimSchema);

const sameRoots = (a: DaemonRoots, b: DaemonRoots): boolean => a.workspaceRoot === b.workspaceRoot && a.historyRoot === b.historyRoot;

// Waits briefly for the live holder of these roots to finish exiting, since a restart's predecessor may still be
// shutting down; a holder on other roots returns immediately as a co-tenant.
const liveOwner = async (home: string, roots: DaemonRoots, graceMs: number): Promise<ContainerClaim | undefined> => {
    const deadline = Date.now() + graceMs;
    // allow(product-polling): a predecessor daemon (not our child) exiting has no event in Node (no pidfd); bounded by the grace.
    for (;;) {
        const claim = await claimHolderNow(home);
        if (claim === undefined || !sameProcess(claim)) {
            return undefined;
        }
        if (!sameRoots(claim, roots) || Date.now() >= deadline) {
            return claim;
        }
        await sleep(100);
    }
};

interface ContainerClaimOptions {
    readonly env?: NodeJS.ProcessEnv;
    readonly home?: string;
    readonly graceMs?: number;
}

// Determines whether this process may act as the container's daemon and whether it may converge its roots. Never
// throws: a HOME that cannot hold the claim file cannot be proven ours, so this runs as a guest instead.
export const claimContainer = async (
    roots: DaemonRoots,
    logger: Logger,
    { env = process.env, home = homedir(), graceMs = 3_000 }: ContainerClaimOptions = {},
): Promise<ContainerRole> => {
    const agentSession = env[AGENT_SESSION_ENV];
    const owner = await liveOwner(home, roots, graceMs);
    if (owner !== undefined) {
        logger.warn(
            {
                ownerPid: owner.pid,
                ownerWorkspaceRoot: owner.workspaceRoot,
                ownerHistoryRoot: owner.historyRoot,
                ...(agentSession === undefined ? {} : { agentSession }),
            },
            "another live daemon owns this container, running as a guest: claiming nothing, sweeping nothing, and leaving its processes, HOME and singletons alone",
        );
        return { container: false, roots: !sameRoots(owner, roots) };
    }
    if (agentSession !== undefined) {
        logger.warn(
            { agentSession, ...roots },
            "started from inside an agent session, running as a guest: this is a run of the code, not this sandbox's daemon, so it announces nothing and claims no container-wide singleton",
        );
        return { container: false, roots: true };
    }
    const identity = lastingIdentity();
    if (identity === undefined) {
        logger.warn("could not identify this process from procfs, not claiming container-wide state");
        return { container: false, roots: true };
    }
    try {
        // Whole or not at all: a daemon starting beside this one must never read a torn claim as no claim and take the
        // container too. The mode is set on every write, so a claim file left wider by an older build is closed again.
        // allow(daemon-sync-io): boot-only, before the daemon serves anything
        writeFileAtomicSync(claimPath(home), JSON.stringify({ ...identity, ...roots }), 0o600);
    } catch (error) {
        logger.warn({ err: error }, "could not claim this container, not converging session state or ssh hosts onto it");
        return { container: false, roots: true };
    }
    return { container: true, roots: true };
};
