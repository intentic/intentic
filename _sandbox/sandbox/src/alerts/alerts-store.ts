import { randomUUID } from "node:crypto";
import { type Alert, type AlertAnswer, type AlertOutcome, type AlertRaise, type AlertsList, isOpenAlert, isSendingAlert } from "@intentic/sandbox-contract/schemas/alerts";
import { opt } from "../opt.js";

// WHAT NEEDS A HAND IN THE NEXT FEW MINUTES, in memory. Nothing here is worth keeping past
// a restart: an alert stands for minutes, and whoever raised it is a turn the restart ended too. Its clock is the
// daemon's, so an answer and the lapse can never both win: the first to reach the store decides, and the other is told.

/** How long an alert that ended is still listed, so the card that held it can say what came of it. */
export const ALERT_KEPT_MS = 10 * 60_000;

/** How long one whose time ran out stands for whoever has not been shown that, and how many do: the newest. */
export const ALERT_MISSED_MS = 24 * 60 * 60_000;
export const ALERTS_MISSED_MOST = 10;

/** Open at once. Past it a raise is refused: a stack of interruptions is a list, and lists have their own pages. */
export const ALERTS_OPEN_MOST = 3;

/** How long whoever raised an answered alert has to say what came of it, before the card stops saying "sending". */
export const ALERT_CARRIED_OUT_MS = 5 * 60_000;

/** What somebody still writing is given when less than this is left, once an alert. */
export const ALERT_HOLD_MS = 2 * 60_000;

/** The part of its time an alert may stand unanswered before the devices are told although someone is at a screen. */
const NUDGE_AFTER = 1 / 3;

export type AlertRefusalReason =
    /** No alert under that id: never raised here, or raised before a restart. */
    | "missing"
    /** It lapsed, was skipped, answered or withdrawn first. */
    | "over"
    /** ALERTS_OPEN_MOST already stand. */
    | "full"
    /** The words are longer than their destination takes. */
    | "long";

export class AlertRefused extends Error {
    constructor(
        readonly reason: AlertRefusalReason,
        message: string,
    ) {
        super(message);
        this.name = "AlertRefused";
    }
}

interface AlertStoreDeps {
    readonly now?: () => number;
    /** An alert was raised, answered, ended or got its outcome. */
    readonly changed: () => void;
    readonly raised: (alert: Alert) => void;
    /** A third of its time went by and it is still open. */
    readonly nudged: (alert: Alert) => void;
    /** It stopped waiting on anybody. */
    readonly ended: (alert: Alert) => void;
    /** Arms the one timer; answers its disarm. A suite hands its own clock's. */
    readonly wake?: (afterMs: number, run: () => void) => () => void;
}

type Outcome = Omit<AlertOutcome, "at">;
export type DeliverAnswer = (text: string) => Promise<Outcome>;

export interface AlertStore {
    readonly raise: (input: AlertRaise, conversationId: string | undefined, deliver?: DeliverAnswer) => Alert;
    readonly get: (id: string) => Alert | undefined;
    /** As `by` reads them: which ran out without their being shown it is each person's own. */
    readonly list: (by?: string) => AlertsList;
    /** The decision and any direct delivery receipt, or the current state at timeout or cancellation. */
    readonly wait: (id: string, ms: number, signal: AbortSignal) => Promise<Alert>;
    readonly answer: (id: string, answer: AlertAnswer, by: string | undefined) => Alert;
    /** What came of it; on one still open, that it is over. */
    readonly done: (id: string, outcome: Outcome) => Alert;
    /** Disarms the timer: for a suite's end, and a daemon closing. */
    readonly close: () => void;
}

interface Held {
    alert: Alert;
    deliver: DeliverAnswer | undefined;
    /** When the devices are told a second time; gone once they were, or once it ended. */
    nudgeAt: number | undefined;
    /** When it stopped being open. */
    endedAt: number | undefined;
    /** Somebody writing was given their extra time. */
    extended: boolean;
    /** Who was shown that its time ran out. */
    readonly seenBy: Set<string | undefined>;
}

const OVER: Readonly<Record<Exclude<Alert["state"], "open">, string>> = {
    answered: "It was already answered.",
    skipped: "It was already skipped.",
    lapsed: "Its time ran out.",
    withdrawn: "It was withdrawn.",
};

const defaultWake = (afterMs: number, run: () => void): (() => void) => {
    // allow(product-polling): one timer for the soonest nudge, lapse or forgetting, armed only while an alert has one
    const timer = setTimeout(run, afterMs);
    timer.unref();
    return () => clearTimeout(timer);
};

// The moment a held alert next changes by itself.
const nextAt = ({ alert, nudgeAt, endedAt }: Held): number => {
    if (isOpenAlert(alert)) {
        return Math.min(alert.expiresAt, nudgeAt ?? alert.expiresAt);
    }
    const ended = endedAt ?? alert.expiresAt;
    return ended + (isSendingAlert(alert) ? ALERT_CARRIED_OUT_MS : alert.state === "lapsed" ? ALERT_MISSED_MS : ALERT_KEPT_MS);
};

// Whether it ended so lately that what came of it is still news to everyone.
const justEnded = ({ alert, endedAt }: Held, at: number): boolean => (endedAt ?? alert.expiresAt) + ALERT_KEPT_MS > at;

// One alert as `by` is told it, or nothing where it is over for them.
const toldTo = (entry: Held, by: string | undefined, at: number): readonly Alert[] => {
    const { alert, seenBy } = entry;
    if (alert.state !== "lapsed") {
        return [alert];
    }
    return seenBy.has(by) ? (justEnded(entry, at) ? [alert] : []) : [{ ...alert, missed: true }];
};

const byUrgency = (left: Alert, right: Alert): number =>
    Number(isOpenAlert(right)) - Number(isOpenAlert(left)) || (isOpenAlert(left) ? left.expiresAt - right.expiresAt : right.raisedAt - left.raisedAt);

const heldFrom = ({ minutes, ...said }: AlertRaise, conversationId: string | undefined, at: number, deliver: DeliverAnswer | undefined): Held => {
    const lasts = Math.round(minutes * 60_000);
    return {
        alert: { ...said, id: `alert_${randomUUID().slice(0, 8)}`, ...opt("conversationId", conversationId), state: "open", raisedAt: at, expiresAt: at + lasts },
        deliver,
        nudgeAt: at + Math.round(lasts * NUDGE_AFTER),
        endedAt: undefined,
        extended: false,
        seenBy: new Set(),
    };
};

// Whoever holds a call open for an alert, let go the moment it ends, their time is up or they hang up.
const createWaiters = () => {
    const waiting = new Map<string, Set<() => void>>();
    return {
        hold: (id: string, ms: number, signal: AbortSignal): Promise<void> =>
            new Promise((resolve) => {
                const heard = waiting.get(id) ?? new Set<() => void>();
                const finish = (): void => {
                    clearTimeout(timer);
                    signal.removeEventListener("abort", finish);
                    heard.delete(finish);
                    resolve();
                };
                const timer = setTimeout(finish, ms);
                signal.addEventListener("abort", finish, { once: true });
                waiting.set(id, heard.add(finish));
            }),
        release: (id: string): void => {
            const heard = waiting.get(id);
            waiting.delete(id);
            for (const finish of heard ?? []) {
                finish();
            }
        },
    };
};

// The held alerts and the one timer that moves them on: what ends one, by a person or by the clock, passes here.
const createClock = ({ now, changed, nudged, ended, wake = defaultWake }: AlertStoreDeps & { readonly now: () => number }) => {
    const held = new Map<string, Held>();
    const waiters = createWaiters();
    let disarm: (() => void) | undefined;

    const end = (entry: Held, state: Exclude<Alert["state"], "open">, more: Pick<Partial<Alert>, "answer" | "outcome"> = {}): void => {
        entry.alert = { ...entry.alert, state, ...more };
        entry.nudgeAt = undefined;
        entry.endedAt = now();
        ended(entry.alert);
        // A direct sender owns the reply. Its waiter gets the receipt, never an instruction to send it again.
        if (state !== "answered" || entry.deliver === undefined) {
            waiters.release(entry.alert.id);
        }
        entry.deliver = undefined;
    };

    // What an entry due by `at` turns into; whether that shows on the list.
    const moveOn = (entry: Held, at: number): boolean => {
        if (isOpenAlert(entry.alert) && entry.alert.expiresAt <= at) {
            end(entry, "lapsed");
            return true;
        }
        if (entry.nudgeAt !== undefined && entry.nudgeAt <= at) {
            entry.nudgeAt = undefined;
            nudged(entry.alert);
            return false;
        }
        if (isOpenAlert(entry.alert) || nextAt(entry) > at) {
            return false;
        }
        if (isSendingAlert(entry.alert)) {
            entry.alert = { ...entry.alert, outcome: { ok: false, words: "Nobody said whether it was sent", at } };
            waiters.release(entry.alert.id);
        } else {
            held.delete(entry.alert.id);
        }
        return true;
    };

    // Everything due by now, then the timer for what is due next. Run before every answer too, so a clock the timer is
    // late for is still the one that decides.
    const settle = (): void => {
        const at = now();
        let moved = false;
        for (const entry of held.values()) {
            moved = moveOn(entry, at) || moved;
        }
        // A night of alerts nobody was there for is a few rows to read, not all of them.
        const missed = [...held.values()].filter((entry) => entry.alert.state === "lapsed" && !justEnded(entry, at));
        for (const { alert } of missed.slice(0, Math.max(0, missed.length - ALERTS_MISSED_MOST))) {
            held.delete(alert.id);
            moved = true;
        }
        disarm?.();
        const soonest = Math.min(...[...held.values()].map(nextAt));
        disarm = Number.isFinite(soonest) ? wake(Math.max(0, soonest - at), settle) : undefined;
        if (moved) {
            changed();
        }
    };

    const entryOf = (id: string): Held => {
        settle();
        const entry = held.get(id);
        if (entry === undefined) {
            throw new AlertRefused("missing", `No alert is named "${id}" here: it ended a while ago, or the sandbox restarted since.`);
        }
        return entry;
    };
    const close = (): void => {
        disarm?.();
        disarm = undefined;
    };

    return { held, waiters, end, settle, entryOf, close };
};

export const createAlertStore = (deps: AlertStoreDeps): AlertStore => {
    const { now = Date.now, changed, raised } = deps;
    const { held, waiters, end, settle, entryOf, close } = createClock({ ...deps, now });

    const record = (entry: Held, outcome: Outcome): Alert => {
        const said = { ...outcome, at: now() };
        if (isOpenAlert(entry.alert)) {
            end(entry, "withdrawn", { outcome: said });
        } else {
            entry.alert = { ...entry.alert, outcome: said };
            entry.endedAt = said.at;
            waiters.release(entry.alert.id);
        }
        changed();
        settle();
        return entry.alert;
    };

    const send = async (entry: Held, deliver: DeliverAnswer, text: string): Promise<void> => {
        let outcome: Outcome;
        try {
            outcome = await deliver(text);
        } catch {
            outcome = { ok: false, words: "Could not confirm the reply. Check the thread before trying again." };
        }
        if (isSendingAlert(entry.alert)) {
            record(entry, outcome);
        }
    };

    return {
        raise: (input, conversationId, deliver) => {
            if ((input.delivery === undefined) !== (deliver === undefined)) {
                throw new Error("A direct alert needs exactly one prepared sender.");
            }
            settle();
            const open = [...held.values()].filter((entry) => isOpenAlert(entry.alert)).length;
            if (open >= ALERTS_OPEN_MOST) {
                throw new AlertRefused("full", `${open} alerts already stand, which is as many as a person is interrupted with at once. Let this one go.`);
            }
            const entry = heldFrom(input, conversationId, now(), deliver);
            const { alert } = entry;
            held.set(alert.id, entry);
            raised(alert);
            changed();
            settle();
            return alert;
        },
        get: (id) => held.get(id)?.alert,
        list: (by) => {
            settle();
            const at = now();
            return { alerts: [...held.values()].flatMap((entry) => toldTo(entry, by, at)).toSorted(byUrgency), now: at };
        },
        wait: async (id, ms, signal) => {
            const entry = entryOf(id);
            const pending = entry.alert.delivery !== undefined && isSendingAlert(entry.alert);
            if ((isOpenAlert(entry.alert) || pending) && ms > 0 && !signal.aborted) {
                await waiters.hold(id, ms, signal);
            }
            return entry.alert;
        },
        answer: (id, answer, by) => {
            const entry = entryOf(id);
            if (answer.kind === "seen") {
                if (entry.alert.state === "lapsed" && !entry.seenBy.has(by)) {
                    entry.seenBy.add(by);
                    changed();
                }
                return entry.alert;
            }
            if (entry.alert.state !== "open") {
                throw new AlertRefused("over", OVER[entry.alert.state]);
            }
            if (answer.kind === "hold") {
                // Whoever is writing knows about it: the devices need no second telling either.
                entry.nudgeAt = undefined;
                if (!entry.extended) {
                    entry.extended = true;
                    entry.alert = { ...entry.alert, expiresAt: Math.max(entry.alert.expiresAt, now() + ALERT_HOLD_MS) };
                }
            } else if (answer.kind === "skip") {
                end(entry, "skipped");
            } else {
                const { limit } = entry.alert;
                if (limit !== undefined && answer.text.length > limit) {
                    throw new AlertRefused("long", `That is ${answer.text.length} characters, and at most ${limit} can be sent.`);
                }
                const { deliver } = entry;
                end(entry, "answered", { answer: { ...opt("choice", answer.choice), text: answer.text, ...opt("by", by), at: now() } });
                if (deliver !== undefined) {
                    void send(entry, deliver, answer.text);
                }
            }
            changed();
            settle();
            return entry.alert;
        },
        done: (id, outcome) => {
            const entry = entryOf(id);
            if (entry.alert.state === "answered" && entry.alert.delivery !== undefined) {
                throw new AlertRefused("over", "The sandbox reports this reply's outcome directly.");
            }
            return record(entry, outcome);
        },
        close,
    };
};
