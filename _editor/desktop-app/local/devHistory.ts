import type { InvokeArgs } from "@tauri-apps/api/core";

/* THE HISTORY STOOD IN FOR (src-tauri/src/browser/history.rs): three weeks of it, some pages gone to on many a day, asked for
   whole or since a cursor, and forgotten as it is there. `?fresh` has been nowhere yet, and `?history=<n>` to that many pages. */

const DAY = 86_400_000;
const HOUR = 3_600_000;
const query = new URLSearchParams(window.location.search);

interface Page {
    readonly url: string;
    title: string | undefined;
    times: number[];
    typed: number;
    /** The revision it changed at. */
    changed: number;
}

type Forget =
    | { readonly kind: `all` }
    | { readonly kind: `urls`; readonly urls: readonly string[] }
    | { readonly kind: `range`; readonly from: number; readonly to: number };

const mark = (fill: string): string =>
    `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${fill}"/></svg>`)}`;
export const historyIcons: Readonly<Record<string, string>> = {
    "github.com": mark(`#5b5bd6`),
    "youtube.com": mark(`#e5484d`),
    "wikipedia.org": mark(`#8b8d98`),
    "news.ycombinator.com": mark(`#f76b15`),
    "docs.rs": mark(`#d6a35c`),
    "maps.google.com": mark(`#30a46c`),
};

// Hours before now each was gone to.
const SEEN: readonly (readonly [url: string, title: string | undefined, ...ago: number[]])[] = [
    [
        `https://github.com/tauri-apps/tauri/pull/11902`,
        `fix(core): keep the webview's focus on Linux by amrbashir · Pull Request #11902 · tauri-apps/tauri`,
        0.1,
        26,
    ],
    [`https://news.ycombinator.com/`, `Hacker News`, 0.3, 9, 25, 50, 74, 99, 123, 171, 219, 267],
    [`https://docs.rs/tokio/latest/tokio/sync/watch/index.html`, `tokio::sync::watch - Rust`, 0.6],
    [`https://docs.rs/tokio/latest/tokio/sync/watch/index.html#closing`, `tokio::sync::watch - Rust`, 0.5],
    [`https://www.youtube.com/watch?v=aqz-KE-bpKQ`, `Big Buck Bunny 60fps 4K - Official Blender Foundation Short Film - YouTube`, 1.4],
    [`https://en.wikipedia.org/wiki/Gda%C5%84sk`, `Gdańsk - Wikipedia`, 2.1, 340],
    [`https://maps.google.com/maps/place/Gda%C5%84sk`, `Gdańsk – Google Maps`, 2.2],
    [`https://developer.mozilla.org/en-US/docs/Web/CSS/contain`, `contain - CSS: Cascading Style Sheets | MDN`, 3.2, 28, 101],
    [`https://github.com/`, `GitHub`, 4, 27, 51, 75, 124, 148, 172, 196, 244],
    [`http://192.168.0.1/index.html`, undefined, 5.5, 200],
    [`https://www.allegro.pl/kategoria/monitory-komputerowe-260019`, `Monitory komputerowe - Allegro`, 29],
    [
        `https://www.booking.com/hotel/pl/puro-gdansk-stare-miasto.pl.html`,
        `PURO Gdańsk Stare Miasto, Gdańsk – Zaktualizowane ceny na rok 2026`,
        30,
        52,
    ],
    [`https://chromium.googlesource.com/chromium/src/+/main/docs/ozone_overview.md`, `Chromium Docs - Ozone Overview`, 53],
    [`https://web.dev/articles/inp`, `Interaction to Next Paint (INP)  |  Articles  |  web.dev`, 77, 150],
    [`https://arxiv.org/abs/1706.03762`, `[1706.03762] Attention Is All You Need`, 102],
    [`https://www.gov.pl/web/gov/sprawdz-swoje-punkty-karne`, `Sprawdź swoje punkty karne - Gov.pl - Portal Gov.pl`, 127],
    [`https://vuejs.org/guide/built-ins/transition-group.html`, `TransitionGroup | Vue.js`, 149, 390],
    [`https://www.openstreetmap.org/#map=13/54.3520/18.6466`, `OpenStreetMap`, 173, 480],
];

const now = Date.now();
let revision = 1;
const pages = new Map<string, Page>();
const removed: [revision: number, url: string][] = [];
if (!query.has(`fresh`)) {
    for (const [url, title, ...ago] of SEEN) {
        pages.set(url, {
            url,
            title,
            times: ago.map((hours) => Math.round(now - hours * HOUR)).toReversed(),
            typed: ago.length > 5 ? 3 : 0,
            changed: 0,
        });
    }
    // The same numbers every time, so one look can be put beside another.
    let seed = 7;
    const random = (): number => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
    for (let at = pages.size; at < Number(query.get(`history`) ?? 0); at++) {
        const url = `https://site${Math.floor(random() * 400)}.example/articles/${at}`;
        const times = Array.from({ length: 1 + Math.floor(random() ** 4 * 12) }, () => Math.round(now - random() * 90 * DAY));
        pages.set(url, {
            url,
            title: `Article ${at} about ${[`harbours`, `lighthouses`, `trams`, `bridges`][at % 4]}`,
            times: times.toSorted((a, b) => a - b),
            typed: 0,
            changed: 0,
        });
    }
}

const shown = ({ url, title, times, typed }: Page) => {
    const last = times.at(-1) ?? 0;
    return {
        url,
        ...(title === undefined ? {} : { title }),
        visits: times.length,
        typed,
        last,
        ...(times.length > 1 ? { times } : {}),
        frecency: (times.length + typed * 2) * (now - last < 4 * DAY ? 100 : 50),
    };
};

const remove = (page: Page): void => {
    pages.delete(page.url);
    removed.push([revision, page.url]);
};

const forget = (what: Forget): number => {
    revision += 1;
    const before = pages.size;
    for (const page of pages.values()) {
        const { from, to } = what.kind === `range` ? what : { from: 0, to: Number.POSITIVE_INFINITY };
        const left = what.kind === `urls` && !what.urls.includes(page.url) ? page.times : page.times.filter((at) => at < from || at >= to);
        if (left.length === 0) {
            remove(page);
        } else if (left.length < page.times.length) {
            [page.times, page.changed] = [left, revision];
        }
    }
    return before - pages.size;
};

/** `url` was gone to now, and says it is called `title` where it has no name yet. */
export const wentTo = (url: string, title: string | undefined): void => {
    if (!/^https?:/.test(url)) {
        return;
    }
    revision += 1;
    const page = pages.get(url) ?? { url, title, times: [], typed: 0, changed: 0 };
    pages.set(url, page);
    [page.title, page.changed] = [page.title ?? title, revision];
    page.times.push(Date.now());
};

/** The answers to what is asked of the history. */
export const historyVerbs = (args: InvokeArgs | undefined): Readonly<Record<string, () => unknown>> => {
    // SAFETY: the browser's own calls, whose arguments are these.
    const given = args as { readonly since?: string | null; readonly what?: Forget } | undefined;
    return {
        browser_history: () => {
            const known = given?.since === null || given?.since === undefined ? undefined : Number(given.since);
            return {
                profile: `_own`,
                cursor: String(revision),
                full: known === undefined,
                entries: [...pages.values()].filter(({ changed }) => known === undefined || changed > known).map(shown),
                removed: removed.filter(([at]) => known !== undefined && at > known).map(([, url]) => url),
                terms: [],
                profiles: [`_own`],
            };
        },
        browser_forget: () => (given?.what === undefined ? 0 : forget(given.what)),
    };
};
