import { h } from "./dom.js";

// How long ago something happened, as the popup writes it, and when those words next change, so a time on screen is
// rewritten then, and not on a timer that redraws the popup.

const NOW_UNTIL_MS = 4_500;

// "24s ago" for a sentence, "24s" for the activity column.
export const ago = (at: number, short = false, now: number = Date.now()): string => {
    const seconds = Math.max(0, Math.round((now - at) / 1000));
    if (seconds < 5) {
        return short ? "now" : "just now";
    }
    const [value, unit] =
        seconds < 60
            ? [seconds, "s"]
            : seconds < 3600
              ? [Math.round(seconds / 60), short ? "m" : " min"]
              : seconds < 172_800
                ? [Math.round(seconds / 3600), short ? "h" : " h"]
                : [Math.round(seconds / 86_400), short ? "d" : " days"];
    return short ? `${value}${unit}` : `${value}${unit} ago`;
};

// Where `ago` changes unit, in whole seconds: minutes from a minute, hours from an hour, days from two days.
const UNIT_FROM_S = [60, 3600, 172_800] as const;

/** How many ms until `ago(at)` says something else: within the second for seconds, the minute for minutes, and so on. */
export const agoChangesIn = (at: number, now: number = Date.now()): number => {
    const elapsed = Math.max(0, now - at);
    if (elapsed < NOW_UNTIL_MS) {
        return NOW_UNTIL_MS - elapsed;
    }
    const seconds = Math.round(elapsed / 1000);
    const unit = seconds < 60 ? 1_000 : seconds < 3600 ? 60_000 : seconds < 172_800 ? 3_600_000 : 86_400_000;
    // Each figure is rounded twice (to the second, then to its unit), so a seconds figure turns over half a second past
    // each whole one, and a larger one half a unit less half a second past each whole one.
    const turn = unit - ((elapsed + unit / 2 + (unit === 1_000 ? 0 : 500)) % unit);
    const next = UNIT_FROM_S.find((from) => from > seconds);
    return next === undefined ? turn : Math.min(turn, next * 1000 - 500 - elapsed);
};

// Shared formatter: avoids re-creating an ICU DateTimeFormat for up to 200 activity rows on every render.
let localDateTime: Intl.DateTimeFormat | undefined;
const formatLocal = (at: number): string => {
    // zone-checked: the extension has no kit; this formats per call on the reader's own clock and browser language.
    localDateTime ??= new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "medium" });
    return localDateTime.format(at);
};

// A time that keeps itself current: tickTimes rewrites every one of these without redrawing the popup.
export const when = (at: number, short: boolean): HTMLTimeElement => {
    const node = h("time", { text: ago(at, short), title: formatLocal(at) });
    node.dataset["at"] = String(at);
    node.dataset["short"] = short ? "1" : "";
    return node;
};

// The times on screen age while the popup is open: each is rewritten when its words would change ("24s" each second,
// "5m" each minute), never the whole popup, and with none shown, or the popup out of sight, nothing is due.
let ticking: ReturnType<typeof setTimeout> | undefined;
export const tickTimes = (): void => {
    clearTimeout(ticking);
    ticking = undefined;
    const now = Date.now();
    let soonest = Number.POSITIVE_INFINITY;
    for (const node of document.querySelectorAll<HTMLElement>("time[data-at]")) {
        const at = Number(node.dataset["at"]);
        const next = ago(at, node.dataset["short"] === "1", now);
        if (node.textContent !== next) {
            node.textContent = next;
        }
        soonest = Math.min(soonest, agoChangesIn(at, now));
    }
    if (soonest !== Number.POSITIVE_INFINITY && !document.hidden) {
        // allow(product-polling): a display of elapsed time, rewritten only when its words change and only while one shows
        ticking = setTimeout(tickTimes, soonest);
    }
};
