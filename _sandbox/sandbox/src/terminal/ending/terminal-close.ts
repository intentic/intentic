import { PANEL_SESSION_PREFIX } from "@intentic/sandbox-contract/session-names";
import { forkedExec } from "@intentic/base/git";
import { stderrOf } from "@intentic/base/errors";
import type { Logger } from "pino";
import { CLOSE_AT_OPTION, paneStates } from "../pane-state.js";
import { freshPanes } from "../pane-listing.js";
import { isNoTmuxServer, isNoTmuxTarget } from "../tmux-server.js";

// A CLOSE THE PERSON CAN TAKE BACK (2026-12-07). The panel's x used to ask "Kill the terminal running cargo?" first; now
// the tab goes at once and the session is ended CLOSE_GRACE_MS later, unless Undo reopens it before then. Until the
// deadline its program is not signalled at all, so a reopened terminal is exactly as it was.
//
// The deadline is kept on the tmux session itself (CLOSE_AT_OPTION), not only in this process: every listing hides a
// session carrying it (system.routes.ts's terminals list, the sampler's fingerprint), and a daemon that restarted inside
// the grace finds what it had promised to end (`resume`, at boot). A timer in this process does the ending; a deadline
// whose timer was lost is found again by the next listing (`notice`) and ended then.

// How long a closed terminal waits for Undo. The editor's undo toast is timed off the `closeAt` the close answers.
const CLOSE_GRACE_MS = 10_000;

// The tmux side, injectable so the bookkeeping is testable without a server.
export interface CloseMarks {
    /** Sets the deadline on the session; false when there is no such session. */
    readonly mark: (session: string, closeAt: number) => Promise<boolean>;
    /** Clears it; false when there is no such session. */
    readonly unmark: (session: string) => Promise<boolean>;
    /** The deadline a session carries, undefined for one nobody closed or that is not there. */
    readonly markOf: (session: string) => Promise<number | undefined>;
    /** Every session carrying a deadline, with it. */
    readonly marked: () => Promise<ReadonlyMap<string, number>>;
}

export interface TerminalClosesDeps {
    /** Ends a terminal the way `system.killTerminal` does (terminal-end.ts). */
    readonly end: (session: string) => Promise<void>;
    readonly logger: Pick<Logger, "warn" | "info">;
    readonly marks?: CloseMarks;
    readonly now?: () => number;
    readonly graceMs?: number;
    /** Runs `run` after `ms`; answers the cancel. */
    readonly schedule?: (run: () => void, ms: number) => () => void;
}

export interface TerminalCloses {
    /** Hides the session now and ends it at the deadline it answers, unless reopened first. A second close of a session
     *  already waiting answers the same deadline; a session that is not there answers now, there being nothing to end. */
    readonly close: (session: string) => Promise<number>;
    /** Takes back a close still waiting: true when it was, and the session is listed again, untouched. */
    readonly reopen: (session: string) => Promise<boolean>;
    /** A kill ended the session first: its close has nothing left to do. */
    readonly forget: (session: string) => void;
    /** Deadlines a listing found on sessions: one this run holds no timer for (set before a restart, or a timer whose
     *  ending failed) is armed, and ended at once if already due. */
    readonly notice: (found: ReadonlyMap<string, number>) => void;
    /** At boot, before the stale-session sweep: every deadline tmux carries is noticed, and a closed `panel-*` session is
     *  ended now, since that sweep takes its session anyway and a saved dev server would otherwise come back with the
     *  boot's restore. Never rejects. */
    readonly resume: () => Promise<void>;
    /** Whether a close of `session` is waiting, in this run's books. */
    readonly pending: (session: string) => boolean;
}

interface Waiting {
    readonly closeAt: number;
    cancel?: () => void;
    // The ending has begun: too late to reopen.
    ending: boolean;
}

const tmuxCloseMarks: CloseMarks = {
    mark: async (session, closeAt) => {
        try {
            await forkedExec("tmux", ["set-option", "-t", `=${session}:`, CLOSE_AT_OPTION, String(closeAt)]);
            return true;
        } catch (cause) {
            if (isGone(cause)) {
                return false;
            }
            throw cause;
        }
    },
    unmark: async (session) => {
        try {
            await forkedExec("tmux", ["set-option", "-t", `=${session}:`, "-u", CLOSE_AT_OPTION]);
            return true;
        } catch (cause) {
            if (isGone(cause)) {
                return false;
            }
            throw cause;
        }
    },
    markOf: async (session) => {
        try {
            const { stdout } = await forkedExec("tmux", ["show-options", "-t", `=${session}:`, "-v", CLOSE_AT_OPTION]);
            const closeAt = Number(stdout.trim());
            return Number.isSafeInteger(closeAt) && closeAt > 0 ? closeAt : undefined;
        } catch (cause) {
            if (isGone(cause)) {
                return undefined;
            }
            throw cause;
        }
    },
    marked: async () => {
        const listed = await freshPanes().catch((cause: unknown) => {
            if (isNoTmuxServer(cause)) {
                return undefined;
            }
            throw cause;
        });
        const found = new Map<string, number>();
        for (const [session, { closeAt }] of paneStates(listed?.stdout ?? "")) {
            if (closeAt !== undefined) {
                found.set(session, closeAt);
            }
        }
        return found;
    },
};

// tmux's words for an option command aimed at a session it does not hold: "no such session: =name:" (3.5a), beside
// the lookup failures isNoTmuxTarget already reads.
// allow(dependency-text): tmux 3.5a; an unmatched wording is a failed command, rethrown, never a session that is gone.
const isGone = (cause: unknown): boolean => isNoTmuxTarget(cause) || /^no such session/m.test(stderrOf(cause) ?? "");

const scheduleUnref = (run: () => void, ms: number): (() => void) => {
    const timer = setTimeout(run, ms);
    timer.unref();
    return () => clearTimeout(timer);
};

// This run's books: each waiting close and its timer, shared by the operations below.
interface Books {
    readonly deps: TerminalClosesDeps;
    readonly marks: CloseMarks;
    readonly now: () => number;
    readonly waiting: Map<string, Waiting>;
    // Deadlines this run is done with, by session: reopened, or ended. A listing read just before the mark came off (or
    // the session went) still shows it, and must not arm it again.
    readonly settled: Map<string, number>;
    readonly settle: (session: string, closeAt: number) => void;
    readonly expire: (session: string, entry: Waiting) => Promise<void>;
    readonly arm: (session: string, entry: Waiting) => void;
}

// How many settled deadlines are remembered: far more than a listing in flight could still show.
const SETTLED_KEPT = 256;

const createBooks = (deps: TerminalClosesDeps): Books => {
    const now = deps.now ?? Date.now;
    const schedule = deps.schedule ?? scheduleUnref;
    const waiting = new Map<string, Waiting>();
    const settled = new Map<string, number>();
    const settle = (session: string, closeAt: number): void => {
        settled.delete(session);
        settled.set(session, closeAt);
        for (const oldest of settled.keys()) {
            if (settled.size <= SETTLED_KEPT) {
                break;
            }
            settled.delete(oldest);
        }
    };
    // The deadline came: end it, then drop the entry whichever way the ending went. One that failed leaves its session
    // still marked, which the next listing notices as overdue and ends again.
    const expire = async (session: string, entry: Waiting): Promise<void> => {
        if (waiting.get(session) !== entry) {
            return;
        }
        entry.ending = true;
        try {
            await deps.end(session);
            settle(session, entry.closeAt);
        } catch (cause) {
            deps.logger.warn({ err: cause, session }, "terminals: a closed terminal could not be ended at its deadline; the next listing tries again");
        } finally {
            if (waiting.get(session) === entry) {
                waiting.delete(session);
            }
        }
    };
    const arm = (session: string, entry: Waiting): void => {
        entry.cancel = schedule(() => void expire(session, entry), Math.max(0, entry.closeAt - now()));
    };
    return { deps, marks: deps.marks ?? tmuxCloseMarks, now, waiting, settled, settle, expire, arm };
};

const closeIn = async ({ deps, marks, now, waiting, arm }: Books, session: string, graceMs: number): Promise<number> => {
    const held = waiting.get(session);
    if (held !== undefined) {
        return held.closeAt;
    }
    const closeAt = now() + graceMs;
    // In the books before the mark lands, so a second close meanwhile answers this one rather than arming twice.
    const entry: Waiting = { closeAt, ending: false };
    waiting.set(session, entry);
    let marked: boolean;
    try {
        marked = await marks.mark(session, closeAt);
    } catch (cause) {
        if (waiting.get(session) === entry) {
            waiting.delete(session);
        }
        throw cause;
    }
    if (waiting.get(session) !== entry) {
        // Reopened (or killed) while the mark was on its way: the reopen's own unmark may have landed first.
        if (marked) {
            await marks.unmark(session).catch((cause: unknown) => deps.logger.warn({ err: cause, session }, "terminals: a reopened terminal's close mark could not be cleared"));
        }
        return closeAt;
    }
    if (!marked) {
        waiting.delete(session);
        return now();
    }
    arm(session, entry);
    return closeAt;
};

const reopenIn = async ({ marks, now, waiting, settle }: Books, session: string): Promise<boolean> => {
    const entry = waiting.get(session);
    if (entry !== undefined) {
        if (entry.ending) {
            return false;
        }
        entry.cancel?.();
        waiting.delete(session);
        settle(session, entry.closeAt);
        return marks.unmark(session);
    }
    // Not in this run's books: a close from before a restart that the boot has not noticed, still in its grace.
    const closeAt = await marks.markOf(session);
    if (closeAt === undefined || closeAt <= now()) {
        return false;
    }
    settle(session, closeAt);
    return marks.unmark(session);
};

const noticeIn = ({ waiting, settled, arm }: Books, found: ReadonlyMap<string, number>): void => {
    for (const [session, closeAt] of found) {
        if (waiting.has(session) || settled.get(session) === closeAt) {
            continue;
        }
        const entry: Waiting = { closeAt, ending: false };
        waiting.set(session, entry);
        arm(session, entry);
    }
};

const resumeIn = async (books: Books): Promise<void> => {
    const { deps, marks, waiting, expire } = books;
    let found: ReadonlyMap<string, number>;
    try {
        found = await marks.marked();
    } catch (cause) {
        deps.logger.warn({ err: cause }, "terminals: the closes waiting before the restart could not be read; the next listing finds them");
        return;
    }
    if (found.size === 0) {
        return;
    }
    deps.logger.info({ sessions: [...found.keys()] }, "terminals: closes waiting before the restart are taken up again");
    const isPanel = ([session]: readonly [string, number]): boolean => session.startsWith(PANEL_SESSION_PREFIX);
    noticeIn(books, new Map([...found].filter((close) => !isPanel(close))));
    await Promise.all(
        [...found].filter(isPanel).map(([session, closeAt]) => {
            const entry: Waiting = { closeAt, ending: false };
            waiting.set(session, entry);
            return expire(session, entry);
        }),
    );
};

export const createTerminalCloses = (deps: TerminalClosesDeps): TerminalCloses => {
    const books = createBooks(deps);
    const graceMs = deps.graceMs ?? CLOSE_GRACE_MS;
    return {
        close: (session) => closeIn(books, session, graceMs),
        reopen: (session) => reopenIn(books, session),
        forget: (session) => {
            const entry = books.waiting.get(session);
            if (entry !== undefined && !entry.ending) {
                entry.cancel?.();
                books.waiting.delete(session);
            }
        },
        notice: (found) => noticeIn(books, found),
        resume: () => resumeIn(books),
        pending: (session) => books.waiting.has(session),
    };
};
