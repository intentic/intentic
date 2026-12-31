import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { parseProcStat } from "@intentic/base/proc-stat";
import type { Logger } from "pino";
import { adoptTmuxServer, HOLDER_SESSION, pinTmuxServer } from "../tmux-server.js";
import { startTmuxWatch, tmuxFollow, tmuxListing, type TmuxListing, type TmuxPane } from "../tmux-watch.js";
import { agentsServer, keepAgentsTogether, type TmuxServer, tmuxServers } from "./tmux-servers.js";

/* A TMUX SERVER THAT DIED IS STARTED AGAIN, AND ITS SESSIONS NAMED (2026-12-31). Ending the one server there was ended every
   terminal, dev server and agent's command, none of them was back eight seconds later, and nothing said so: the next client
   to come forked a server, and until then the panel was empty. Now each server the daemon keeps is pinned as the daemon
   boots (tmux-server.ts), followed from then on (tmux-watch.ts), and once its process is gone started again at once, with
   the sessions it held named to whoever they belonged to (`lost`). What ran in them is not started again: a dev server's
   own supervisor does that, and an agent hears which of its commands to run again.

   The agents' server that will not start leaves agents' commands on the owner's, as they were before there were two. */

export interface KeptServers {
    readonly logger: Logger;
    /** What every pane gets from a server's environment, and the file its shells' PATH is read from (tmux-server.ts). */
    readonly serverEnv: Readonly<Record<string, string>>;
    readonly terminalPath: string | undefined;
    /** The sessions that went with a server that died, once it stands again or could not be started. */
    readonly lost: (server: TmuxServer, sessions: readonly LostSession[]) => void;
    /** The listing the lost sessions are read from, and how long after a change it is read again: tests give their own. */
    readonly listing?: Pick<TmuxListing, "current">;
    readonly listAfterMs?: number;
    readonly retryAfterMs?: number;
}

export interface LostSession {
    readonly name: string;
    /** The conversation it belonged to, as its commands stamped it. */
    readonly owner: string | undefined;
    /** Whether anything still ran in it: a finished command's output is all that went with another. */
    readonly running: boolean;
}

// How often at most the sessions are listed for their names alone, while tmux keeps changing: other readers of the same
// listing usually had it read already.
const LIST_AFTER_MS = 5_000;
// A server that died this soon after it was started again would only die once more, so the next start waits as long.
const RETRY_AFTER_MS = 10_000;
// When a server its watch lost is looked for among the processes; one still there after the last refuses the watch.
const GONE_LOOKS_MS = [0, 100, 400, 1_500] as const;
// After this many starts in a row that failed, agents' commands go to the owner's server.
const MOST_STARTS = 3;

/** The sessions of a listing on one server, for naming the ones that go with it. Pure. */
export const sessionsOn = (server: TmuxServer, panes: readonly TmuxPane[]): readonly LostSession[] => {
    const sessions = new Map<string, LostSession>();
    for (const pane of panes) {
        if (pane.on !== server || pane.session === HOLDER_SESSION) {
            continue;
        }
        const known = sessions.get(pane.session);
        sessions.set(pane.session, { name: pane.session, owner: known?.owner ?? pane.owner, running: known?.running === true || !pane.dead });
    }
    return [...sessions.values()];
};

// A watch that ends says the server stopped or would not be watched; its process says which. One that exited and waits for
// its parent to notice is as gone as one with no entry, and one told to stop is a moment ending its panes first.
const isGone = async (pid: number): Promise<boolean> => {
    for (const wait of GONE_LOOKS_MS) {
        // allow(product-polling): four looks within two seconds at a process that is no child of this one, so its exit announces nothing.
        await sleep(wait, undefined, { ref: false });
        const stat = await readFile(`/proc/${String(pid)}/stat`, "utf8").catch(() => undefined);
        if (stat === undefined || parseProcStat(stat)?.zombie === true) {
            return true;
        }
    }
    return false;
};

/** Starts every server, keeps it standing, and answers the stop (which ends the keeping, never a server). */
export const keepTmuxServers = (kept: KeptServers): (() => void) => {
    const { logger, serverEnv, terminalPath } = kept;
    const retryAfterMs = kept.retryAfterMs ?? RETRY_AFTER_MS;
    const stops: (() => void)[] = [];
    const waiting = new Set<NodeJS.Timeout>();
    let stopped = false;
    let last: readonly TmuxPane[] = [];
    let relisting = false;

    const later = (work: () => void, ms: number): void => {
        const timer = setTimeout(() => {
            waiting.delete(timer);
            work();
        }, ms);
        timer.unref();
        waiting.add(timer);
    };

    const list = async (): Promise<void> => {
        // a server that would not be listed leaves the names as they were last read.
        last = (await (kept.listing ?? tmuxListing).current().catch(() => undefined))?.panes ?? last;
    };

    const keep = async (server: TmuxServer): Promise<void> => {
        let restartedAt = 0;
        let failures = 0;
        // The watch's, once there is one: it starts after the server it follows.
        let look = (): void => undefined;

        const start = async (): Promise<boolean> => {
            const standing = await pinTmuxServer(logger, serverEnv, terminalPath, server);
            failures = standing ? 0 : failures + 1;
            look();
            return standing;
        };

        const giveUp = (): void => {
            if (server === "agents" && agentsServer() === "agents") {
                keepAgentsTogether();
                logger.error(
                    "tmux: the agents' own server does not start, so their commands run on the owner's from here on, as they did before there were two",
                );
            }
        };

        const again = async (sessions: readonly LostSession[]): Promise<void> => {
            if (stopped) {
                return;
            }
            restartedAt = Date.now();
            if (await start()) {
                kept.lost(server, sessions);
                return;
            }
            if (failures >= MOST_STARTS) {
                giveUp();
                kept.lost(server, sessions);
                return;
            }
            later(() => void again(sessions), retryAfterMs);
        };

        const died = async (pid: number): Promise<void> => {
            // Taken before anything lists the server that stands in its place.
            const sessions = sessionsOn(server, last);
            if (stopped || !(await isGone(pid))) {
                return;
            }
            last = last.filter((pane) => pane.on !== server);
            logger.error(
                { server, pid, sessions: sessions.map(({ name }) => name) },
                "tmux: a server died and its sessions with it; starting it again",
            );
            const wait = Date.now() - restartedAt < retryAfterMs ? retryAfterMs : 0;
            if (wait === 0) {
                await again(sessions);
            } else {
                later(() => void again(sessions), wait);
            }
        };

        // The first start has as many tries as a later one: a boot is when a sandbox is busiest.
        const first = async (): Promise<void> => {
            if (stopped || (await start())) {
                return;
            }
            if (failures >= MOST_STARTS) {
                giveUp();
                return;
            }
            later(() => void first(), retryAfterMs);
        };

        await first();
        if (stopped) {
            return;
        }
        // Adopting never rejects: each of its steps logs its own failure. Every server that (re)appears is adopted: its
        // namespace diagnosed, and one some client forked prepared as the pin was, or the owner's terminals lose the ssh agent.
        const following = startTmuxWatch({
            logger,
            server,
            onServer: (pid) => void adoptTmuxServer(logger, pid, serverEnv, terminalPath, server),
            onLost: (pid) => void died(pid),
        });
        look = following.look;
        stops.push(following.stop);
    };

    stops.push(
        tmuxFollow.onChange(() => {
            if (!relisting) {
                relisting = true;
                later(() => {
                    relisting = false;
                    void list();
                }, kept.listAfterMs ?? LIST_AFTER_MS);
            }
        }),
    );
    for (const server of tmuxServers()) {
        void keep(server).then(list);
    }
    return () => {
        stopped = true;
        for (const stop of stops.splice(0)) {
            stop();
        }
        for (const timer of waiting) {
            clearTimeout(timer);
        }
    };
};
