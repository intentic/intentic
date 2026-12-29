import type { BrowsingEntry } from "@intentic/sandbox-contract/schemas/browsing";
import type { RowMetrics } from "@intentic/ui";
import type { PreparedEntry } from "../../../features/browsers/omnibox/rank";

/* WHERE THE PERSON WAS, DAY BY DAY (2026-12-28). The app keeps the times each page was gone to, so a page seen on three days is
   on each of them, once, where it stood last that day: a day reads as it went, and yesterday does not empty into today. A
   page and the places in it (`#…`) under the same name are one row. What is searched for is a page, not a day, so then each
   is there once. Pure, and made for tens of thousands of visits: each is looked at once as the list opens, and a day is put
   in order, and its rows placed, only when it comes into sight. */

/** An entry as this computer's app has it: with the times it was gone to, oldest first, where that is more than its last. */
export type TimedEntry = BrowsingEntry & { readonly times?: readonly number[] | undefined };

/** A page on one day. */
export interface HistoryRow {
    readonly at: number;
    readonly latest: BrowsingEntry;
    /** The same page's other places, which go with it. */
    readonly places: readonly BrowsingEntry[];
}

export interface HistoryDay {
    /** The local midnight it begins at. */
    readonly day: number;
    readonly count: number;
    /** Newest first. */
    readonly rows: () => readonly HistoryRow[];
}

/** What a row is taken away by. */
export const urlsOf = ({ latest, places }: HistoryRow): readonly string[] => [latest.url, ...places.map(({ url }) => url)];

type Page = Omit<HistoryRow, `at`>;
const NO_PLACES: readonly BrowsingEntry[] = [];

const asPage = (entries: readonly BrowsingEntry[]): Page | undefined => {
    const [latest, ...places] = entries.toSorted((left, right) => right.last - left.last);
    return latest === undefined ? undefined : { latest, places };
};

/** The pages, each with its places. Few have any, so only those that do are put together. */
const pagesOf = (prepared: readonly PreparedEntry[]): readonly Page[] => {
    const places = new Map<string, BrowsingEntry[]>();
    for (const { entry } of prepared) {
        const at = entry.url.indexOf(`#`);
        if (at !== -1) {
            const url = entry.url.slice(0, at);
            const known = places.get(url);
            if (known === undefined) {
                places.set(url, [entry]);
            } else {
                known.push(entry);
            }
        }
    }
    const pages: Page[] = [];
    for (const { entry } of prepared) {
        const own = places.size === 0 ? undefined : places.get(entry.url);
        if (own !== undefined) {
            own.push(entry);
        } else if (places.size === 0 || !entry.url.includes(`#`)) {
            pages.push({ latest: entry, places: NO_PLACES });
        }
    }
    for (const entries of places.values()) {
        const named = Map.groupBy(entries, ({ title }) => title);
        pages.push(...[...named.values()].flatMap((same) => asPage(same) ?? []));
    }
    return pages;
};

// The day a time is in. A calendar is slow to ask, and most of a history is of a few dozen days: a quarter of an hour is
// all in one, wherever a clock stands.
const QUARTER_MS = 900_000;
const dayFinder = (): ((at: number) => number) => {
    const known = new Map<number, number>();
    return (at) => {
        const quarter = Math.floor(at / QUARTER_MS);
        const day = known.get(quarter) ?? new Date(at).setHours(0, 0, 0, 0);
        known.set(quarter, day);
        return day;
    };
};

/** Rows as they are found, for the days they are of. */
const byDays = (): { readonly put: (page: Page, at: number, day: number) => void; readonly days: () => readonly HistoryDay[] } => {
    const found = new Map<number, HistoryRow[]>();
    return {
        put: ({ latest, places }, at, day) => {
            const rows = found.get(day);
            if (rows === undefined) {
                found.set(day, [{ at, latest, places }]);
            } else {
                rows.push({ at, latest, places });
            }
        },
        days: () =>
            [...found]
                .toSorted(([left], [right]) => right - left)
                .map(([day, unsorted]) => {
                    let sorted: readonly HistoryRow[] | undefined;
                    return { day, count: unsorted.length, rows: () => (sorted ??= unsorted.toSorted((left, right) => right.at - left.at)) };
                }),
    };
};

const timesOf = ({ times, last }: TimedEntry): readonly number[] => (times === undefined || times.length === 0 ? [last] : times);

/** Every day with what was seen on it, newest first. */
export const historyDays = (prepared: readonly PreparedEntry[]): readonly HistoryDay[] => {
    const dayOf = dayFinder();
    const { put, days } = byDays();
    for (const page of pagesOf(prepared)) {
        const times =
            page.places.length === 0 ? timesOf(page.latest) : [page.latest, ...page.places].flatMap(timesOf).toSorted((left, right) => left - right);
        let before = Number.NaN;
        for (let nth = times.length - 1; nth >= 0; nth--) {
            const at = times[nth] ?? 0;
            const day = dayOf(at);
            if (day !== before) {
                put(page, at, day);
                before = day;
            }
        }
    }
    return days();
};

/** What is searched for, a word at a time. */
export const wordsOf = (search: string): readonly string[] =>
    search
        .toLowerCase()
        .split(/\s+/u)
        .filter((word) => word !== ``);

/** The pages that have every word in their name or address, each on the day it was seen last. */
export const historyFound = (prepared: readonly PreparedEntry[], words: readonly string[]): readonly HistoryDay[] => {
    const dayOf = dayFinder();
    const { put, days } = byDays();
    const has = ({ title, full }: PreparedEntry): boolean => words.every((word) => title.includes(word) || full.includes(word));
    for (const page of pagesOf(prepared.filter(has))) {
        put(page, page.latest.last, dayOf(page.latest.last));
    }
    return days();
};

/** A day where it stands in the list: its rows are those `from` this one up to `to`, and `top` is where its name is. */
export interface PlacedDay extends HistoryDay {
    readonly from: number;
    readonly to: number;
    readonly top: number;
}

export interface HistoryLayout extends RowMetrics {
    readonly days: readonly PlacedDay[];
    readonly rowAt: (index: number) => HistoryRow | undefined;
}

/** Where each row stands, `line` tall and the first of a day under its name, which is `head` tall; that one's top is the name's. */
export const layoutOf = (days: readonly HistoryDay[], head: number, line: number): HistoryLayout => {
    let [from, top] = [0, 0];
    const placed = days.map((day): PlacedDay => {
        const at = { ...day, from, to: from + day.count, top };
        from = at.to;
        top += head + day.count * line;
        return at;
    });
    const [count, total] = [from, top];
    // The last day that begins at or before `sought`, by what `of` it is looked for by.
    const dayBy = (of: `from` | `top`, sought: number): PlacedDay | undefined => {
        let [low, high] = [0, placed.length - 1];
        while (low < high) {
            const middle = Math.ceil((low + high) / 2);
            if ((placed[middle]?.[of] ?? 0) <= sought) {
                low = middle;
            } else {
                high = middle - 1;
            }
        }
        return placed[low];
    };
    return {
        days: placed,
        count,
        total,
        offsetOf: (index) => {
            const day = index >= count ? undefined : dayBy(`from`, index);
            return day === undefined ? total : index <= day.from ? day.top : day.top + head + (index - day.from) * line;
        },
        indexAt: (y) => {
            const day = dayBy(`top`, y);
            return day === undefined ? 0 : day.from + Math.min(Math.max(Math.floor((y - day.top - head) / line), 0), day.count - 1);
        },
        rowAt: (index) => {
            const day = index < 0 || index >= count ? undefined : dayBy(`from`, index);
            return day?.rows()[index - day.from];
        },
    };
};
