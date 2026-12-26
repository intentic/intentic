import type { BrowserContextOptions, Request as PageRequest } from "playwright";
import { layoutShift, longestTask, longTaskTotal } from "./measures.js";
import type { Measured, RunOptions, Scenario } from "./mobile-scenarios.js";
import { Phone } from "./phone.js";

// Every section of the desktop's icon rail, pressed for the first time: how long the pane stands empty, when its first
// answer is drawn, when it is full, and which reads that press had to wait for. The pointer rests on the tile a moment
// before the press, as a hand does, so what the rail does with a resting pointer is part of what is measured.

interface RailSection {
    readonly name: string;
    /** The tile, or for a section with none on the rail the link that opens it. */
    readonly tile: string;
    readonly about: string;
}

const SECTIONS: readonly RailSection[] = [
    { name: `workspace`, tile: `[data-tile="workspace"]`, about: `the files` },
    { name: `messages`, tile: `[data-tile="messages"]`, about: `the contacts` },
    { name: `apps`, tile: `[data-tile="run"]`, about: `the apps` },
    { name: `inbox`, tile: `[data-tile="inbox"]`, about: `the findings of every source` },
    { name: `asks`, tile: `[data-tile="asks"]`, about: `what waits for an answer` },
    { name: `automations`, tile: `[data-tile="automations"]`, about: `the automations` },
    { name: `connections`, tile: `[data-tile="capabilities"]`, about: `what is connected, and the catalog` },
    { name: `browsers`, tile: `a[href$="/browsers"]`, about: `the sandbox's live windows` },
    { name: `settings`, tile: `a[href$="/settings/ports"]`, about: `the sandbox's settings, by its ports` },
];

const DESKTOP: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
// How long a hand rests on a tile before it presses it.
const DWELL_MS = 200;
// A press is watched until its pane has stood unchanged, waiting for nothing, this long: several of the sandbox's answers
// one after another at the default distance. Never past the ceiling, for a pane that keeps moving.
const QUIET_MS = 1_500;
const WATCH_MS = 6_000;

interface Sample {
    readonly at: number;
    readonly there: boolean;
    readonly text: number;
    readonly waiting: number;
}

declare global {
    interface Window {
        /** Each read made, with when and of what. */
        railAsked?: { readonly at: number; readonly what: string }[];
        railSamples?: Sample[];
        railWatching?: boolean;
    }
}

/** A daemon `latency` ms away, every read noted, and the one section the demo keeps behind More pinned onto the rail. */
function standFar({ latency }: { readonly latency: number }): void {
    const asked: NonNullable<Window["railAsked"]> = [];
    window.railAsked = asked;
    localStorage.setItem(`intentic@demo-user/intentic.railPins.demo`, JSON.stringify([`/ext/automations`]));
    const far = (answer: typeof fetch): typeof fetch => {
        const asking = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            const request = input instanceof Request ? input : undefined;
            const url = request?.url ?? String(input);
            if (!url.includes(`demo.invalid`)) {
                return answer(input, init);
            }
            const { pathname, searchParams } = new URL(url);
            const path = searchParams.get(`path`);
            asked.push({
                at: performance.now(),
                what: `${request?.method ?? init?.method ?? `GET`} ${pathname}${path === null ? `` : ` of ${path}`}`,
            });
            await new Promise((resolve) => setTimeout(resolve, latency));
            return answer(input, init);
        };
        return Object.assign(asking, { preconnect: () => undefined });
    };
    // Over the demo's own fetch, as it installs it (app-page.ts).
    let current = globalThis.fetch;
    let wrapped = false;
    Object.defineProperty(globalThis, `fetch`, {
        configurable: true,
        enumerable: true,
        get: () => current,
        set: (next: typeof fetch) => {
            current = wrapped ? next : far(next);
            wrapped = true;
        },
    });
}

interface Pressed {
    /** From the press to the first frame the pane holds anything of the section: its words or its placeholder. */
    readonly shown: number;
    /** From the press until it holds nearly all it will, and waits for nothing. */
    readonly filled: number;
    /** The reads made from the pointer's arrival on. */
    readonly asked: readonly string[];
    /** The scripts fetched from the press on: code the section needed that was not here yet. */
    readonly scripts: number;
}

const press = async (phone: Phone, tile: string): Promise<Pressed> => {
    const target = phone.page.locator(`nav[data-area="rail"] ${tile}`).first();
    await phone.page.evaluate(() => {
        const samples: Sample[] = [];
        window.railSamples = samples;
        window.railWatching = true;
        const from = location.pathname;
        const look = (): void => {
            const pane = document.querySelector(`main[data-area="main"]`);
            const waits = [...(pane?.querySelectorAll(`[aria-busy="true"], .skeleton, .skeleton-block`) ?? [])].filter(
                (element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== `hidden`,
            );
            const text = pane instanceof HTMLElement ? pane.innerText.trim().length : 0;
            samples.push({ at: performance.now(), there: location.pathname !== from, text, waiting: waits.length });
            if (window.railWatching === true) {
                requestAnimationFrame(look);
            }
        };
        requestAnimationFrame(look);
    });
    const arrived = await phone.page.evaluate(() => performance.now());
    await target.hover();
    await phone.page.waitForTimeout(DWELL_MS);
    let scripts = 0;
    const fetched = (request: PageRequest): void => {
        scripts += request.resourceType() === `script` ? 1 : 0;
    };
    phone.page.on(`request`, fetched);
    // A real press, pointer down and up, and the moment the click it makes reaches the page.
    const clicked = phone.page.evaluate(
        () => new Promise<number>((resolve) => document.addEventListener(`click`, () => resolve(performance.now()), { capture: true, once: true })),
    );
    await target.click();
    const pressedAt = await clicked;
    await phone.page.evaluate(
        ({ from, quiet, ceiling }) =>
            new Promise<void>((resolve) => {
                const check = (): void => {
                    const samples = window.railSamples ?? [];
                    const last = samples.at(-1);
                    const now = performance.now();
                    const moved = samples.findLast((sample) => !sample.there || sample.waiting > 0 || sample.text !== last?.text);
                    if (now - from > ceiling || (last !== undefined && now - Math.max(from, moved?.at ?? 0) > quiet)) {
                        resolve();
                        return;
                    }
                    setTimeout(check, 100);
                };
                check();
            }),
        { from: pressedAt, quiet: QUIET_MS, ceiling: WATCH_MS },
    );
    phone.page.off(`request`, fetched);
    const seen = await phone.page.evaluate(
        ({ from, since }) => {
            window.railWatching = false;
            const samples = (window.railSamples ?? []).filter((sample) => sample.at >= from);
            const last = samples.at(-1);
            const least = Math.min(...samples.slice(-10).map((sample) => sample.waiting));
            const short = samples.findLastIndex((sample) => !sample.there || sample.text < (last?.text ?? 0) * 0.9 || sample.waiting > least);
            const first = samples.find((sample) => sample.there && (sample.text > 0 || sample.waiting > 0));
            return {
                shown: Math.round((first?.at ?? Number.NaN) - from),
                filled: Math.round((samples[short + 1]?.at ?? Number.NaN) - from),
                asked: (window.railAsked ?? []).filter((read) => read.at >= since).map((read) => read.what),
            };
        },
        { from: pressedAt, since: arrived },
    );
    return { ...seen, scripts };
};

const measureSection = async (section: RailSection, options: RunOptions): Promise<Measured> => {
    const phone = await Phone.open(options.browser, { cpu: options.cpu, device: DESKTOP });
    await phone.context.addInitScript(standFar, { latency: options.latency });
    try {
        await phone.visit(options.origin, `/agents?mode=full`);
        const rail = phone.page.locator(`nav[data-area="rail"]`);
        await rail.locator(section.tile).first().waitFor({ timeout: 120_000 });
        await phone.page.waitForTimeout(options.settle);
        await phone.take();
        let first: Pressed | undefined;
        const act = async (): Promise<void> => {
            first = await press(phone, section.tile);
        };
        const profile = options.profile ? await phone.profile(act) : await act();
        const record = await phone.take();
        await rail.locator(`[data-tile="agents"]`).click();
        await phone.page.waitForTimeout(500);
        const again = await press(phone, section.tile);
        const asked = Map.groupBy(first?.asked ?? [], (what) => what);
        return {
            numbers: {
                shown: first?.shown ?? -1,
                filled: first?.filled ?? -1,
                filledAgain: again.filled,
                calls: first?.asked.length ?? 0,
                scripts: first?.scripts ?? 0,
                longTasks: longTaskTotal(record.longTasks),
                longestTask: longestTask(record.longTasks),
                cls: layoutShift(record.shifts),
            },
            notes: [[...asked].map(([what, times]) => (times.length === 1 ? what : `${what} ×${times.length}`)).join(`, `)],
            profile: profile ?? undefined,
        };
    } finally {
        await phone.close();
    }
};

export const RAIL_SCENARIOS: readonly Scenario[] = SECTIONS.map((section) => ({
    name: `rail-${section.name}`,
    about: `from the desktop rail, ${section.about}`,
    run: (options) => measureSection(section, options),
}));
