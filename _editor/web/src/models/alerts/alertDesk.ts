import { type Alert, isOpenAlert, isSendingAlert } from "@intentic/sandbox-contract/schemas/alerts";

// What the alert card makes of the sandbox's alerts, as plain functions: which one stands
// in front, how much of its time is left, and what changed between two readings that the person should hear about.

/** Under this much of its time left the clock says so in the warning colour. */
const ALERT_LAST_PART = 0.2;

/** An alert this page sees for the first time rings only while it is this young: one met on opening the app has rung. */
const ALERT_NEWS_MS = 60_000;

/** With less than this left, typing asks for the sandbox's extra time (`hold`), so nothing is posted under the reader's hands. */
export const ALERT_HOLD_UNDER_MS = 90_000;

/** With less than this left the card counts seconds; above it, whole minutes. */
export const ALERT_SECONDS_UNDER_MS = 120_000;

/** The part of its time after which an untouched alert rings once more, as the devices are told again (alerts-store.ts). */
export const ALERT_RINGS_AGAIN_AFTER = 1 / 3;

/** Sent by a person, and it did not work: their words are still on the card. */
export const isFailedAlert = (alert: Pick<Alert, `state` | `outcome`>): boolean => alert.state === `answered` && alert.outcome?.ok === false;

/**
 * The one alert the card shows. One at a time: what still waits on a hand, the soonest to run out first (the daemon's own
 * order), then what is on its way, then what failed and nobody put away.
 */
export const frontAlert = (alerts: readonly Alert[], putAway: ReadonlySet<string>): Alert | undefined =>
    alerts.find(isOpenAlert) ?? alerts.find(isSendingAlert) ?? alerts.find((alert) => isFailedAlert(alert) && !putAway.has(alert.id));

/** Those whose time ran out and this person was never shown: what the sound they missed was about, the newest first. */
export const missedAlerts = (alerts: readonly Alert[], putAway: ReadonlySet<string>): readonly Alert[] =>
    alerts.filter((alert) => alert.missed === true && !putAway.has(alert.id));

export interface AlertClock {
    /** `12:07`, never below zero. */
    readonly text: string;
    readonly leftMs: number;
    /** How much of its time is left, 1 to 0. */
    readonly part: number;
    readonly late: boolean;
    readonly over: boolean;
}

export const alertClock = ({ raisedAt, expiresAt }: Pick<Alert, `raisedAt` | `expiresAt`>, now: number): AlertClock => {
    const left = Math.max(0, expiresAt - now);
    const seconds = Math.ceil(left / 1000);
    const part = Math.min(1, left / Math.max(1, expiresAt - raisedAt));
    return {
        text: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, `0`)}`,
        leftMs: left,
        part,
        late: part <= ALERT_LAST_PART,
        over: left === 0,
    };
};

export interface AlertNews {
    /** Open, never seen by this page, and young enough to interrupt for. */
    readonly raised: readonly Alert[];
    /** No longer open. */
    readonly ended: readonly Alert[];
    /** What came of one is now known. */
    readonly settled: readonly Alert[];
}

/** What moved between two readings; a page's first reading has nothing before it, so only a fresh alert is news in it. */
export const alertNews = (before: readonly Alert[] | undefined, after: readonly Alert[], now: number): AlertNews => {
    const known = new Map((before ?? []).map((alert) => [alert.id, alert] as const));
    return {
        raised: after.filter((alert) => isOpenAlert(alert) && !known.has(alert.id) && now - alert.raisedAt < ALERT_NEWS_MS),
        ended: after.filter((alert) => {
            const was = known.get(alert.id);
            return was !== undefined && isOpenAlert(was) && !isOpenAlert(alert);
        }),
        settled: after.filter((alert) => {
            const was = known.get(alert.id);
            return was !== undefined && was.outcome === undefined && alert.outcome !== undefined;
        }),
    };
};
