import { type ChildProcess, spawn } from "node:child_process";
import { watch } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { errorMessage, isMissing, stdoutOf } from "@intentic/base/errors";
import { forkedExec } from "@intentic/base/git";
import type { Logger } from "pino";
import { serverArgs, type TmuxServer, tmuxServers, tmuxSocketPath } from "./servers/tmux-servers.js";
import { isNoTmuxServer } from "./tmux-server.js";

/* TMUX SAYS WHEN IT CHANGED (2026-12-07). The reaper listed tmux's sessions and panes every minute and the quiet watch its
   activity every minute: 180 processes an idle hour, to read a server nothing had changed. tmux announces its own
   changes instead. Global hooks (WATCHED_HOOKS) count each change in a server option and signal a `wait-for` channel,
   and one client of this daemon's waits on that channel: an idle server costs one blocked client and no wakeup. A
   reader keeps its listing for as long as the watch's generation stands, and lists again once it moves.
   - Why hooks and a waiting client, not a control-mode client (`tmux -C`): a control client must attach to a session,
     and the daemon's own pinned server holds none (tmux-server.ts). A session of the watch's own would show in every
     list of terminals, in the jail's and the reapers' sweeps, and in a person's `tmux ls` on their own machine, and the
     pin and the jail kill the holder session it would have to be. A client blocked in `wait-for` attaches to nothing,
     shows in no list and holds no pane.
   - Why a counter beside the signal: tmux keeps no signal for a channel nobody waits on (a second one cancels the
     first), and a waiter a daemon before this one left behind takes the signal meant for this one. Each arm prints the
     server's pid and change count before it waits, in the same command list, so no change slips between the two: a
     count that moved since the last arm is a change heard late, a pid that moved is a new server.
   - The server dying ends the waiter (`server exited unexpectedly`, or a clean exit's goodbye to its waiters, after which
     the next arm finds no server). From then the socket's directory is watched, and the server's socket appearing,
     whoever forked it (an agent's own `tmux new-session` among them), arms the watch again, hooks and all.
   - What tmux 3.5a has no hook for: respawn-pane and respawn-window, swap-pane, and join-pane or move-pane that leave
     their window standing. Pane pids may change under those unannounced, so a reader acting on pane pids (the reaper,
     before any signal) lists afresh first. Session activity moves unannounced on a client's keys: a listing taken with
     any client attached is fresh only once (the listing below). */

const TMUX_CHANGES_OPTION = "@intentic_tmux_changes";
const TMUX_CHANGED_CHANNEL = "intentic-tmux-changed";

// The slot in each hook's array the daemon sets: a person's own hook sits at 0 (`set-hook -g name '…'`), and a fixed
// slot makes setting it again at every arm idempotent, for this daemon, a guest beside it and the next one.
const HOOK_SLOT = 900;

// What can change the sessions there are, their panes' pids, who is attached and the activity stamps: everything a
// reader keeps a listing of.
const WATCHED_HOOKS = [
    // the sessions, and their names
    "session-created",
    "session-closed",
    "session-renamed",
    // windows made, moved or closed in any session (break-pane makes one, join-pane may empty one)
    "window-linked",
    "window-unlinked",
    // panes made, killed, or ended by their process, with remain-on-exit or without
    "after-split-window",
    "after-kill-pane",
    "pane-exited",
    "pane-died",
    // who is attached, which moves session_attached and, at attach, session_activity
    "client-attached",
    "client-detached",
    "client-session-changed",
] as const;

const HOOK_COMMAND = `set-option -gF ${TMUX_CHANGES_OPTION} "#{e|+:#{${TMUX_CHANGES_OPTION}},1}" ; wait-for -S ${TMUX_CHANGED_CHANNEL}`;

// The server's pid and change count, as an arm and a listing both print it.
const TMUX_STAMP_FORMAT = `#{pid} #{${TMUX_CHANGES_OPTION}}`;

/** One client command: set every hook, print the stamp, then wait for the next change. */
const armArgs = (): string[] => [
    ...WATCHED_HOOKS.flatMap((hook) => ["set-hook", "-g", `${hook}[${String(HOOK_SLOT)}]`, HOOK_COMMAND, ";"]),
    "display-message",
    "-p",
    TMUX_STAMP_FORMAT,
    ";",
    "wait-for",
    TMUX_CHANGED_CHANNEL,
];

/** Fast re-arm for a server whose hooks are already installed: print the stamp and wait, skipping 12 redundant set-hooks. */
const waitArgs = (): string[] => ["display-message", "-p", TMUX_STAMP_FORMAT, ";", "wait-for", TMUX_CHANGED_CHANNEL];

interface TmuxWatchDeps {
    readonly logger: Pick<Logger, "warn">;
    // The server's pid each time a server (re)appears to the watch: what the namespace check reads (tmux-server.ts).
    readonly onServer?: (pid: number) => void;
    // The pid of a server the watch no longer hears from: it stopped, or it refuses the watch (server-keeper.ts tells which).
    readonly onLost?: (pid: number) => void;
    // Which of the daemon's servers is watched, the owner's by default; `tmuxArgs` and `socketPath` name any other.
    readonly server?: TmuxServer;
    // tmux's own arguments ahead of the command (`-S <socket>` in a test).
    readonly tmuxArgs?: readonly string[];
    readonly socketPath?: string;
    readonly spawnTmux?: (args: readonly string[]) => ChildProcess;
    // Calls back with each changed name in the directory, and once with `onError` when the watch ends by itself;
    // answers its disposer, and throws when the directory cannot be watched.
    readonly watchDir?: (dir: string, onEvent: (name: string | null) => void, onError: () => void) => () => void;
}

interface TmuxFollow {
    /** Moves whenever tmux may have changed since; undefined while nothing follows tmux, when every read lists afresh. */
    readonly generation: () => number | undefined;
    /** A listing begun at generation `at` printed this stamp: an arm printing the same has nothing new to say. */
    readonly listed: (stamp: string, at: number) => void;
    /** Told once per settled change, after the watch is waiting again; answers the unsubscriber. */
    readonly onChange: (listener: () => void) => () => void;
}

export interface TmuxWatch extends TmuxFollow {
    readonly start: () => void;
    /** Arms at once on a server this process has just started, without waiting to be told its socket appeared. */
    readonly look: () => void;
    readonly stop: () => void;
}

const watchDirectory = (dir: string, onEvent: (name: string | null) => void, onError: () => void): (() => void) => {
    const watcher = watch(dir, { persistent: false }, (_event, name) => onEvent(name === null ? null : String(name)));
    watcher.on("error", () => {
        watcher.close();
        onError();
    });
    return () => watcher.close();
};

// How one waiting client ended: its exit code (null when it could not start), whether it printed its stamp first, and
// what it said.
interface WaiterEnd {
    readonly code: number | null;
    readonly stamped: boolean;
    readonly error: Error;
}

// Reads one waiting client: its stamp, the moment tmux printed it, and how it ended, once.
const followWaiter = (child: ChildProcess, onStamp: (stamp: string) => void, onEnd: (end: WaiterEnd) => void): void => {
    let out = "";
    let err = "";
    let stamped = false;
    let ended = false;
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
        if (stamped) {
            return;
        }
        out += chunk;
        const end = out.indexOf("\n");
        if (end !== -1) {
            stamped = true;
            onStamp(out.slice(0, end).trim());
        }
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
        if (err.length < 4_096) {
            err += chunk;
        }
    });
    const end = (code: number | null, error?: Error): void => {
        if (!ended) {
            ended = true;
            const said = err.trim() === "" ? `tmux wait-for exited ${String(code)}` : err.trim();
            onEnd({ code, stamped, error: error ?? Object.assign(new Error(said), { stderr: err }) });
        }
    };
    child.on("error", (error) => end(null, error));
    child.on("close", (code) => end(code));
};

// Listeners told once per generation they have not heard yet.
const notifier = (logger: Pick<Logger, "warn">) => {
    const listeners = new Set<() => void>();
    let told = 0;
    return {
        add: (listener: () => void): (() => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        tell: (generation: number): void => {
            if (told === generation) {
                return;
            }
            told = generation;
            for (const listener of listeners) {
                try {
                    listener();
                } catch (error) {
                    logger.warn({ err: error }, "tmux: a reader of tmux's changes failed");
                }
            }
        },
    };
};

// What the watch knows of the server it follows.
interface Known {
    generation: number;
    serverPid: number | undefined;
    armedStamp: string | undefined;
    lastListed: { readonly stamp: string; readonly at: number } | undefined;
    // Set while tmux refused the watch for a reason other than no server: nothing it says can be trusted then.
    blind: boolean;
    // The last refusal written, so one that repeats at every server start is written once.
    refusal: string | undefined;
    // The socket moved while an arm begun before it was in flight: that arm may have found no server a moment too early.
    socketMoved: boolean;
}

// What an arm's stamp says against what the watch knew: whether tmux may have changed unheard (a new server, or a count
// that moved since the last arm and since the last listing at this generation), and the new server's pid when it is one.
interface StampReading {
    readonly moved: boolean;
    readonly server: number | undefined;
}

// The server's pid as a stamp opens with it.
const pidOf = (stamp: string): number | undefined => {
    const pid = Number(stamp.split(" ")[0]);
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
};

export const whatStampSays = (stamp: string, known: Readonly<Pick<Known, "generation" | "serverPid" | "armedStamp" | "lastListed">>): StampReading => {
    const pid = pidOf(stamp);
    if (pid !== undefined && pid !== known.serverPid) {
        return { moved: true, server: pid };
    }
    const seen = stamp === known.armedStamp || (known.lastListed?.stamp === stamp && known.lastListed.at === known.generation);
    return { moved: !seen, server: undefined };
};

// Watches the directory a server's socket appears in, calling `onSocket` when anything there moves; answers the disposer.
// Throws when the directory cannot be watched (ENOENT when it is not there).
const watchSocket = (
    socket: string,
    watchDir: NonNullable<TmuxWatchDeps["watchDir"]>,
    onSocket: () => void,
    onEnded: () => void,
): (() => void) => {
    const dir = dirname(socket);
    // The socket is bound a moment before it listens, and an arm in between finds no server; the client that started it
    // removes its lock only once it listens, which is the event that cannot come too early.
    const names = new Set([basename(socket), `${basename(socket)}.lock`]);
    return watchDir(dir, (name) => (name === null || names.has(name) ? onSocket() : undefined), onEnded);
};

// watchSocket, first making the directory when it is missing, as tmux makes it when it starts a server (its user's
// alone); answers the disposer at once. `onBlind` hears why the directory cannot be watched at all.
const followSocket = (
    socket: string,
    watchDir: NonNullable<TmuxWatchDeps["watchDir"]>,
    on: { readonly socket: () => void; readonly ended: () => void; readonly blind: (error: Error) => void },
): (() => void) => {
    let dispose: (() => void) | undefined;
    let disposed = false;
    const begin = (made: boolean): void => {
        try {
            dispose = watchSocket(socket, watchDir, on.socket, on.ended);
        } catch (error) {
            if (made || !isMissing(error)) {
                on.blind(error instanceof Error ? error : new Error(String(error)));
                return;
            }
            mkdir(dirname(socket), { recursive: true, mode: 0o700 }).then(() => (disposed ? undefined : begin(true)), on.blind);
        }
    };
    begin(false);
    return () => {
        disposed = true;
        dispose?.();
    };
};

const spawnWith =
    (tmuxArgs: readonly string[]) =>
    (args: readonly string[]): ChildProcess =>
        // allow(process-tiers): the watch's tmux client, which prints its stamp and then blocks in `wait-for` until tmux
        // changes: exec's buffered stdout would hold the stamp until the wait ended, and it does no work to class.
        spawn("tmux", [...tmuxArgs, ...args], { stdio: ["ignore", "pipe", "pipe"] });

// Writes a refusal of the watch other than no server, once while it repeats; answers what was written last.
const noteRefusal = (logger: Pick<Logger, "warn">, error: Error, last: string | undefined): string => {
    const said = errorMessage(error);
    if (said !== last) {
        logger.warn({ err: error }, "tmux: the daemon cannot follow tmux's changes, so it lists tmux afresh at every read until a server starts and takes the watch");
    }
    return said;
};

export const createTmuxWatch = (deps: TmuxWatchDeps): TmuxWatch => {
    const socket = deps.socketPath ?? tmuxSocketPath(deps.server);
    const spawnTmux = deps.spawnTmux ?? spawnWith(deps.tmuxArgs ?? serverArgs(deps.server ?? "owner"));
    const watchDir = deps.watchDir ?? watchDirectory;
    const changes = notifier(deps.logger);
    const known: Known = { generation: 0, serverPid: undefined, armedStamp: undefined, lastListed: undefined, blind: false, refusal: undefined, socketMoved: false };
    let started = false;
    let stopped = false;
    let waiter: ChildProcess | undefined;
    let unwatchDir: (() => void) | undefined;

    let hooksServerPid: number | undefined;

    const armed = (stamp: string): void => {
        // The waiter hears the server go from here on.
        unwatchDir?.();
        unwatchDir = undefined;
        known.blind = false;
        known.refusal = undefined;
        known.socketMoved = false;
        const { moved, server } = whatStampSays(stamp, known);
        known.armedStamp = stamp;
        known.generation += moved ? 1 : 0;
        if (server !== undefined) {
            known.serverPid = server;
            deps.onServer?.(server);
            // If a fast waitArgs arm landed on a restarted server, install hooks right away so no change goes unannounced.
            if (hooksServerPid !== server) {
                hooksServerPid = undefined;
                const stale = waiter;
                waiter = undefined;
                stale?.kill();
                arm();
                return;
            }
        }
        changes.tell(known.generation);
    };

    // Watches the socket's directory for a server to arm on, and arms at once: one may have started before the watch.
    const watchForServer = (): void => {
        if (stopped || unwatchDir !== undefined) {
            return;
        }
        unwatchDir = followSocket(socket, watchDir, {
            socket: look,
            ended: () => {
                unwatchDir = undefined;
                watchForServer();
            },
            blind: (error) => {
                known.blind = true;
                deps.logger.warn({ err: error, socket }, "tmux: its socket's directory cannot be watched, so the daemon lists tmux afresh at every read until the next boot");
            },
        });
        arm();
    };

    const lost = (error: Error): void => {
        const gone = known.serverPid;
        known.serverPid = undefined;
        known.armedStamp = undefined;
        hooksServerPid = undefined;
        known.blind ||= !isNoTmuxServer(error);
        known.refusal = known.blind ? noteRefusal(deps.logger, error, known.refusal) : known.refusal;
        watchForServer();
        changes.tell(known.generation);
        if (known.socketMoved) {
            arm();
        }
        if (gone !== undefined) {
            deps.onLost?.(gone);
        }
    };

    // A server may have come: arms on it now, or once the arm in flight, begun before it, has ended.
    function look(): void {
        known.socketMoved = true;
        arm();
    }

    function arm(): void {
        if (!started || stopped || waiter !== undefined) {
            return;
        }
        known.socketMoved = false;
        const needHooks = known.serverPid === undefined || hooksServerPid !== known.serverPid;
        const child = spawnTmux(needHooks ? armArgs() : waitArgs());
        waiter = child;
        followWaiter(
            child,
            (stamp) => {
                if (needHooks) {
                    hooksServerPid = pidOf(stamp) ?? hooksServerPid;
                }
                armed(stamp);
            },
            ({ code, stamped, error }) => {
                if (waiter !== child) {
                    return;
                }
                waiter = undefined;
                known.generation += 1;
                // A change, or a server's goodbye to its waiters as it exits: the next arm says which.
                if (!stopped && code === 0 && stamped) {
                    arm();
                } else if (!stopped) {
                    lost(error);
                }
            },
        );
    }

    return {
        generation: () => (!started || stopped || known.blind || (waiter === undefined && unwatchDir === undefined) ? undefined : known.generation),
        listed: (stamp, at) => {
            known.lastListed = { stamp, at };
        },
        onChange: changes.add,
        start: () => {
            if (!started && !stopped) {
                started = true;
                arm();
            }
        },
        look,
        stop: () => {
            stopped = true;
            waiter?.kill();
            unwatchDir?.();
        },
    };
};

/* THE DAEMON'S WATCHES. One for each of its servers, started once that is pinned (servers/server-keeper.ts); until then, and
   wherever none is started, nothing is followed and every reader lists tmux afresh. */

const active = new Map<TmuxServer, TmuxWatch>();
const followers = new Set<() => void>();

/** Told of a settled change on any of the daemon's servers. */
export const tmuxFollow: Pick<TmuxFollow, "onChange"> = {
    onChange: (listener) => {
        followers.add(listener);
        return () => followers.delete(listener);
    },
};

/** Starts the daemon's watch of one of its servers. */
export const startTmuxWatch = (deps: TmuxWatchDeps): Pick<TmuxWatch, "look" | "stop"> => {
    const server = deps.server ?? "owner";
    active.get(server)?.stop();
    const started = createTmuxWatch(deps);
    active.set(server, started);
    started.onChange(() => {
        for (const follower of followers) {
            follower();
        }
    });
    started.start();
    return {
        look: started.look,
        stop: () => {
            started.stop();
            if (active.get(server) === started) {
                active.delete(server);
            }
        },
    };
};

// ONE LISTING OF TMUX, READ AGAIN ONLY WHEN TMUX SAYS IT CHANGED (2026-12-07). Every pane with what its readers ask of it:
// the reaper's sessions, owners and pane pids, the quiet watch's activity stamps, the finished-terminal sweep's dead
// panes. A reader takes `current`, the last listing for as long as the watch's generation stands (above), or a
// fresh one when it moved or nothing follows tmux. What tmux announces nothing for has its own rule:
// - activity stamps move on a client's keys: `activity` lists afresh whenever the kept listing had a client attached;
// - pane pids move under respawn-pane, swap-pane and join-pane: a reader about to act on them (a kill) takes `fresh`.
// A kept listing can only be older than the truth, never newer, so whatever it gets wrong it gets wrong in the direction
// a fresh look before acting corrects.

// tmux user option carrying the owning conversation id of a session; set by bin/tmux-run, read back by the reaper.
export const TMUX_OWNER_OPTION = "@intentic_owner";

export interface TmuxPane {
    readonly session: string;
    // The server it is on.
    readonly on: TmuxServer;
    // Tells two sessions of one name apart, across a server's restart too: its id and when it was made, and the server.
    readonly sessionKey: string;
    readonly attached: boolean;
    // session_activity as tmux printed it, epoch seconds; may be blank.
    readonly activity: string;
    readonly owner: string | undefined;
    readonly pid: number | undefined;
    readonly dead: boolean;
}

export interface TmuxListed {
    // The pid of each server listed; none when none runs.
    readonly servers: readonly number[];
    readonly panes: readonly TmuxPane[];
}

// What one listing printed: the server's stamp (TMUX_STAMP_FORMAT), when it has a server, and its panes.
interface TmuxPrinted {
    readonly stamp: string | undefined;
    readonly panes: TmuxPane[];
}

// Tab-separated: the owner may be empty, and a space split would shift every field after it.
const PANE_ROW = [
    "#{session_name}",
    "#{session_id}",
    "#{session_created}",
    "#{session_attached}",
    "#{session_activity}",
    `#{${TMUX_OWNER_OPTION}}`,
    "#{pane_pid}",
    "#{pane_dead}",
].join("\t");

/** The stamp line (no tab) and the pane rows a listing printed; a row missing fields is skipped. Pure. */
export const parseTmuxListing = (stdout: string, on: TmuxServer = "owner"): TmuxPrinted => {
    let stamp: string | undefined;
    const panes: TmuxPane[] = [];
    for (const line of stdout.split("\n")) {
        if (line.trim() === "") {
            continue;
        }
        if (!line.includes("\t")) {
            stamp ??= line.trim();
            continue;
        }
        const [session, id, created, attached, activity, owner, pid, dead] = line.split("\t");
        if (session === undefined || session === "" || dead === undefined) {
            continue;
        }
        const panePid = Number(pid);
        panes.push({
            session,
            on,
            sessionKey: `${id ?? ""}@${created ?? ""}${on === "agents" ? "@agents" : ""}`,
            attached: attached !== "0",
            activity: activity ?? "",
            owner: owner === undefined || owner === "" ? undefined : owner,
            pid: Number.isInteger(panePid) && panePid > 0 ? panePid : undefined,
            dead: dead === "1",
        });
    }
    return { stamp, panes };
};

// The stamp, then every pane. A server holding no session prints the stamp and fails the listing with "no current
// target", which is an empty server; no server at all prints nothing. Any other failure rejects. `tmuxArgs` go ahead of
// the command (`-S <socket>` in a test).
export const tmuxLister =
    (tmuxArgs: readonly string[] = []) =>
    async (): Promise<string> => {
        try {
            // Force UTF-8 output so tmux preserves the row's tab separators under the C locale.
            const args = ["-u", ...tmuxArgs, "display-message", "-p", TMUX_STAMP_FORMAT, ";", "list-panes", "-a", "-F", PANE_ROW];
            return (await forkedExec("tmux", args)).stdout;
        } catch (error) {
            if (isNoTmuxServer(error)) {
                return stdoutOf(error) ?? "";
            }
            throw error;
        }
    };

export interface TmuxListing {
    /** The kept listing while tmux has said nothing changed since, else a fresh one. Rejects as tmux did. */
    readonly current: () => Promise<TmuxListed>;
    /** The same for a reader of activity stamps, which a client's keys move unannounced: fresh while one was attached. */
    readonly activity: () => Promise<TmuxListed>;
    /** Listed after this call, for a reader about to act on it; kept for the readers after it. */
    readonly fresh: () => Promise<TmuxListed>;
}

export const createTmuxListing = (
    follow: Pick<TmuxFollow, "generation" | "listed">,
    list: () => Promise<string> = tmuxLister(),
    on: TmuxServer = "owner",
): TmuxListing => {
    let kept: { readonly at: number; readonly reading: Promise<TmuxListed> } | undefined;

    const fresh = (): Promise<TmuxListed> => {
        const at = follow.generation();
        const reading = list().then((stdout) => {
            const { stamp, panes } = parseTmuxListing(stdout, on);
            if (at !== undefined && stamp !== undefined && follow.generation() === at) {
                follow.listed(stamp, at);
            }
            const server = stamp === undefined ? undefined : pidOf(stamp);
            return { servers: server === undefined ? [] : [server], panes };
        });
        if (at !== undefined) {
            kept = { at, reading };
            // A failed listing is nothing to keep: the next reader asks tmux itself.
            reading.catch(() => {
                if (kept?.reading === reading) {
                    kept = undefined;
                }
            });
        }
        return reading;
    };

    // The kept listing when tmux has said nothing since it began; undefined when there is none to take.
    const standing = (): Promise<TmuxListed> | undefined => {
        const at = follow.generation();
        return at !== undefined && kept?.at === at ? kept.reading : undefined;
    };

    return {
        current: () => standing() ?? fresh(),
        activity: () => standing()?.then((listed) => (listed.panes.some((pane) => pane.attached) ? fresh() : listed)) ?? fresh(),
        fresh,
    };
};

const listingOf = (server: TmuxServer): TmuxListing =>
    createTmuxListing(
        { generation: () => active.get(server)?.generation(), listed: (stamp, at) => active.get(server)?.listed(stamp, at) },
        tmuxLister(serverArgs(server)),
        server,
    );

const LISTINGS: Readonly<Record<TmuxServer, TmuxListing>> = { owner: listingOf("owner"), agents: listingOf("agents") };

// Every server's listing as one. One that fails fails the whole: a reader that took half of it for all would end what the
// other half holds.
const together = async (read: (listing: TmuxListing) => Promise<TmuxListed>): Promise<TmuxListed> => {
    const listed = await Promise.all(tmuxServers().map((server) => read(LISTINGS[server])));
    return { servers: listed.flatMap((one) => one.servers), panes: listed.flatMap((one) => one.panes) };
};

/** The daemon's listing of every server it keeps, held between tmux's own changes once the watches run. */
export const tmuxListing: TmuxListing = {
    current: () => together((listing) => listing.current()),
    activity: () => together((listing) => listing.activity()),
    fresh: () => together((listing) => listing.fresh()),
};
