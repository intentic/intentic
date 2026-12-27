import { RESET_GRACE_MS } from "@intentic/sandbox-contract/models/plan-pools";
import { formatClock, formatDayMonthTime, formatElapsed, formatWeekdayTime } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { formatUntil } from "@intentic/ui/time";

// When the composer's next message goes, when not now: at an instant the reader chose, or once another agent's work
// has landed in the workspace. Picked from the send's own caret (ChatPane), where a pick is the send itself: the words
// go to the queue booked for it. Held on the composer only when it came back with words being edited (TurnClient's
// takenBack) or from a typed token (composerQuickPick), and then the send says when it goes and its press books it. Where the message waits after
// that is the conversation's queue, the daemon's, which every window draws as scheduled and where it can be sent
// sooner, re-timed, or taken back into the composer to be edited, each booked message on its own time (bookings.ts). Pure and value-typed;
// the clock is always handed in.

// `turn` on an agent to wait for waits for that agent's turn to end with work to look at, not for its work to land: what a
// code review or a test pass booked on work still being made goes after (freshSession.ts canScheduleFresh).
// `reopen` on an instant says it is the minute after a spent allowance's reopen (resetChoices.ts), so it is booked as the
// wait it is rather than as an appointment.
export type SendLater = { readonly kind: `at`; readonly at: number; readonly reopen?: true } | { readonly kind: `after`; readonly conversationId: string; readonly turn?: true };

/**
 * The wire's spelling of a pick: what `agent.run` and `agent.queueSchedule` take beside the words. `sendAtReopen` says the
 * instant is a spent allowance's reopen rather than a time the reader chose, which the queue keeps (`reopenOf`).
 */
export type TurnBooking =
    | { readonly sendAt: number; readonly sendAfter?: undefined; readonly sendAtReopen?: true; readonly sendAfterTurn?: undefined }
    | { readonly sendAfter: string; readonly sendAt?: undefined; readonly sendAtReopen?: undefined; readonly sendAfterTurn?: true };

/** A booking for a spent allowance's reopen at `at` (ms): what every press that waits out an allowance books. */
export const reopenBooking = (at: number): TurnBooking => ({ sendAt: at, sendAtReopen: true });

/** Whether a pick waits out a spent allowance: whoever books it sets the chat's limit answer to send again too. */
export const picksReopen = (later: SendLater | undefined): boolean => later?.kind === `at` && later.reopen === true;

export const bookingOf = (later: SendLater): TurnBooking => {
    if (later.kind === `at`) {
        // The sandbox adds the grace after a reopen itself, so the message goes at the instant the pick named.
        return later.reopen === true ? reopenBooking(later.at - RESET_GRACE_MS) : { sendAt: later.at };
    }
    return later.turn === true ? { sendAfter: later.conversationId, sendAfterTurn: true } : { sendAfter: later.conversationId };
};

/**
 * The pick a queue's own `scheduled` reads as; undefined for any other hold. Every message's booking on a sandbox that
 * books the whole queue, the soonest one's on a sandbox that books each message (bookings.ts reads which).
 */
export const laterOfQueue = (queue: { readonly paused?: string | undefined; readonly until?: number | undefined; readonly after?: string | undefined } | undefined): SendLater | undefined => {
    if (queue?.paused !== `scheduled`) {
        return undefined;
    }
    if (queue.after !== undefined) {
        return { kind: `after`, conversationId: queue.after };
    }
    return queue.until === undefined ? undefined : { kind: `at`, at: queue.until };
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// The farthest a time may be picked. The sandbox keeps a booking up to a month (turn-admission.ts); a day short of it
// keeps a time picked at the edge from being clamped behind the reader's back.
export const LATEST_SEND_MS = 30 * DAY;

// The nearest a picked time may be: closer than this it is "now" with extra steps, and Send already says that.
export const SOONEST_SEND_MS = MINUTE;

/** Whether an instant can be booked against `now`: ahead of it, and no further than the sandbox keeps a booking. */
export const bookable = (at: number, now: number): boolean => at - now >= SOONEST_SEND_MS && at - now <= LATEST_SEND_MS;

/** One quick time: its name, and the instant it means right now. */
export interface TimeChoice {
    readonly key: `hour` | `hours` | `tonight` | `morning` | `monday`;
    readonly label: string;
    readonly at: number;
}

// The next whole minute, so "in an hour" reads 15:41 rather than a time with seconds nobody asked for.
const wholeMinute = (at: number): number => Math.ceil(at / MINUTE) * MINUTE;

// `hour`:00 on the day `days` after now's, on the reader's own clock.
const clockOn = (now: number, days: number, hour: number): number => {
    const day = new Date(now);
    day.setDate(day.getDate() + days);
    day.setHours(hour, 0, 0, 0);
    return day.getTime();
};

// Where "tonight" stops being worth its own row: closer than the three hours the row above it already offers.
const TONIGHT_HOUR = 22;
const MORNING_HOUR = 9;
const FRIDAY = 5;
const SATURDAY = 6;

/**
 * The quick times, in the order they read: an hour or three out for later today, tonight for a run while nobody works,
 * tomorrow morning for first thing, and Monday morning from a Friday or a Saturday, for after the weekend (a Sunday's
 * tomorrow already is). Each is computed against `now` on the reader's own clock.
 */
export const timeChoices = (now: number): readonly TimeChoice[] => {
    const choices: TimeChoice[] = [
        { key: `hour`, label: t(`chat.sendLater.inAnHour`), at: wholeMinute(now + HOUR) },
        { key: `hours`, label: t(`chat.sendLater.inThreeHours`), at: wholeMinute(now + 3 * HOUR) },
    ];
    const tonight = clockOn(now, 0, TONIGHT_HOUR);
    if (tonight - now > 3 * HOUR) {
        choices.push({ key: `tonight`, label: t(`chat.sendLater.tonight`), at: tonight });
    }
    choices.push({ key: `morning`, label: t(`chat.sendLater.tomorrowMorning`), at: clockOn(now, 1, MORNING_HOUR) });
    const weekday = new Date(now).getDay();
    if (weekday === FRIDAY || weekday === SATURDAY) {
        choices.push({ key: `monday`, label: t(`chat.sendLater.mondayMorning`), at: clockOn(now, weekday === FRIDAY ? 3 : 2, MORNING_HOUR) });
    }
    return choices;
};

// How many hours stand on one row of the grid, and the fewest it offers: half a day. A minute off the hour is typed over
// them, an allowance's reset has a row of its own (resetChoices.ts), and a later day is the panel's other view
// (LaterTimePicker).
const HOURS_PER_ROW = 6;
const HOUR_CHOICES = 12;

/**
 * The whole hours the send menu offers, one press each, the night ones included: the next one still a minute ahead, then
 * each one after it, on the reader's own clock (summer time moves the instants, never the labels). Half a day of them,
 * and on until the last day's last row is full, which from an evening reaches the morning the reader is back at. `from`
 * starts them later than now: a turn waiting out an allowance has no use for an hour before its reset, which would only
 * refuse it again.
 */
export const hourChoices = (now: number, from: number = now): readonly number[] => {
    const cursor = new Date(Math.max(now, from));
    cursor.setMinutes(0, 0, 0);
    cursor.setHours(cursor.getHours() + 1);
    if (!bookable(cursor.getTime(), now)) {
        cursor.setHours(cursor.getHours() + 1);
    }
    const hours: number[] = [];
    let onItsDay = 0;
    while (bookable(cursor.getTime(), now) && (hours.length < HOUR_CHOICES || onItsDay % HOURS_PER_ROW !== 0)) {
        onItsDay = cursor.getHours() === 0 ? 1 : onItsDay + 1;
        hours.push(cursor.getTime());
        cursor.setHours(cursor.getHours() + 1);
    }
    return hours;
};

/** A booked instant in the few characters a button has: the clock on its own day, the weekday beside it within the week, else the date. */
export const bookedClock = (at: number, now: number): string => {
    if (new Date(at).toDateString() === new Date(now).toDateString()) {
        return formatClock(at);
    }
    return at - now < 7 * DAY ? formatWeekdayTime(at) : formatDayMonthTime(at);
};

/** How long until an instant, to the minute, in its two largest units: "45m", "2h 15m", "2d 12h". */
export const waitText = (at: number, now: number): string => formatElapsed(Math.max(1, Math.round((at - now) / MINUTE)) * 60);

/**
 * A pick as the pill, the hint and the held message say it: the time it goes (the kit's `formatUntil`, "22:00 today",
 * "09:00 tomorrow", then the weekday or the date: a booked time is an appointment, read the way a calendar reads it), or after which agent's work lands, that
 * agent named by its card's title (`titleOf`), or as another agent when no card names it any more.
 */
export const laterLabel = (later: SendLater, now: number, titleOf: (conversationId: string) => string | undefined): string => {
    if (later.kind === `at`) {
        return formatUntil(later.at, now);
    }
    const title = titleOf(later.conversationId) ?? t(`chat.sendLater.anotherAgent`);
    return later.turn === true ? t(`chat.sendLater.afterTurn`, { title }) : t(`chat.sendLater.afterLands`, { title });
};
