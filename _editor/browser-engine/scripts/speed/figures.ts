// WHAT IS MEASURED, and by which runs. A run is one start of the browser with a new profile, and gives one side's figures.
import { setTimeout as pause } from "node:timers/promises";
import { Browser, type Side } from "./browser.ts";
import { isMemoryKnown, megabytes } from "./processes.ts";
import type { Screen } from "./screen.ts";
import type { Site } from "./site.ts";
import { geometricMean, middle } from "./stats.ts";
import { runSuite } from "./suite.ts";

export interface Figure {
    readonly name: string;
    readonly unit: string;
    /** What a slower browser has of it. */
    readonly worse: "more" | "less";
}

export const FIGURES = {
    speedometer: { name: "Speedometer 3.1, its score", unit: "", worse: "less" },
    start: { name: "Start, to the first page drawn", unit: "ms", worse: "more" },
    tab: { name: "New tab, to its page drawn", unit: "ms", worse: "more" },
    turn: { name: "To a tab that is there, until it is drawn", unit: "ms", worse: "more" },
    memory: { name: "Memory with 16 tabs open", unit: "MB", worse: "more" },
} as const satisfies Record<string, Figure>;
export type FigureName = keyof typeof FIGURES;

/** Where the runs are: one screen for all of them, a folder for their profiles, the tabs' page and Speedometer. */
export interface Place {
    readonly folder: string;
    readonly screen: Screen;
    readonly pages: Site;
    readonly suite: Site;
}

export type Measured = Partial<Record<FigureName, number>>;

/** As many as are open where it matters: more than the eight that never rest (`RESTS` in window/src/main.rs). */
const TABS = 16;
/** Before the next is opened or turned to: the last one's page is whole by then, and the engine has the next one's process ready, as between two of a person's. */
const BETWEEN_TABS_MS = 700;
const BETWEEN_TURNS_MS = 150;
/** What the engine still does after a start, before the first of Speedometer. */
const SETTLES_MS = 3000;
/**
 * How often the memory is looked at once the tabs are left alone, and how far apart. It rises, falls by a tenth and rises
 * again within half a minute, as the pages clean up after themselves, so it is the mean of the whole of that.
 */
const LOOKS = 15;
const LOOK_EVERY_MS = 2000;

/** The colour of tab `page`, by which it is known on the screen. */
const colour = (page: number): string => (0x20_40_60 + page * 0x0a_05_03).toString(16);
/** Each at a site of its own, so that each has a process of its own, as sites do. */
const address = ({ pages }: Place, page: number): string => `http://site${page}.localhost:${pages.port}/page.html?colour=${colour(page)}`;

const withBrowser = async <T>(side: Side, place: Place, work: (browser: Browser, start: number) => Promise<T>): Promise<T> => {
    const browser = new Browser(side, place.screen, place.folder);
    try {
        return await work(browser, await browser.begin(address(place, 1), colour(1)));
    } finally {
        await browser.end();
    }
};

/** Which Chromium a side is. Asked before the rounds, for the first start of an engine is one off the disk. */
export const chromiumOf = (side: Side, place: Place): Promise<string> => withBrowser(side, place, async ({ chromium }) => chromium);

const starts = (side: Side, place: Place): Promise<Measured> => withBrowser(side, place, async (_, start) => ({ start }));

const suite = (side: Side, place: Place): Promise<Measured> =>
    withBrowser(side, place, async (browser, start) => ({ start, speedometer: await runSuite(browser, place.suite.port, SETTLES_MS) }));

const tabs = (side: Side, place: Place): Promise<Measured> =>
    withBrowser(side, place, async (browser, start) => {
        await pause(BETWEEN_TABS_MS);
        const [opened, turned, held]: [number[], number[], number[]] = [[], [], []];
        for (let page = 2; page <= TABS; page += 1) {
            opened.push(await browser.tab(page, address(place, page), colour(page)));
            await pause(BETWEEN_TABS_MS);
        }
        for (let page = 1; page <= TABS; page += 1) {
            turned.push(await browser.turnTo(page, colour(page)));
            await pause(BETWEEN_TURNS_MS);
        }
        // One of the many may have been held up by something else on the computer, so it is the middle one that counts.
        const times = { start, tab: middle(opened), turn: middle(turned) };
        if (!isMemoryKnown) {
            return times;
        }
        for (let look = 0; look < LOOKS; look += 1) {
            await pause(LOOK_EVERY_MS);
            held.push(megabytes(browser.processes()));
        }
        return { ...times, memory: geometricMean(held) };
    });

/**
 * The runs of one round, each made of both sides, and what each is for. The start is in all of them, and as it is short it
 * has two of its own besides.
 */
export const RUNS: readonly { readonly gives: readonly FigureName[]; readonly run: (side: Side, place: Place) => Promise<Measured> }[] = [
    { gives: ["speedometer"], run: suite },
    { gives: ["start"], run: starts },
    { gives: ["tab", "turn", "memory"], run: tabs },
    { gives: ["start"], run: starts },
];
