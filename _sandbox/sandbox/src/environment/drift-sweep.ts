import { type Periodic, startPeriodic } from "@intentic/base/async";
import type { EnvironmentDrift, InstallOwner } from "@intentic/sandbox-contract/schemas/environment";
import type { Logger } from "pino";
import { readWorkspaceFile, removeWorkspacePath, writeWorkspaceFile } from "../workspace/files/workspace-files.js";
import { synthesizeAutoDrafts } from "./auto-drafts.js";
import { synthesizeCacheRevisions } from "./cache-revisions.js";
import { offerDrafts, reconcileOffers } from "./draft-offers.js";
import { clearDriftCache, computeDrift, SAME_BIRTH_MS } from "./drift.js";
import { findInstallOwners } from "./advice/install-owners.js";
import type { RuntimeInstallsStore } from "./runtime-installs.js";

// Timer keeping the environment's ground truth current for the auto-drafter: one probe, one saved snapshot, one look
// for workspace files that install the ledger's tools themselves (the card's advice), one synthesis pass per tick, and
// one pass offering cache-rule revisions of blocks approved before the rule.
// - never while agents work: mid-turn drift is a half-written story, so the first idle tick after a turn reads the
//   finished state.
// - allowed to fail: a probe error is a warn and a skipped pass, never a throw; the previous snapshot stays on the
//   card.
// `refresh` is the card's button: clears the cache and runs a pass now, regardless of live turns.

const TICK_MS = 10 * 60_000;
// Behind boot's own writes, so a just-recreated container isn't probed while its first turn still installs.
const WARMUP_MS = 90_000;

export interface DriftSweepDeps {
    readonly workspace: { readonly root: string };
    readonly runtimeInstalls: RuntimeInstallsStore;
    readonly conversations: { readonly liveSessionIds: () => readonly string[] };
    readonly logger: Pick<Logger, "info" | "warn">;
    // What the live container has that the image did not put there; computeDrift, unless a test hands one in.
    readonly probe?: () => Promise<EnvironmentDrift>;
    // Which workspace files install the ledger's tools themselves; findInstallOwners over the workspace, unless a test
    // hands one in.
    readonly owners?: (tools: readonly string[]) => Promise<InstallOwner[] | undefined>;
    // ripgrep for that walk; `rg` from PATH when absent.
    readonly rgPath?: string;
}

export interface DriftSweep {
    readonly start: () => void;
    readonly stop: () => void;
    readonly refresh: () => Promise<void>;
}

// Whether two parsed records say the same: both came from the same schema, so their keys come in the same order.
const sameJson = <T extends EnvironmentDrift | readonly InstallOwner[]>(left: T, right: T): boolean => JSON.stringify(left) === JSON.stringify(right);

export const createDriftSweep = (deps: DriftSweepDeps): DriftSweep => {
    const workspaceFiles = { workspace: deps.workspace, files: { read: readWorkspaceFile, write: writeWorkspaceFile } };
    const offerFiles = { ...workspaceFiles, files: { ...workspaceFiles.files, remove: removeWorkspacePath }, runtimeInstalls: deps.runtimeInstalls };

    // Beside the drift probe and on the same idle tick, since the card's advice reads both and the route that serves it
    // stays spawn-free. Its own failure keeps the last snapshot and the rest of the pass: advice is a nicety, the
    // drafts after it are not.
    const lookForOwners = async (): Promise<void> => {
        try {
            const stored = await deps.runtimeInstalls.read();
            const tools = [...new Set(stored.installs.map((entry) => entry.tool))];
            const owners = await (deps.owners ?? ((names) => findInstallOwners(deps.workspace.root, names, deps.rgPath)))(tools);
            if (owners === undefined) {
                deps.logger.warn("environment: the walk for files that install runtime tools did not run; the last one stands");
                return;
            }
            // Unchanged, the record stays as it is: each write is a workspace change, and with it a history snapshot.
            if (stored.owners !== undefined && sameJson(stored.owners.found, owners)) {
                return;
            }
            await deps.runtimeInstalls.saveOwners({ at: Date.now(), found: owners });
        } catch (error) {
            deps.logger.warn({ err: error }, "environment: looking for files that install runtime tools failed; the last look stands");
        }
    };

    // One pass at a time; a tick during a running pass joins it instead of stacking a second find walk.
    let running: Promise<void> | undefined;
    const pass = async (): Promise<void> => {
        try {
            // First, so a draft thrown away since the last pass is on record as a no before anything could draft it again.
            const discarded = await reconcileOffers(offerFiles, Date.now());
            if (discarded.length > 0) {
                deps.logger.info({ discarded }, "environment: drafts thrown away without an answer, read as declined");
            }
            const drift = await (deps.probe ?? computeDrift)();
            // Saved only when it moved (its `at` aside, its `bornAt` within a clock read's jitter): a sweep of an idle
            // sandbox finds what the last one found, and a write of it would wake the workspace watch and take a history
            // snapshot of nothing new.
            const stored = (await deps.runtimeInstalls.read()).drift;
            const sameBirth = stored !== undefined && Math.abs(stored.bornAt - drift.bornAt) < SAME_BIRTH_MS;
            if (!sameBirth || !sameJson({ ...stored, at: drift.at, bornAt: drift.bornAt }, drift)) {
                await deps.runtimeInstalls.saveDrift(drift);
            }
            await lookForOwners();
            const drafted = await synthesizeAutoDrafts(workspaceFiles, await deps.runtimeInstalls.read(), drift);
            if (drafted.length > 0) {
                await offerDrafts(offerFiles, drafted.map((tool) => ({ block: tool, install: tool })), Date.now());
                deps.logger.info({ drafted }, "environment: drafted overlay steps from recurring runtime installs");
            }
            const revised = await synthesizeCacheRevisions({ ...workspaceFiles, runtimeInstalls: deps.runtimeInstalls });
            if (revised.length > 0) {
                await offerDrafts(offerFiles, revised.map((block) => ({ block })), Date.now());
                deps.logger.info({ revised }, "environment: drafted apt cache-mount revisions of approved overlay blocks");
            }
        } catch (error) {
            deps.logger.warn({ err: error }, "environment: drift sweep failed");
        }
    };
    const run = (): Promise<void> => {
        running ??= pass().finally(() => (running = undefined));
        return running;
    };

    const tick = async (): Promise<void> => {
        if (deps.conversations.liveSessionIds().length > 0) {
            return;
        }
        await run();
    };

    let loop: Periodic | undefined;
    return {
        start: () => {
            // allow(product-polling): what is installed drifts by a person's terminal or a program's own installer as well as turns, and nothing announces it; never while a turn runs.
            loop ??= startPeriodic({ warmupMs: WARMUP_MS, everyMs: TICK_MS, run: tick });
        },
        stop: () => {
            loop?.dispose();
            loop = undefined;
        },
        refresh: () => {
            clearDriftCache();
            return run();
        },
    };
};
