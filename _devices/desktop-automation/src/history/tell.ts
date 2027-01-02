import type { Moment, Past } from "./kept.js";

/* The last minutes of a screen in words, and which of its moments are worth a look: what somebody means by "an error flashed
   up" is something that came and went, or a window that changed, and not the caret, the clock and the typing between. */

// Of 1000: less than this of a screen is a caret, a letter, a clock.
const SMALL = 12;
// What came and went within this is a message, a menu or a hint.
const FLASH_MS = 30_000;
// The most lines, and the most moments on the sheet.
const LINES_MOST = 40;
const SHEET_MOST = 12;

const WHY = new Map([
    ["locked", "the screen was locked"],
    ["private", "a private window was on it"],
    ["browser", "a browser was on it that does not say which of its windows are private"],
    ["passwords", "a password was on it, or a password manager"],
]);

// By that computer's own clock, which the person who tells of it read too.
export const clockAt = (now: number, ago: number): string => new Intl.DateTimeFormat("en-GB", { timeStyle: "medium" }).format(now - ago);

const long = (ms: number): string => {
    const seconds = Math.round(ms / 1000);
    return ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
};

const isFlash = ({ lasted, share }: Moment): boolean => lasted !== undefined && lasted <= FLASH_MS && share >= SMALL / 2;

const windowOf = ({ app, title }: Moment): string => (title === "" ? app : app === "" ? `"${title}"` : `"${title}" (${app})`);

// How much a moment is worth a look, 0 for not at all.
const weightOf = (moment: Moment, before: Moment | undefined): number => {
    if (isFlash(moment)) {
        // Something small that did it again and again blinks.
        return 2_000 + moment.share;
    }
    if (moment.share < SMALL) {
        return 0;
    }
    const another = before !== undefined && (before.app !== moment.app || before.title !== moment.title);
    return (another ? 1_000 : 0) + moment.share;
};

// A caret or a spinner comes and goes in one place for as long as it is there.
const blinkers = (moments: readonly Moment[]): ReadonlySet<Moment> => {
    const seen = new Map<string, Moment[]>();
    for (const moment of moments.filter(isFlash)) {
        const place = `${moment.screen}:${moment.part.join(",")}`;
        seen.set(place, [...(seen.get(place) ?? []), moment]);
    }
    return new Set([...seen.values()].filter((same) => same.length > 4).flat());
};

/** The moments most worth a look, at most `most`, in the order they came. */
export const worthALook = (moments: readonly Moment[], most = SHEET_MOST): Moment[] => {
    const blinking = blinkers(moments);
    return moments
        .map((moment, index) => ({ moment, weight: blinking.has(moment) ? 0 : weightOf(moment, moments[index - 1]) }))
        .filter(({ weight }) => weight > 0)
        .sort((a, b) => b.weight - a.weight || a.moment.ago - b.moment.ago)
        .slice(0, most)
        .map(({ moment }) => moment)
        .sort((a, b) => b.ago - a.ago);
};

const lineOf = (now: number, { screens }: Past, moment: Moment): string => {
    const [x, y, width, height] = moment.part;
    const screen = screens.length > 1 ? ` of ${screens[moment.screen]?.called ?? "?"}` : "";
    const what = moment.share > 600 ? `the whole screen${screen} changed` : `${width}×${height} at (${x}, ${y})${screen} changed`;
    const gone = isFlash(moment) ? `, and was as before after ${long(moment.lasted ?? 0)}` : "";
    return `#${moment.number} ${clockAt(now, moment.ago)} (${long(moment.ago)} ago): ${what}${gone}. In front: ${windowOf(moment) || "nothing"}.`;
};

/** What was on the screen between `from` and `to`, both milliseconds ago, as a model reads it. */
export const tellPast = (past: Past, { now, from, to }: { readonly now: number; readonly from: number; readonly to: number }): { readonly text: string; readonly shown: readonly Moment[] } => {
    const moments = past.moments.filter(({ ago }) => ago <= from && ago >= to);
    // A screen that stood still shows its latest picture from before that.
    const first = past.moments.findLast(({ ago }) => ago > from);
    const listed = new Set(worthALook(moments, LINES_MOST));
    const shown = worthALook(moments);
    const small = moments.length - listed.size;
    const gaps = past.gaps
        .filter(({ from: began, end = 0 }) => began >= to && end <= from)
        .map(({ screen, why, from: began, end }) => `Nothing kept of ${screen} from ${clockAt(now, began)} ${end === undefined ? "on" : `to ${clockAt(now, end)}`}: ${WHY.get(why) ?? why}.`);
    return {
        shown,
        text: [
            `What was on this screen from ${clockAt(now, Math.min(from, past.since))} to ${clockAt(now, to)}. It is ${clockAt(now, 0)} there now.`,
            ...(first === undefined || moments.length > 0 ? [] : [`Nothing changed in that time: it showed moment #${first.number} all along.`]),
            ...moments.filter((moment) => listed.has(moment)).map((moment) => lineOf(now, past, moment)),
            ...(small > 0 ? [`And ${small} small changes, like typing, a clock or a caret.`] : []),
            ...gaps,
        ].join("\n"),
    };
};
