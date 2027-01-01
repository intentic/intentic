/// <reference lib="es2025.intl" />
import { ref } from "vue";

// Both byte readouts share the compact rounding and the reader's number format; only their unit symbols differ.
const formatByteSize = (bytes: number | undefined, units: readonly string[]): string => {
    if (bytes === undefined) {
        return ``;
    }
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    let value = bytes / 1024;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit++;
    }
    return `${value < 10 ? formatFixed(value, 1) : formatFixed(Math.round(value), 0)} ${units[unit]}`;
};

// Legacy file-info readout. Keep existing callers unchanged while resource readings use explicit binary units.
export const formatBytes = (bytes: number | undefined): string => formatByteSize(bytes, [`KB`, `MB`, `GB`, `TB`]);

// Resource counters are bytes scaled by 1024: GiB, not decimal GB. Empty when the reading is unknown.
export const formatBinaryBytes = (bytes: number | undefined): string => formatByteSize(bytes, [`KiB`, `MiB`, `GiB`, `TiB`]);

// A span of playable seconds as a clock, hours omitted under an hour ("0:14", "3:07:22"). Infinity or NaN render
// `--:--` rather than "0:00": a container that hasn't reported its length yet is not a zero-length one.
export const formatDuration = (seconds: number): string => {
    if (!Number.isFinite(seconds) || seconds < 0) {
        return `--:--`;
    }
    const whole = Math.floor(seconds);
    const pad = (value: number): string => String(value).padStart(2, `0`);
    const hours = Math.floor(whole / 3600);
    return hours > 0 ? `${hours}:${pad(Math.floor((whole % 3600) / 60))}:${pad(whole % 60)}` : `${Math.floor(whole / 60)}:${pad(whole % 60)}`;
};

// Two-letter monogram, the fallback after a picture, logo or glyph. Splits on the separators a name, email or repo
// uses ("John Doe"→JD); one word keeps its first two letters; empty input gives `undefined`. Only letters
// and numbers are initials ("Loom & Co"→LC): half of an emoji in a name is a broken character.
export const initialsOf = (name: string): string | undefined => {
    const words = name
        .split(/[\s._@-]+/)
        .map((word) => word.replace(/[^\p{L}\p{N}\p{M}]+/gu, ``))
        .filter((word) => word !== ``);
    const [first, second] = words;
    if (first === undefined) {
        return undefined;
    }
    return (second === undefined ? first.slice(0, 2) : `${first[0]}${second[0]}`).toUpperCase();
};

// Absolute dates always spell the month ("Jul 28, 2026"), never the ambiguous numeric default, and the 24-hour
// clock is the house style in every language — `hour12` stays pinned, since that is a design choice and not
// something a locale gets to answer. The timezone stays the viewer's own. Everything else follows the language the
// app is in: `setFormatLocale` below is called by the i18n layer, in the same tick the visible language changes.
const DATE_STYLES = {
    date: { year: `numeric`, month: `short`, day: `numeric` },
    // Spelled-out month, for the few places a date is a sentence rather than a column ("renews on October 1, 2026").
    dateLong: { year: `numeric`, month: `long`, day: `numeric` },
    dayMonth: { month: `short`, day: `numeric` },
    // A month on its own, for a heading over what happened in it: "August".
    month: { month: `long` },
    // A month with its year, over a date grid that pages through months: "October 2026".
    monthYear: { month: `long`, year: `numeric` },
    // A month's short name, where a calendar's grid crosses into it: "Nov".
    monthShort: { month: `short` },
    // A weekday's short name, over a calendar's column: "Tue".
    weekday: { weekday: `short` },
    // The day of the month alone: "14".
    monthDay: { day: `numeric` },
    // A weekday's full name, over the rows one day holds: "Tuesday".
    weekdayLong: { weekday: `long` },
    // A day said whole, for a calendar day's accessible name: "Tuesday, October 14".
    dayLong: { weekday: `long`, month: `long`, day: `numeric` },
    // A day with everything said, under a clock: "Tuesday, October 14, 2026".
    dayFull: { weekday: `long`, year: `numeric`, month: `long`, day: `numeric` },
    // A day in short, where its month matters: "Tue, Oct 14".
    weekdayDayMonth: { weekday: `short`, month: `short`, day: `numeric` },
    dateTime: { year: `numeric`, month: `short`, day: `numeric`, hour: `2-digit`, minute: `2-digit`, hour12: false },
    timestamp: { year: `numeric`, month: `short`, day: `numeric`, hour: `2-digit`, minute: `2-digit`, second: `2-digit`, hour12: false },
    time: { hour: `2-digit`, minute: `2-digit`, second: `2-digit`, hour12: false },
    clock: { hour: `2-digit`, minute: `2-digit`, hour12: false },
    weekdayTime: { weekday: `short`, hour: `2-digit`, minute: `2-digit`, hour12: false },
    dayMonthTime: { month: `short`, day: `numeric`, hour: `2-digit`, minute: `2-digit`, hour12: false },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;

type DateStyle = keyof typeof DATE_STYLES;

// A REF, NOT A PLAIN VARIABLE, and that is the whole reason a language change reaches the dates already on screen.
// Every formatter below reads it on every call, so a render that formats a date takes a dependency on the language
// and re-runs when it moves. As a plain variable this changed what the NEXT call returned and told Vue nothing: the
// words swapped (vue-i18n's `t` reads a ref of its own) while every date, clock and byte count beside them stayed in
// the language before, until something unrelated happened to re-render it.
const formatLocale = ref(`en`);

// Built on first use and kept, since constructing an Intl formatter is expensive and these run per row; cleared
// wholesale when the language changes, which happens at most once per reader per session.
const dateFormats = new Map<string, Intl.DateTimeFormat>();
const relativeFormats = new Map<Intl.RelativeTimeFormatNumeric, Intl.RelativeTimeFormat>();
const numberFormats = new Map<number, Intl.NumberFormat>();
const percentFormats = new Map<number, Intl.NumberFormat>();
// Every other number shape, keyed by what it is for: counts, compact counts, money, the units of a span of time.
const shapedFormats = new Map<string, Intl.NumberFormat>();
let durationFormat: Intl.DurationFormat | undefined;
// Spans of time as already said, by their amounts: a duration format takes 15µs where the others take a third of one, and
// every running card and row says its span again each second and at each redraw. Emptied once it holds SPANS_KEPT.
const spans = new Map<string, string>();
const SPANS_KEPT = 2_000;
const listFormats = new Map<Intl.ListFormatType, Intl.ListFormat>();

// Half of Europe writes "1,4 MB". A decimal point is a language's answer, not a constant, so every number this
// module prints with a fraction goes through here.
// EVERY ONE OF THESE READS `.value` BEFORE THE CACHE, never only on a miss: the read is what the calling render
// subscribes to, and a cache hit that skipped it would leave that render tracking nothing.
export const formatFixed = (value: number, digits: number): string => {
    const locale = formatLocale.value;
    let format = numberFormats.get(digits);
    if (format === undefined) {
        format = new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
        numberFormats.set(digits, format);
    }
    return format.format(value);
};

const shapedFormat = (key: string, options: Intl.NumberFormatOptions): Intl.NumberFormat => {
    const locale = formatLocale.value;
    let format = shapedFormats.get(key);
    if (format === undefined) {
        format = new Intl.NumberFormat(locale, options);
        shapedFormats.set(key, format);
    }
    return format;
};

// The zone the date formats were built in, by its offset now. An Intl formatter keeps the zone it was built with, while
// the machine's can change under a page that stays open for weeks: Intentic OS's System settings, a laptop carried across
// a border. Two zones with one offset tell the same time, so nothing is missed, and a summer-time change only builds anew.
let zoneOffset = new Date().getTimezoneOffset();
const followZone = (): void => {
    const now = new Date().getTimezoneOffset();
    if (now !== zoneOffset) {
        zoneOffset = now;
        dateFormats.clear();
    }
};

// In the machine's zone unless one is named, by its tz database name.
const dateFormat = (style: DateStyle, timeZone?: string): Intl.DateTimeFormat => {
    const locale = formatLocale.value;
    followZone();
    const key = timeZone === undefined ? style : `${style} ${timeZone}`;
    const had = dateFormats.get(key);
    if (had !== undefined) {
        return had;
    }
    const built = new Intl.DateTimeFormat(locale, { ...DATE_STYLES[style], timeZone });
    dateFormats.set(key, built);
    return built;
};

const relativeFormat = (numeric: Intl.RelativeTimeFormatNumeric): Intl.RelativeTimeFormat => {
    const locale = formatLocale.value;
    const had = relativeFormats.get(numeric);
    if (had !== undefined) {
        return had;
    }
    // `narrow` is what keeps these chip-width ("5m ago", "vor 3 Std.", "2 dni temu") rather than sentence-width;
    // French is the one language whose narrow form CLDR spells as a signed number ("-5 min"), which reads fine in
    // a timestamp column and is not worth a per-language exception to avoid.
    const built = new Intl.RelativeTimeFormat(locale, { style: `narrow`, numeric });
    relativeFormats.set(numeric, built);
    return built;
};

/**
 * Points every formatter in this module at a language. Called only by the i18n layer — app code changes the
 * language through `setLocale`, which drives this so dates and text can never be in two different languages.
 *
 * Caches are dropped BEFORE the ref moves: the assignment is what wakes every render that formats something, and
 * a render woken while the old formatters were still cached would redraw the new language's date in the old one.
 */
export const setFormatLocale = (tag: string): void => {
    if (tag === formatLocale.value) {
        return;
    }
    dateFormats.clear();
    relativeFormats.clear();
    numberFormats.clear();
    percentFormats.clear();
    shapedFormats.clear();
    listFormats.clear();
    durationFormat = undefined;
    spans.clear();
    formatLocale.value = tag;
};

// A percentage given as 0–100 (or past it: a process busy on four cores is 400): one decimal under ten, whole above,
// unless the caller fixes the digits (a glanceable figure says "0%", its hover the "0.4%"), and the sign where the
// language writes it ("37 %" in French and German).
export const formatPercent = (percent: number, digits = Math.abs(percent) < 10 ? 1 : 0): string => {
    const locale = formatLocale.value;
    let format = percentFormats.get(digits);
    if (format === undefined) {
        format = new Intl.NumberFormat(locale, { style: `percent`, minimumFractionDigits: digits, maximumFractionDigits: digits });
        percentFormats.set(digits, format);
    }
    return format.format(percent / 100);
};

/** A calendar day on its own: "Jul 28, 2026". */
export const formatDate = (at: number): string => dateFormat(`date`).format(at);

/**
 * A calendar day written out: "July 28, 2026". For prose — "renews on", "ends on" — where an abbreviated month reads
 * as a table cell. TAKES AN INSTANT, like every formatter here: a `YYYY-MM-DD` handed to `new Date()` is UTC midnight,
 * which renders as the previous day for every reader behind UTC.
 */
export const formatDateLong = (at: number | string): string => dateFormat(`dateLong`).format(new Date(at));

/** A month's own name, the year left to context: "August". For a heading over the things dated in it. */
export const formatMonth = (at: number): string => dateFormat(`month`).format(at);

/** A month with its year, over a date grid that pages through months: "October 2026". */
export const formatMonthYear = (at: number): string => dateFormat(`monthYear`).format(at);

/** A month's short name, where a calendar's grid crosses into it: "Nov". */
export const formatMonthShort = (at: number): string => dateFormat(`monthShort`).format(at);

/** A weekday's short name, over a calendar's column: "Tue". */
export const formatWeekday = (at: number): string => dateFormat(`weekday`).format(at);

/** A weekday's full name, as the heading over one day's rows: "Tuesday". */
export const formatWeekdayLong = (at: number): string => dateFormat(`weekdayLong`).format(at);

/** A day said whole, the year left to context: "Tuesday, October 14". A calendar day's accessible name. */
export const formatDayLong = (at: number): string => dateFormat(`dayLong`).format(at);

/** A day with everything said: "Tuesday, October 14, 2026", in `timeZone` where one is named. The date under a clock. */
export const formatDayFull = (at: number, timeZone?: string): string => dateFormat(`dayFull`, timeZone).format(at);

/** A day in short, the year left to context: "Tue, Oct 14". */
export const formatWeekdayDayMonth = (at: number): string => dateFormat(`weekdayDayMonth`).format(at);

/** Today in as little as says it: "Tue 14". The date on a screen's bar, whose month is a press away. Joined here, the weekday
 *  first: asked for the two at once, English writes "14 Tue". */
export const formatWeekdayMonthDay = (at: number): string => `${formatWeekday(at)} ${dateFormat(`monthDay`).format(at)}`;

// Monday, the ISO week's, for a browser that cannot say: Firefox has no `getWeekInfo` yet.
const ISO_FIRST_WEEKDAY = 1;

/**
 * The weekday a calendar's week starts on, as `getDay` counts (0 Sunday … 6 Saturday). A REGION'S answer rather than a
 * language's, so it is read off the browser's own locale ("en-GB" starts on Monday, "en-US" on Sunday), not the app's
 * language, which carries no region: an English window in Warsaw still starts its weeks on Monday.
 */
export const weekStart = (): number => {
    const locale: Intl.Locale & { getWeekInfo?: () => { readonly firstDay: number }; weekInfo?: { readonly firstDay: number } } = new Intl.Locale(
        navigator.language,
    );
    const firstDay = locale.getWeekInfo?.().firstDay ?? locale.weekInfo?.firstDay;
    // `firstDay` counts 1 Monday … 7 Sunday.
    return firstDay === undefined ? ISO_FIRST_WEEKDAY : firstDay % 7;
};

/** A day where the year is already implied by its surroundings: "Jul 28". */
export const formatDayMonth = (at: number): string => dateFormat(`dayMonth`).format(at);

/** Day and wall-clock minute: "Jul 28, 2026, 15:45". The default for a visible "when" label. */
export const formatDateTime = (at: number): string => dateFormat(`dateTime`).format(at);

/** The exact moment, seconds included: "Jul 28, 2026, 15:45:12". For `title` tooltips behind a coarser label. */
export const formatTimestamp = (at: number): string => dateFormat(`timestamp`).format(at);

/** Clock time alone, for rows already grouped under a day: "15:45:12". */
export const formatTime = (at: number): string => dateFormat(`time`).format(at);

// Wall-clock minute alone: "15:45". The narrowest "when" label, for a row that states the day separately (e.g.
// the chat transcript's per-prompt stamp). In `timeZone` where one is named, for a clock that shows another place's time.
export const formatClock = (at: number, timeZone?: string): string => dateFormat(`clock`, timeZone).format(at);

/**
 * How far a time zone is from GMT at an instant: "GMT+1", "GMT+5:30", and "GMT" where it is not ahead or behind. The same
 * in every language, as the zones' own names are, and not kept: a list asks each of its few hundred zones once. Nothing
 * for a zone this engine does not know, which it says with a RangeError.
 */
export const formatZoneOffset = (timeZone: string, at: number): string | undefined => {
    let parts: Intl.DateTimeFormatPart[];
    try {
        parts = new Intl.DateTimeFormat(`en`, { timeZone, timeZoneName: `shortOffset` }).formatToParts(at);
    } catch (error) {
        if (error instanceof RangeError) {
            return undefined;
        }
        throw error;
    }
    const said = parts.find((part) => part.type === `timeZoneName`)?.value;
    // WebKit's own way to write no offset.
    return said === `GMT+0` ? `GMT` : said;
};

/** A weekday and time, for instants within the coming week: "Tue 15:45". */
export const formatWeekdayTime = (at: number): string => dateFormat(`weekdayTime`).format(at);

/** A day and time with the year left to context: "Oct 20, 11:59". For instants past the coming week. */
export const formatDayMonthTime = (at: number): string => dateFormat(`dayMonthTime`).format(at);

// A weekday names an instant only while there is one of it ahead; past that "Tue" is a month away and reads as two
// days. Seven days, not six: a reset exactly a week out is the next same-named day, which the weekday alone can't
// separate from today.
const WEEKDAY_HORIZON_MS = 7 * 24 * 60 * 60_000;

/**
 * An instant a reader has to act on: the weekday inside the coming week, the date beyond it. One function, because
 * the two spellings are only correct over their own ranges and a caller holding an epoch can't be asked to know which.
 */
export const formatWhen = (at: number, now: number = Date.now()): string =>
    at - now < WEEKDAY_HORIZON_MS ? formatWeekdayTime(at) : formatDayMonthTime(at);

// "Today" and "Yesterday", for the two days that have a word. Days are counted between the two midnights and rounded, since
// the day a clock change falls on is 23 or 25 hours long. The words are CLDR's, so no translator supplies them.
const dayWord = (at: number, now: number): string | undefined => {
    const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000);
    if (days !== 0 && days !== 1) {
        return undefined;
    }
    const word = relativeFormat(`auto`).format(-days, `day`);
    return `${word.charAt(0).toLocaleUpperCase(formatLocale.value)}${word.slice(1)}`;
};
const sameYear = (at: number, now: number): boolean => new Date(at).getFullYear() === new Date(now).getFullYear();

/**
 * The day a run of rows falls on, as the heading over them: "Today", "Yesterday", then the day written out ("Tuesday,
 * October 14"), with the year once it is not this one's.
 */
export const formatDayHeading = (at: number, now: number = Date.now()): string => dayWord(at, now) ?? (sameYear(at, now) ? formatDayLong(at) : formatDateLong(at));

/** The same heading where there is no room to write the day out: "Today", "Yesterday", "Oct 14", "Oct 14, 2025". */
export const formatDayHeadingShort = (at: number, now: number = Date.now()): string => dayWord(at, now) ?? (sameYear(at, now) ? formatDayMonth(at) : formatDate(at));

// Coarse relative time ("now", "5m ago", "3h ago"), always rounded down since an age is a floor. `days` switches
// the day-and-beyond case between a rolling "2d ago" (for the week after, then the calendar day: "40d ago" is a sum
// the reader has to do) and the absolute timestamp; `now` is injectable for tests.
// The wording is CLDR's, not ours: these phrases are the one part of the interface no translator has to supply,
// and getting Polish's four plural forms right by hand is precisely the trap `Intl` exists to close.
export const timeAgo = (at: number, { now = Date.now(), days = false }: { now?: number; days?: boolean } = {}): string => {
    const minutes = Math.floor((now - at) / 60_000);
    if (minutes < 1) {
        // `auto` is what turns a bare zero into a word ("now", "teraz", "jetzt") instead of "in 0s".
        return relativeFormat(`auto`).format(0, `second`);
    }
    if (minutes < 60) {
        return relativeFormat(`always`).format(-minutes, `minute`);
    }
    const hours = Math.floor(minutes / 60);
    if (hours < 24) {
        return relativeFormat(`always`).format(-hours, `hour`);
    }
    if (!days) {
        return formatDateTime(at);
    }
    const wholeDays = Math.floor(hours / 24);
    return wholeDays < 7 ? relativeFormat(`always`).format(-wholeDays, `day`) : formatDate(at);
};

/**
 * An age at corner width, with no "ago": "now", "26m", "2h", "3d", then the calendar day ("Oct 20"), its year only
 * once it is not this one's. For a slot whose place already says it is a time since (a card's corner), where "ago" is
 * three letters of the obvious on every row. Rounded down, as `timeAgo` is; the units are CLDR's narrow ones.
 */
export const formatAge = (at: number, now: number = Date.now()): string => {
    const minutes = Math.floor((now - at) / 60_000);
    if (minutes < 1) {
        return relativeFormat(`auto`).format(0, `second`);
    }
    const unit = (name: string, value: number): string => shapedFormat(`unit:${name}`, { style: `unit`, unit: name, unitDisplay: `narrow` }).format(value);
    if (minutes < 60) {
        return unit(`minute`, minutes);
    }
    const hours = Math.floor(minutes / 60);
    if (hours < 24) {
        return unit(`hour`, hours);
    }
    const days = Math.floor(hours / 24);
    if (days < 7) {
        return unit(`day`, days);
    }
    return sameYear(at, now) ? formatDayMonth(at) : formatDate(at);
};

// Relative time under a day old, else a bare calendar day rather than `timeAgo`'s full absolute fallback, which
// would set the width of every row. Pair with the exact moment in a `title`.
export const freshness = (at: number): string => (Date.now() - at < 86_400_000 ? timeAgo(at) : formatDate(at));

// --- Counts ----------------------------------------------------------------------------------------------------------
//
// One rule each, and the language's own separators: "1,234,567" is "1 234 567" in Polish and "1.234.567" in German,
// and the suffix of a compact count is a word the language owns ("1.2M", "1,2 mln", "142,3 tys.").

/** A count a reader may compare or repeat, exact and grouped: "1,234,567". Rounded to a whole number. */
export const formatCount = (value: number): string => shapedFormat(`count`, { maximumFractionDigits: 0 }).format(value);

/**
 * A count at chip width: exact under a thousand, then compacted with one decimal while the scaled figure is under 100
 * and none above it ("999", "1.3K", "18.4M", "142K"), since a fourth digit there is noise. Rounded half away from zero.
 */
export const formatCompact = (value: number): string => {
    const magnitude = Math.abs(value);
    if (magnitude < 1_000) {
        return formatCount(value);
    }
    const scaled = magnitude / 1_000 ** Math.floor(Math.log10(magnitude) / 3);
    const digits = scaled < 99.95 ? 1 : 0;
    return shapedFormat(`compact${digits}`, { notation: `compact`, maximumFractionDigits: digits }).format(value);
};

// A token count is a compact count; the name stays because extensions import it (`@intentic/extension-ui`).
export const formatTokens = (tokens: number): string => formatCompact(tokens);

// --- Lists -----------------------------------------------------------------------------------------------------------

/**
 * Items joined the way the language joins them: "a, b, and c" in English, "a, b i c" in Polish; `disjunction` for
 * "a, b, or c".
 */
export const formatList = (items: readonly string[], type: Intl.ListFormatType = `conjunction`): string => {
    const locale = formatLocale.value;
    let format = listFormats.get(type);
    if (format === undefined) {
        format = new Intl.ListFormat(locale, { type });
        listFormats.set(type, format);
    }
    return format.format(items);
};

// --- Money -----------------------------------------------------------------------------------------------------------

/**
 * US dollars, the one currency every price here is in: always cents ("$0.12", "$1,234.50"), so a column of them lines
 * up, rounded half away from zero; an amount that is not zero but rounds to it says "<$0.01" rather than claiming
 * nothing was spent. `compact` is for a hero figure with no room for cents: whole dollars from $10,000 and a compact
 * figure from a million ("$12,345", "$1.2M"). `whole` is for amounts chosen round, an axis's: no cents to say ("$2,500").
 */
export const formatMoney = (usd: number, { compact = false, whole = false }: { compact?: boolean; whole?: boolean } = {}): string => {
    const magnitude = Math.abs(usd);
    if (magnitude > 0 && magnitude < 0.005) {
        return `<${shapedFormat(`usd`, { style: `currency`, currency: `USD`, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.sign(usd) * 0.01)}`;
    }
    if (compact && magnitude >= 1_000_000) {
        return shapedFormat(`usdCompact`, { style: `currency`, currency: `USD`, notation: `compact`, maximumFractionDigits: 1 }).format(usd);
    }
    if (whole || (compact && magnitude >= 10_000)) {
        return shapedFormat(`usdWhole`, { style: `currency`, currency: `USD`, maximumFractionDigits: 0 }).format(usd);
    }
    return shapedFormat(`usd`, { style: `currency`, currency: `USD`, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(usd);
};

/**
 * An amount in the currency someone else counts it in (a vendor's balance in yuan): dollars exactly as formatMoney says
 * them, any other currency to the cent in the reader's own style for it ("¥110.00", "110,00 CN¥").
 */
export const formatAmount = (amount: number, currency: string): string =>
    currency === `USD`
        ? formatMoney(amount)
        : shapedFormat(`currency:${currency}`, { style: `currency`, currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);

// --- A span of time --------------------------------------------------------------------------------------------------

const SPAN_UNITS = [
    [`days`, 86_400],
    [`hours`, 3_600],
    [`minutes`, 60],
    [`seconds`, 1],
] as const;
type SpanUnit = (typeof SPAN_UNITS)[number][0];

// The narrow duration style ("3m 7s", "3 min i 7 s", "3min 7s"); a webview older than Intl.DurationFormat gets each
// unit's own narrow form, spaced.
const formatSpan = (parts: Partial<Record<SpanUnit, number>>): string => {
    const locale = formatLocale.value;
    if (typeof Intl.DurationFormat === `function`) {
        const key = Object.entries(parts).join(`,`);
        const had = spans.get(key);
        if (had !== undefined) {
            return had;
        }
        durationFormat ??= new Intl.DurationFormat(locale, { style: `narrow` });
        const said = durationFormat.format(parts);
        if (spans.size >= SPANS_KEPT) {
            spans.clear();
        }
        spans.set(key, said);
        return said;
    }
    return Object.entries(parts)
        .map(([unit, value]) =>
            shapedFormat(`unit:${unit.slice(0, -1)}`, { style: `unit`, unit: unit.slice(0, -1), unitDisplay: `narrow` }).format(value),
        )
        .join(` `);
};

/**
 * How long something has been going, or how long it took, in its two largest units: "45s", "3m 7s", "2h 5m", "3d 4h".
 * A zero second unit is left out ("14m", not "14m 0s"). ALWAYS ROUNDED DOWN, like an age: a run 59.9 seconds in has
 * not been going a minute. Takes seconds, as `formatDuration` does; a negative span reads as zero. `largest: "hours"`
 * keeps an allowance counted in hours in hours ("217h", not "9d 1h"). `units: 1` says the largest alone ("45s", "28m",
 * "2h"), for a clock in a list's corner, beside settled rows whose ages `formatAge` writes that short.
 */
export const formatElapsed = (
    seconds: number,
    { largest = `days`, units: most = 2 }: { largest?: `days` | `hours`; units?: 1 | 2 } = {},
): string => {
    let left = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
    const units = largest === `hours` ? SPAN_UNITS.slice(1) : SPAN_UNITS;
    const amounts = units.map(([unit, size]) => {
        const amount = Math.floor(left / size);
        left -= amount * size;
        return [unit, amount] as const;
    });
    const first = amounts.findIndex(([, amount]) => amount > 0);
    if (first === -1) {
        // The duration format leaves every zero unit out, which for nothing at all leaves nothing.
        return shapedFormat(`unit:second`, { style: `unit`, unit: `second`, unitDisplay: `narrow` }).format(0);
    }
    const shown = amounts.slice(first, first + most).filter(([, amount], index) => index === 0 || amount > 0);
    return formatSpan(Object.fromEntries(shown));
};
