// How long a window runs, and the token a narrow column names it by. The reader that parsed the provider's answer
// states the length where the answer says it (`periodSeconds`), and that statement is the only one any judgement reads.
// Words name a length in two places only: a reader whose provider answers with a word rather than a figure (Google's
// `window: "weekly"`), as it files the window, and the converter of readings from before allowance groups
// (allowances/flat-readings.ts). Until 2026-12-17 a window filed with no statement had its length read off its key and name on
// every judgement, and a reader with nothing to state was made to state a week (Google's per-model view): a Gemini
// allowance renewing every five hours was drawn as a week.

export interface WindowPeriod {
    readonly seconds: number;
    // The token a narrow column names this window by, e.g. "5h", "wk".
    readonly short: string;
}

const MINUTE_SECONDS = 60;
const HOUR_SECONDS = 3_600;
const DAY_SECONDS = 86_400;
// A month as the plans sell it: ChatGPT states its monthly window as 30 days, and a calendar month runs 28 to 31.
const MONTH_DAYS = { least: 28, most: 31 } as const;

/** Kind and label as space-padded lowercase words, underscores split, so `\b` matches across both spellings. */
export const periodWords = (pool: { readonly kind: string; readonly label?: string | undefined }): string =>
    ` ${`${pool.kind} ${pool.label ?? ""}`
        .toLowerCase()
        .replaceAll(/[^a-z0-9]+/gu, " ")
        .trim()} `;

// A count the words spell out, e.g. the 3 in "3 days".
const counted = (words: string, pattern: RegExp): number | undefined => {
    const found = pattern.exec(words)?.[1];
    return found === undefined ? undefined : Number(found);
};

// Day-scale and longer, where the named periods outrank a bare count: "7 days" is the week every plan sells, not a
// seven-day span of its own.
const dayPeriod = (words: string, days: number | undefined): WindowPeriod | undefined => {
    if (days === 7 || /\bseven days?\b|\bweek(ly|s)?\b/u.test(words)) {
        return { seconds: 7 * DAY_SECONDS, short: "wk" };
    }
    if (/\bmonth(ly|s)?\b/u.test(words)) {
        return { seconds: 30 * DAY_SECONDS, short: "mo" };
    }
    if (days === 1 || /\bdaily\b/u.test(words)) {
        return { seconds: DAY_SECONDS, short: "24h" };
    }
    return days === undefined ? undefined : { seconds: days * DAY_SECONDS, short: `${days}d` };
};

/**
 * Window length the words of a key and a name spell out; undefined where they name none. What a reader with a word for
 * the period and no figure states (Google's bucket `window: "weekly"`), and what a pre-group reading's pool is read by.
 */
export const namedPeriod = (pool: { readonly kind: string; readonly label?: string | undefined }): WindowPeriod | undefined => {
    const words = periodWords(pool);
    const hours = counted(words, /\b(\d+)(?:\s+hours?|h)\b/u);
    // Hours first: a pool named both ("5 hours, weekly cap") runs on the shorter clock.
    if (hours !== undefined || /\bfive hours?\b/u.test(words)) {
        const span = hours ?? 5;
        return { seconds: span * HOUR_SECONDS, short: `${span}h` };
    }
    const day = dayPeriod(words, counted(words, /\b(\d+) days?\b/u));
    if (day !== undefined) {
        return day;
    }
    const minutes = counted(words, /\b(\d+) minutes?\b/u);
    return minutes === undefined ? undefined : { seconds: minutes * MINUTE_SECONDS, short: `${minutes}m` };
};

// A stated length, named as the words would name it: the week, a day as "24h", a month, else whole days, hours or
// minutes, and seconds only for a length none of those divides.
export const statedPeriod = (seconds: number): WindowPeriod => {
    const days = seconds / DAY_SECONDS;
    if (Number.isInteger(days)) {
        if (days === 7) {
            return { seconds, short: "wk" };
        }
        if (days === 1) {
            return { seconds, short: "24h" };
        }
        return { seconds, short: days >= MONTH_DAYS.least && days <= MONTH_DAYS.most ? "mo" : `${days}d` };
    }
    if (Number.isInteger(seconds / HOUR_SECONDS)) {
        return { seconds, short: `${seconds / HOUR_SECONDS}h` };
    }
    return { seconds, short: Number.isInteger(seconds / MINUTE_SECONDS) ? `${seconds / MINUTE_SECONDS}m` : `${seconds}s` };
};

/**
 * Window length behind a window: the one its reader stated (`periodSeconds`), named as a narrow column names it;
 * undefined where nothing stated one. Never read off words here: a reader with only words to go by (Google's
 * `window: "weekly"`) reads them as it files the window (namedPeriod), and a window none states the length of is one
 * whose length is unknown.
 */
export const windowPeriod = (window: { readonly periodSeconds?: number | undefined }): WindowPeriod | undefined =>
    window.periodSeconds !== undefined && window.periodSeconds > 0 ? statedPeriod(window.periodSeconds) : undefined;
