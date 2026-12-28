import type { Logger } from "pino";
import type { Config } from "../env.config.js";
import { AGENT_SESSION_ENV, type ContainerRole } from "../system/boot/container-owner.js";
import type { BootFault } from "../system/boot/fault.js";
import type { ProfileTraits } from "../system/boot/profile.js";
import { authRootOf } from "../state-paths.js";
import type { DocumentSpec } from "../store/evolution/documents.js";
import { commitState, convergeState, type StateRoots } from "../store/evolution/state-convergence.js";
import type { StructuralStep } from "../store/evolution/state-steps.js";
import { version } from "../version.js";
import type { BootPhase } from "./boot-phase.js";
import { atRestActive, migrateAtRestStores } from "../store/encryption/at-rest.js";
import { resealLargeFiles } from "../s2s/messages/large-files.js";
import { resealS2sDbAt } from "../s2s/store/s2s-db.js";

// The two moments of boot the state engine owns (store/evolution/state-convergence.ts): converging stored files to this build's
// shapes before any store opens, and committing that episode once the boot chain has converged, the point past which
// nothing it converted needs undoing.

const stateRootsOf = (config: Config): StateRoots => ({ workspace: config.workspaceRoot, history: config.historyRoot, auth: authRootOf(config) });

// Only the daemon that owns these volumes converts them: the container's claim holder, or a local daemon that is not
// a run of the code from inside an agent session. Everyone else learns the stamp and converts on read.
const mayConverge = (traits: ProfileTraits, role: ContainerRole, env: NodeJS.ProcessEnv = process.env): boolean =>
    role.container || (!traits.convergeHome && role.roots && env[AGENT_SESSION_ENV] === undefined);

interface StateBoot {
    readonly config: Config;
    readonly logger: Logger;
    readonly traits: ProfileTraits;
    readonly role: ContainerRole;
    // Every document and step this build knows: main.ts hands in state-registry.ts, generated beside this module.
    readonly documents: readonly DocumentSpec[];
    readonly steps: readonly StructuralStep[];
    // The update drill's fault, when this boot was asked to fail its conversion (system/boot/fault.ts).
    readonly fault?: BootFault | undefined;
}

// Never fatal: a conversion that fails partway is put back before this returns, /health reports the journal failed for
// the rest of the boot (which a host takes as the update not having taken), and the stores convert on read, which is
// strictly better than a daemon that cannot start. A host watching an update (ic's probation, the hosted image gate)
// puts the previous version back on the failed journal alone, so a failed boot would tell it nothing more; and where
// nothing is watching, or no earlier image is kept to go back to, a daemon that cannot start leaves the owner nothing.
export const convergeStateAtBoot = async ({ config, logger, traits, role, documents, steps, fault }: StateBoot): Promise<void> => {
    // Credential stores must be authenticated before a daemon can issue a token or write over one.
    if (atRestActive() && mayConverge(traits, role)) {
        await migrateAtRestStores(authRootOf(config));
        // The message store's values, under the key now configured (s2s/store/s2s-db.ts). Never fatal: what it could not
        // seal again stays readable under the key it is sealed with, and the next boot tries again.
        await resealS2sDbAt(config.historyRoot).catch((error: Error) => logger.error({ err: error }, "state: the message store could not be sealed again under the current at-rest key"));
        // Never waited for: they are gigabytes, and read under either key meanwhile.
        void resealLargeFiles(config.historyRoot).catch((error: Error) => logger.error({ err: error }, "state: a message's large files could not be sealed again under the current at-rest key"));
    }
    try {
        await convergeState({
            roots: stateRootsOf(config),
            documents,
            steps,
            version,
            logger,
            mayWrite: mayConverge(traits, role),
            failConversion: fault === "fail-conversion",
        });
    } catch (error) {
        logger.error({ err: error }, "state: converging this workspace's stored files failed and what it had changed was put back; the stores convert on read instead");
    }
};

// A committed episode that changed files becomes a checkpoint on the workspace timeline, so the owner can see what the
// update converted and restore the one before it.
export const commitStateAtBoot = async ({ config, logger, services }: BootPhase): Promise<void> => {
    try {
        const episode = await commitState(stateRootsOf(config));
        if (episode !== undefined && episode.entries.length > 0) {
            await services.history.snapshot("user", `intentic ${version} converted ${episode.entries.length} stored files`);
        }
    } catch (error) {
        logger.warn({ err: error }, "state: the conversion journal could not be committed; the next boot finds it open");
    }
};
