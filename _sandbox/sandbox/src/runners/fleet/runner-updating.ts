import { within } from "@intentic/base/async";
import { missingRunnerCapabilities } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { Services } from "../../composition.js";
import { manageDeviceSandbox } from "../../hosts/device-reports.js";
import type { Chore } from "../../system/chore-clock.js";
import { newRunnerUpdateState, type RunnerUpdateDeps, type RunnerUpdatedForTurn, runnerUpdatesChore, updateForTurn, updateHeldUp, type UpdatingTurn } from "../../system/updates/runner-updates.js";
import { version } from "../../version.js";
import { runnerOf } from "../live/runner-stops.js";
import { runnerDraining, runnerHoldOf } from "./runner-drain.js";

// This sandbox's runners as system/updates/runner-updates.ts updates them: by the housekeeping clock while nothing of it
// runs on them, and at once for a turn that needs a newer build than its runner has.

// How long the runner may take to say what it holds; past it, it is taken to hold a turn, and is not restarted.
const HOLDS_WITHIN_MS = 15_000;

// The conversations placed on a runner, archived ones aside: none of those has a turn.
const placedOn = (services: Services, runnerId: string): string[] =>
    services.agents.ids().filter((id) => {
        const entry = services.agents.entry(id);
        return entry !== undefined && entry.archivedAt === undefined && runnerOf(entry) === runnerId;
    });

const updateDepsOf = (services: Services): RunnerUpdateDeps => ({
    own: version,
    runners: async () =>
        (await services.runners.list()).map((runner) => {
            const state = services.runnerHub.state(runner.id);
            const refused = state.announced !== undefined && missingRunnerCapabilities(state.announced.capabilities).length > 0;
            return { id: runner.id, host: runner.host, online: state.online, version: state.announced?.version, refused };
        }),
    hostConnected: (host) => services.hostHub.client(host) !== undefined,
    busy: (runnerId, waiting) => placedOn(services, runnerId).some((id) => !waiting.has(id) && services.conversations.running(id)),
    holdsTurn: async (runnerId) => {
        const client = services.runnerHub.client(runnerId);
        if (client === undefined) {
            return false;
        }
        const live = placedOn(services, runnerId).map((conversationId) =>
            client.heldTurn({ conversationId }).then(
                ({ state }) => state === "live",
                // a runner too old to say, or one that knows nothing of it, holds none
                () => false,
            ),
        );
        return await within(
            Promise.all(live).then((held) => held.includes(true)),
            HOLDS_WITHIN_MS,
            true,
        );
    },
    update: (host, slug) => manageDeviceSandbox(services, host, { op: "update", slug }),
    ...runnerHoldOf(services.runnerHub),
    draining: runnerDraining,
    logger: services.logger,
    now: Date.now,
});

// One for the daemon's life, so a look and a turn never ask for the same runner's update twice.
const STATE = newRunnerUpdateState();

/** The look on the housekeeping clock: every runner behind this sandbox's release, idle for two looks, is updated. */
export const runnersFollowRelease = (services: Services): Chore => runnerUpdatesChore(updateDepsOf(services), STATE);

/** The runner updated for one turn that needs a newer build than it has (updateForTurn). */
export const updateRunnerForTurn = (services: Services, turn: UpdatingTurn): AsyncGenerator<"updating", RunnerUpdatedForTurn | undefined> =>
    updateForTurn(STATE, updateDepsOf(services), turn);

/** Why a turn sent to this runner now would not have it updated first, or undefined where it would (updateHeldUp). */
export const runnerUpdateHeldUp = (services: Services, runnerId: string): Promise<string | undefined> => updateHeldUp(STATE, updateDepsOf(services), runnerId);
