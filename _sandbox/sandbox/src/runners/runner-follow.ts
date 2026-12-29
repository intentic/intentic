import { Coalescer } from "@intentic/base/async";
import type { Services } from "../composition.js";
import type { RefListener } from "../git/remote/ref-watch.js";
import { runnerDraining } from "./fleet/runner-drain.js";
import { olderRunner } from "./live/runner-calls.js";
import { mainLinesOf } from "./main-lines.js";
import type { RunnerClient } from "./runner-peer.js";

/* A RUNNER IS TOLD WHERE THIS SANDBOX'S MAIN LINES ARE BEFORE A TURN NEEDS THEM (2026-12-28), as it connects and each time
   one moves, and fetches them in the background (mirror/main-line-follower.ts). The turn's own pull still says where they
   are and fetches what this missed, so a word lost here costs a turn its wait and nothing else. */

type FollowServices = Pick<Services, "runnerHub" | "agentWorktrees" | "workspace" | "logger">;

// What each socket was last told: a new one is a runner that may have been away, or another build.
const told = new WeakMap<RunnerClient, string>();
// Runners being told now, and whether there was more to say meanwhile.
const telling = new Map<string, { again: boolean }>();

const tellOnce = async (services: FollowServices, id: string): Promise<void> => {
    const client = services.runnerHub.client(id);
    // One whose update is under way is about to restart, and connects anew.
    if (client === undefined || runnerDraining(id)) {
        return;
    }
    try {
        const lines = await mainLinesOf(services);
        const said = JSON.stringify(lines);
        if (told.get(client) === said) {
            return;
        }
        await client.followMainLines(lines);
        told.set(client, said);
    } catch (err) {
        // An older runner has no `followMainLines` and answers NOT_FOUND; its turns fetch what they need, as before.
        const older = olderRunner(err);
        services.logger[older ? "debug" : "warn"](
            { err, id },
            older ? "runners: this runner is too old to be told where the main lines are" : "runners: could not tell a runner where the main lines are",
        );
    }
};

/** Tells a connected runner where every main line is now, unless its socket has been told just that. Never throws. */
export const tellMainLines = async (services: FollowServices, id: string): Promise<void> => {
    const under = telling.get(id);
    if (under !== undefined) {
        under.again = true;
        return;
    }
    const word = { again: true };
    telling.set(id, word);
    try {
        while (word.again) {
            word.again = false;
            await tellOnce(services, id);
        }
    } finally {
        telling.delete(id);
    }
};

// How long a move waits for the next: a land moves one repo after another, and the editor's own commits come in bursts.
const MOVES_WINDOW_MS = 2_000;

/** Tells every connected runner whenever a main line here may have moved; answers its stop. */
export const shareMainLines = (services: FollowServices, onRefs: (listener: RefListener) => () => void, windowMs = MOVES_WINDOW_MS): (() => void) => {
    const moves = new Coalescer<true>(windowMs, () => {
        for (const id of services.runnerHub.connected()) {
            void tellMainLines(services, id);
        }
    });
    const stop = onRefs((_repos, conversations) => {
        // Only conversations' own refs moved: no main line did.
        if (conversations === undefined) {
            moves.add(true);
        }
    });
    return () => {
        stop();
        moves.dispose();
    };
};
