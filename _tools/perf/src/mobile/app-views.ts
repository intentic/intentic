import { APP_QUERY, openInApp, standInForApp, type Opened } from "./app-page.js";
import { crowdLists } from "./crowd.js";
import { layoutShift, longestTask, longTaskTotal } from "./measures.js";
import type { Measured, RunOptions, Scenario } from "./mobile-scenarios.js";
import { Phone } from "./phone.js";

// The web views the Android app opens in its one page, each by the address its dock, its More page, a card or a
// conversation gives: how long after the ask each is drawn and full, the first time and again, how it scrolls, and what
// it does while nobody touches it.

interface AppView {
    readonly name: string;
    readonly path: string;
    /** The address with `--crowded`, where the crowd is somewhere else (crowd.ts). */
    readonly crowdedPath?: string;
    readonly about: string;
}

const VIEWS: readonly AppView[] = [
    { name: `files`, path: `/workspace`, about: `the workspace tab: the file tree` },
    { name: `file-code`, path: `/workspace/web/src/lib/checkout.ts`, about: `a source file` },
    { name: `file-markdown`, path: `/workspace/web/README.md`, about: `a markdown document` },
    { name: `file-word`, path: `/workspace/drop/handover.docx`, about: `a Word document` },
    { name: `folder`, path: `/workspace?dir=web`, crowdedPath: `/workspace?dir=exports`, about: `one folder (with --crowded, one of 1,500 files)` },
    { name: `changes`, path: `/workspace?panel=changes`, about: `every repository's changes` },
    { name: `history`, path: `/workspace?panel=history`, about: `what was merged` },
    { name: `agent-changes`, path: `/agents/cnv_soft_deletes?view=changes`, about: `one agent's changes, from its conversation` },
    { name: `terminal`, path: `/terminal`, about: `the terminal` },
    { name: `contacts`, path: `/contacts`, about: `the contacts` },
    { name: `browsers`, path: `/browsers`, about: `the sandbox's live windows` },
    { name: `devices`, path: `/devices`, about: `the computers` },
    { name: `connections`, path: `/capabilities`, about: `what is connected, and the catalog` },
    { name: `connection`, path: `/capabilities/github`, about: `one entry of the catalog` },
    { name: `apps`, path: `/ext/run`, about: `the Apps tab` },
    { name: `ports`, path: `/sandbox/ports`, about: `the ports` },
    { name: `asks`, path: `/ext/asks`, about: `what waits for an answer` },
    { name: `inbox`, path: `/ext/inbox`, about: `the findings of every source` },
    { name: `automations`, path: `/ext/automations`, about: `the automations` },
    { name: `settled`, path: `/cards/settled`, about: `what was done on a yes` },
    { name: `sandbox`, path: `/sandbox`, about: `the sandbox's settings` },
    { name: `models`, path: `/sandbox/models`, about: `the sandbox's models` },
    { name: `environment`, path: `/sandbox/environment`, about: `the sandbox's environment` },
    { name: `secrets`, path: `/sandbox/secrets`, about: `the sandbox's secrets` },
    { name: `activity`, path: `/sandbox/activity`, about: `what the agents reached` },
    { name: `account`, path: `/settings`, about: `the account's settings` },
];

const FILES = `/workspace`;
const ELSEWHERE = `/contacts`;
const IDLE_MS = 3_000;

const start = async (options: RunOptions): Promise<Phone> => {
    const phone = await Phone.open(options.browser, { cpu: options.cpu, replay: options.replay });
    await phone.context.addInitScript(standInForApp, options.latency);
    if (options.crowded) {
        await phone.context.addInitScript(crowdLists);
    }
    return phone;
};

/** Waits for the word that brings the app's cover down over the first page; answers when it came, from the load. */
const firstDrawn = async (phone: Phone): Promise<number> => {
    const drawn = await phone.page.waitForFunction(() => window.perfTold?.find((message) => message.kind === `drawn`)?.at, undefined, {
        timeout: 120_000,
    });
    return Math.round((await drawn.jsonValue()) ?? -1);
};

const scriptCount = (phone: Phone): Promise<number> =>
    phone.page.evaluate(() => performance.getEntriesByType(`resource`).filter((entry) => entry.name.endsWith(`.js`)).length);

/** Flings the tallest list on the page down and back, and answers how its frames fell; undefined with nothing to scroll. */
const fling = async (phone: Phone): Promise<{ readonly p90: number; readonly over50: number } | undefined> => {
    const box = await phone.page.evaluate(() => {
        let tallest: { readonly x: number; readonly y: number; readonly room: number } | undefined;
        for (const element of document.querySelectorAll(`#app *`)) {
            const room = element.scrollHeight - element.clientHeight;
            const rect = element.getBoundingClientRect();
            const inside = rect.width > 200 && rect.height > 200 && rect.x >= 0 && rect.x < innerWidth;
            if (inside && room > (tallest?.room ?? 100) && /auto|scroll/u.test(getComputedStyle(element).overflowY)) {
                tallest = { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + Math.min(rect.height, innerHeight - rect.y) / 2), room };
            }
        }
        return tallest;
    });
    if (box === undefined) {
        return undefined;
    }
    await phone.page.evaluate(() => {
        const frames: number[] = [];
        window.perfFrames = frames;
        let last = performance.now();
        const tick = (now: number): void => {
            frames.push(now - last);
            last = now;
            if (window.perfFrames === frames) {
                requestAnimationFrame(tick);
            }
        };
        requestAnimationFrame(tick);
    });
    for (const yDistance of [-1_200, -1_200, 1_200, 1_200]) {
        await phone.cdp.send(`Input.synthesizeScrollGesture`, { x: box.x, y: box.y, yDistance, speed: 2_500, gestureSourceType: `mouse` });
    }
    const frames = await phone.page.evaluate(() => {
        const gathered = window.perfFrames ?? [];
        delete window.perfFrames;
        return gathered.slice(2);
    });
    const sorted = frames.toSorted((a, b) => a - b);
    return { p90: Math.round((sorted[Math.floor(sorted.length * 0.9)] ?? 0) * 10) / 10, over50: frames.filter((frame) => frame > 50).length };
};

const measureView = async (view: AppView, options: RunOptions): Promise<Measured> => {
    const phone = await start(options);
    const path = options.crowded ? (view.crowdedPath ?? view.path) : view.path;
    const home = path === FILES ? ELSEWHERE : FILES;
    try {
        await phone.visit(options.origin, `${home}?mode=full&${APP_QUERY}`);
        await firstDrawn(phone);
        await phone.page.waitForTimeout(options.settle);
        const scripts = await scriptCount(phone);
        await phone.take();
        let opened: Opened | undefined;
        const act = async (): Promise<void> => {
            opened = await openInApp(phone, path);
        };
        const profile = options.profile ? await phone.profile(act) : await act();
        const record = await phone.take();
        const fetched = (await scriptCount(phone)) - scripts;
        const asked = await phone.page.evaluate(() => window.perfCalls?.length ?? 0);
        const idle = await phone.busy(() => phone.page.waitForTimeout(IDLE_MS));
        const askedIdle = (await phone.page.evaluate(() => window.perfCalls?.length ?? 0)) - asked;
        const scrolled = await fling(phone);
        const nodes = await phone.page.evaluate(() => document.getElementsByTagName(`*`).length);
        await openInApp(phone, home);
        const again = await openInApp(phone, path);
        return {
            numbers: {
                drawn: opened?.drawn ?? -1,
                filled: opened?.filled ?? -1,
                drawnAgain: again.drawn,
                filledAgain: again.filled,
                calls: opened?.calls ?? 0,
                callsAgain: again.calls,
                jsFiles: fetched,
                longTasks: longTaskTotal(record.longTasks),
                longestTask: longestTask(record.longTasks),
                cls: layoutShift(record.shifts),
                idlePct: Math.round((idle.taskMs / IDLE_MS) * 100),
                idleStyles: idle.styleRecalcs,
                idleCalls: askedIdle,
                scrollP90: scrolled?.p90 ?? 0,
                scrollOver50: scrolled?.over50 ?? 0,
                nodes,
            },
            notes: record.frames
                .filter((frame) => frame.duration >= 200)
                .map((frame) => `frame ${frame.duration}ms (style+layout ${frame.styleLayout}): ${frame.scripts.join(`; `)}`),
            profile: profile ?? undefined,
        };
    } finally {
        await phone.close();
    }
};

export const APP_SCENARIOS: readonly Scenario[] = [
    {
        name: `app-load`,
        about: `the app's page loaded ahead of any press: when its first view is drawn, and the work until then`,
        run: async (options) => {
            const phone = await start(options);
            try {
                let drawn = -1;
                const act = async (): Promise<void> => {
                    await phone.visit(options.origin, `${FILES}?mode=full&${APP_QUERY}`);
                    drawn = await firstDrawn(phone);
                };
                const profile = options.profile ? await phone.profile(act) : await act();
                const jsFiles = await scriptCount(phone);
                const record = await phone.take();
                const { calls, links } = await phone.page.evaluate(() => ({
                    calls: window.perfCalls?.length ?? 0,
                    links: performance.getEntriesByType(`mark`).filter((mark) => mark.name.startsWith(`boot:`)),
                }));
                return {
                    numbers: { drawn, calls, jsFiles, longTasks: longTaskTotal(record.longTasks), longestTask: longestTask(record.longTasks) },
                    notes: links.map((link) => `${link.name} at ${Math.round(link.startTime)}ms`),
                    profile: profile ?? undefined,
                };
            } finally {
                await phone.close();
            }
        },
    },
    ...VIEWS.map((view): Scenario => ({
        name: `app-${view.name}`,
        about: `in the app, ${view.about}`,
        run: (options) => measureView(view, options),
    })),
];
