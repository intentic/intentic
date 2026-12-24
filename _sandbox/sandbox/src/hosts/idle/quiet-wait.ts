import type { AutoUpdateHold } from "@intentic/sandbox-contract/schemas/updates";
import { errorMessage } from "@intentic/base/errors";
import type { Services } from "../../composition.js";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { pacedPoll } from "../../seams/restart/quiet-holds.js";

// A RESTART THE OWNER ASKED FOR, HELD UNTIL A QUIET MOMENT (2026-12-23): a rebuild (rebuild-when-idle.ts) and a checkout
// rebuild's swap (dev-swap-when-idle.ts), which keep only what they start. Each had held its own, asking only whether an
// agent was mid-turn; both wait now for what the automatic update waits for (bootstrap/restart/quiet-now.ts).
//
// The wait lives in the sandbox, not in the page that asked: that page may be a phone that locks, or a tab closed long
// before the last agent finishes, and a wait kept there would be lost with it. It is kept in memory only, since the
// sandbox restarting for any other reason is itself the interruption this was waiting to avoid.

// How often a quiet moment is looked for: turns end at their own pace, and nothing is lost by a few seconds more.
const POLL_MS = 5_000;

interface Wait {
    readonly host: string;
    readonly requestedAt: number;
    readonly phase: string;
}

export interface QuietWaitDeps {
    // What a restart asked for at `since` waits for now; `askedBy` (their email), at the editor to ask, is not waited for.
    readonly holds: (since: number, askedBy: string | undefined) => Promise<AutoUpdateHold[]>;
    readonly logger: Pick<Services["logger"], "info" | "warn">;
    readonly pollMs?: number;
}

// What a page is told a move of: what holds it and by whom, never a terminal's own clock, which moves as it prints.
const named = (holds: readonly AutoUpdateHold[]): string => JSON.stringify(holds.map(({ kind, names }) => [kind, names]));

/**
 * The one wait of its kind. A wait in "waiting" is looked at until nothing holds it, then handed to `act`; `follows` says
 * which other phases are looked at again by themselves. `act` runs one at a time, and its `quiet` asks again, for one that
 * took a while to get to what it starts; a throw is logged, and the wait stands.
 */
export const createQuietWait = <W extends Wait>(
    deps: QuietWaitDeps,
    follows: (phase: W["phase"]) => boolean,
    act: (request: W, quiet: () => Promise<boolean>) => Promise<void>,
) => {
    let held: W | undefined;
    let by: string | undefined;
    let holds: AutoUpdateHold[] = [];
    let acting = false;

    const failed = (error: unknown): undefined => void deps.logger.warn({ host: held?.host, err: errorMessage(error) }, "quiet wait: a look failed, the wait stands");
    const looksAgain = (wait: W | undefined): wait is W => wait !== undefined && (wait.phase === "waiting" || follows(wait.phase));
    const still = (request: W): boolean => held?.requestedAt === request.requestedAt && held.host === request.host;

    // Holds `next` from here on, whatever was held. Every move of a wait, and of what it waits on, is told to the pages
    // showing it (/environment), which asked every five seconds while one was held.
    const put = (next: W | undefined): void => {
        held = next;
        poll.pace(looksAgain(next));
        publishRuntimeChange("environment");
    };

    const quiet = async (request: W): Promise<boolean> => {
        const now = await deps.holds(request.requestedAt, by).catch(failed);
        if (now === undefined || !still(request)) {
            return false;
        }
        const moved = named(now) !== named(holds);
        holds = now;
        if (moved) {
            publishRuntimeChange("environment");
        }
        return now.length === 0;
    };

    const look = async (): Promise<void> => {
        const request = held;
        if (!looksAgain(request) || (request.phase === "waiting" && !(await quiet(request))) || acting) {
            return;
        }
        // Not awaited: what it starts may run for minutes, and whoever asked is answered once it has begun.
        acting = true;
        void act(request, () => quiet(request))
            .catch(failed)
            .finally(() => {
                acting = false;
            });
    };
    const poll = pacedPoll(() => void look(), deps.pollMs ?? POLL_MS);

    return {
        // What the card shows; undefined when nothing is asked.
        state: () => {
            const waits = held?.phase === "waiting" ? holds : [];
            return held && { ...held, waitingOn: waits.flatMap(({ kind, names }) => (kind === "agents" ? (names ?? []) : [])), holds: waits };
        },
        put,
        // Moves `request` on, or ends it; dropped when a newer ask or a cancel took its place.
        move: (request: W, next: W | undefined): void => (still(request) ? put(next) : undefined),
        // Holds `request` in place of whatever was held, resolving once it has been looked at. `first` runs before that
        // look, and what it answers is the refusal the wait ends in.
        begin: async (request: W, askedBy: string | undefined, first: () => Promise<W | undefined>): Promise<void> => {
            by = askedBy;
            holds = [];
            put(request);
            poll.pace(false);
            // Read beside it, so the card names what it waits on while a device takes its time over `first`.
            const [refused] = await Promise.all([first(), quiet(request)]);
            if (still(request)) {
                put(refused ?? request);
                await look();
            }
        },
        // Stops looking, for shutdown and tests.
        stop: (): void => poll.pace(false),
    };
};
