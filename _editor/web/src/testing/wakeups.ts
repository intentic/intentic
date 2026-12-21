// Every timer callback a page runs, counted by the site that armed it: wraps the (faked) setTimeout and setInterval,
// and stands requestAnimationFrame and requestIdleCallback on them, so a frame or an idle callback is a counted wakeup
// on the same fake clock rather than jsdom's real one. For the suites that hold an editor left alone to doing nothing
// (App.idle.integration.test.ts).

import { existsSync, realpathSync } from "node:fs";

export type WakeupKind = `timeout` | `interval` | `frame` | `idle`;

/** One site's count: `kind` and the first frame of ours that armed it (`_editor/web/src/client/sandbox/pageWake.ts:76`). */
export interface Wakeup {
    readonly kind: WakeupKind;
    readonly site: string;
    // The site's file, without its line: what an allowlist names, so an edit above the timer does not move it.
    readonly file: string;
    readonly fired: number;
    // The stack it was first armed from, for a failure to point at.
    readonly stack: string;
}

export interface Wakeups {
    /** What fired since the last reset, most first; the harness's own timers left out. */
    readonly fired: () => readonly Wakeup[];
    readonly reset: () => void;
    readonly restore: () => void;
}

// Frames of the harness itself: the suite's fakes, the shared test helpers, the suite. A timer one of them arms (the
// fake daemon's heartbeat, a helper's fence) is the harness's, whatever editor code called into it.
const HARNESS = [`/src/testing/`, `/_tools/testing/`, `.test.ts`];
const HARNESS_SITE = `harness`;

// The repository's root, read off this file's own place in it (`<root>/_editor/web/src/testing/wakeups.ts`).
const ROOT = import.meta.path.slice(0, import.meta.path.indexOf(`/_editor/`) + 1);

// Where a frame's file is: a workspace package's can be named through its link in node_modules or where the link leads,
// as bun's version has it. A path that is no file (a module some plugin made) is left as it is.
const real = new Map<string, string>();
const realOf = (path: string): string => {
    const known = real.get(path);
    if (known !== undefined) {
        return known;
    }
    const found = existsSync(path) ? realpathSync(path) : path;
    real.set(path, found);
    return found;
};

// A frame's file as the repository names it when the code is ours: the editor's, a built-in extension's, or a shared
// package's (`_shared/extension-api/src/background.ts`), however it was reached; undefined for a third party's.
const firstParty = (path: string): string | undefined => {
    const file = realOf(path);
    return file.startsWith(ROOT) && !file.includes(`/node_modules/`) ? file.slice(ROOT.length) : undefined;
};

// `at fn (/abs/path/file.ts:12:3)` or `at /abs/path/file.ts:12:3`, as bun prints a frame.
const FRAME = /\(?(\/[^\s()]+):(\d+):\d+\)?\s*$/u;

// Deep enough to reach the editor's frame under a library's (vue-query's timers sit a few calls down).
const STACK_DEPTH = 60;

const siteOf = (stack: string): string => {
    const frames = stack
        .split(`\n`)
        .slice(1)
        .flatMap((line) => {
            const match = FRAME.exec(line.trim());
            return match === null ? [] : [{ path: match[1] ?? ``, line: match[2] ?? `` }];
        })
        .filter(({ path }) => path !== import.meta.path);
    // Whoever called the timer: the harness's own, or the page's, attributed to its first editor frame below.
    if (frames[0] === undefined || HARNESS.some((part) => frames[0]?.path.includes(part))) {
        return HARNESS_SITE;
    }
    const ours = frames.find(({ path }) => firstParty(path) !== undefined);
    if (ours !== undefined) {
        return `${firstParty(ours.path) ?? ours.path}:${ours.line}`;
    }
    const first = frames[0];
    const modules = first.path.lastIndexOf(`/node_modules/`);
    return `${modules < 0 ? first.path : first.path.slice(modules + 1)}:${first.line}`;
};

const armingStack = (): string => {
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = STACK_DEPTH;
    const stack = new Error(`armed here`).stack ?? ``;
    Error.stackTraceLimit = limit;
    return stack;
};

// One frame at 60 Hz, as a visible page draws them.
const FRAME_MS = 16;

/** Wraps the timers now on `globalThis` (fake ones, installed first); `restore` puts them back. */
export const watchWakeups = (): Wakeups => {
    const given = {
        setTimeout: globalThis.setTimeout,
        setInterval: globalThis.setInterval,
        requestAnimationFrame: globalThis.requestAnimationFrame,
        cancelAnimationFrame: globalThis.cancelAnimationFrame,
        requestIdleCallback: globalThis.requestIdleCallback,
        cancelIdleCallback: globalThis.cancelIdleCallback,
    };
    const counts = new Map<string, Wakeup>();
    const note = (kind: WakeupKind, site: string, stack: string): void => {
        const key = `${kind} ${site}`;
        const seen = counts.get(key);
        counts.set(key, { kind, site, file: site.replace(/:\d+$/u, ``), fired: (seen?.fired ?? 0) + 1, stack: seen?.stack ?? stack });
    };
    const arm = (kind: WakeupKind, run: () => void, ms: number | undefined): ReturnType<typeof setTimeout> => {
        const stack = armingStack();
        const site = siteOf(stack);
        const fire = (): void => {
            note(kind, site, stack);
            run();
        };
        // allow(primitive-tiers): the page's own interval, handed on to the timer it called so it can be counted; no wait of the harness's
        return kind === `interval` ? given.setInterval(fire, ms) : given.setTimeout(fire, ms);
    };
    // The wrappers take what the timers take, less a string handler (which nothing here passes), and hand back the wrapped
    // timer's handle, which stands for a frame's or an idle callback's number too. Assigned as properties: no one
    // signature is both bun's timers' and the DOM's.
    Object.assign(globalThis, {
        setTimeout: (handler: (...args: never[]) => void, ms?: number, ...args: never[]) => arm(`timeout`, () => handler(...args), ms),
        setInterval: (handler: (...args: never[]) => void, ms?: number, ...args: never[]) => arm(`interval`, () => handler(...args), ms),
        requestAnimationFrame: (callback: FrameRequestCallback) => arm(`frame`, () => callback(performance.now()), FRAME_MS),
        cancelAnimationFrame: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
        requestIdleCallback: (callback: IdleRequestCallback) => arm(`idle`, () => callback({ didTimeout: false, timeRemaining: () => FRAME_MS }), 1),
        cancelIdleCallback: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
    });
    return {
        fired: () => [...counts.values()].filter(({ site }) => site !== HARNESS_SITE).sort((a, b) => b.fired - a.fired),
        reset: () => counts.clear(),
        restore: () => Object.assign(globalThis, given),
    };
};
