import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { createMemoryHistory, createRouter } from "vue-router";

/* This computer lit on the workspace's rail from its press until the reader is back: back by a route landing (the app's
   open of the sandbox pressed there), by a press or a key here, or by this page coming back on screen with no open of
   the app's following. A real router, so "a route landing" is the router's own. */

// What the app was asked for: the rail This computer comes up wearing.
const asked: string[] = [];
const app = (rail: string): void => void asked.push(rail);

const { appOpening, goToThisComputer, leavingForThisComputer, onThisComputer, whileAppOpens } = await import("./thisComputerAway");
const { receiveDesktopShown } = await import("../../workbench/window/onScreen");
const { installNavigation } = await import("../../workbench/navigation/navigation");

const view = { render: () => null };
const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:any(.*)*`, component: view }] });
installNavigation(router);
await router.push(`/home/a`);

const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 5; turn++) {
        await Promise.resolve();
    }
};

beforeEach(() => {
    jest.useFakeTimers();
    asked.length = 0;
    receiveDesktopShown(true);
});

afterEach(() => {
    window.dispatchEvent(new Event(`pointerdown`));
    jest.useRealTimers();
});

it(`lights This computer from its press, wearing the rail asked for, until a route lands`, async () => {
    goToThisComputer(`unrolled`, app);
    receiveDesktopShown(false);
    await settle();
    expect({ asked, lit: onThisComputer.value }).toEqual({ asked: [`unrolled`], lit: true });

    await router.push(`/home/b`);
    expect(onThisComputer.value).toBe(false);
});

it(`stays lit while the app's open of a sandbox is under way, past the wait once back on screen`, async () => {
    goToThisComputer(`unrolled`, app);
    receiveDesktopShown(false);
    await settle();

    let land: () => void = () => undefined;
    const opened = whileAppOpens(() => new Promise<void>((resolve) => (land = resolve)));
    receiveDesktopShown(true);
    await settle();
    jest.advanceTimersByTime(1_000);
    expect({ lit: onThisComputer.value, opening: appOpening.value }).toEqual({ lit: true, opening: true });

    land();
    await opened;
    await router.push(`/home/c`);
    expect({ lit: onThisComputer.value, opening: appOpening.value }).toEqual({ lit: false, opening: false });
});

// The tray brings the workspace back as it was: nothing is opened, so the sandbox on screen is lit again.
it(`goes out once back on screen with no open following`, async () => {
    goToThisComputer(`unrolled`, app);
    receiveDesktopShown(false);
    await settle();
    receiveDesktopShown(true);
    await settle();
    expect(onThisComputer.value).toBe(true);

    jest.advanceTimersByTime(1_000);
    expect(onThisComputer.value).toBe(false);
});

it(`goes out at the reader's next press or key here`, () => {
    goToThisComputer(`folded`, app);
    window.dispatchEvent(new Event(`keydown`));
    expect(onThisComputer.value).toBe(false);

    goToThisComputer(`folded`, app);
    window.dispatchEvent(new Event(`pointerdown`));
    expect(onThisComputer.value).toBe(false);
});

// The shell covers the sandbox's page from the press (shell/ThisComputerHold.vue), saying This computer is on its way only
// while this page is still the one on screen: once the app has drawn This computer in its place, the page coming back is
// on its way somewhere else.
it(`is leaving from the press until the app draws This computer, and away until back`, async () => {
    goToThisComputer(`unrolled`, app);
    expect({ leaving: leavingForThisComputer.value, away: onThisComputer.value }).toEqual({ leaving: true, away: true });

    receiveDesktopShown(false);
    await settle();
    expect({ leaving: leavingForThisComputer.value, away: onThisComputer.value }).toEqual({ leaving: false, away: true });

    receiveDesktopShown(true);
    await settle();
    expect({ leaving: leavingForThisComputer.value, away: onThisComputer.value }).toEqual({ leaving: false, away: true });

    await router.push(`/home/d`);
    expect({ leaving: leavingForThisComputer.value, away: onThisComputer.value }).toEqual({ leaving: false, away: false });
});

// The app draws This computer within 8 s of the press, drawn or not; a page still on screen well past that was never
// swapped out, and its own view comes back rather than a cover nobody lifts.
it(`stops waiting when the app never draws This computer`, () => {
    goToThisComputer(`unrolled`, app);
    jest.advanceTimersByTime(8_000);
    expect(leavingForThisComputer.value).toBe(true);

    jest.advanceTimersByTime(5_000);
    expect({ leaving: leavingForThisComputer.value, away: onThisComputer.value }).toEqual({ leaving: false, away: false });
});

it(`keeps the reader away however long they stay on This computer`, async () => {
    goToThisComputer(`unrolled`, app);
    receiveDesktopShown(false);
    await settle();
    jest.advanceTimersByTime(60_000);
    expect(onThisComputer.value).toBe(true);
});

// While This computer is on its way, only the reader going on here ends the wait: a press on the cover is a press on
// nothing, a modifier or a key held from the shortcut is no key of its own, and a route nobody pressed for (a guard, a
// watcher) leaves the cover standing.
it(`waits through a press on its cover, a held key and a route nobody pressed for`, async () => {
    const cover = document.createElement(`div`);
    cover.setAttribute(`data-this-computer-hold`, ``);
    document.body.append(cover);
    goToThisComputer(`unrolled`, app);

    cover.dispatchEvent(new Event(`pointerdown`, { bubbles: true }));
    window.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Alt` }));
    window.dispatchEvent(new KeyboardEvent(`keydown`, { key: `0`, repeat: true }));
    await router.replace(`/home/e`);
    expect(leavingForThisComputer.value).toBe(true);

    window.dispatchEvent(new KeyboardEvent(`keydown`, { key: `1` }));
    expect(onThisComputer.value).toBe(false);
    cover.remove();
});

// The app hears the reader stayed, so This computer is not drawn over them when its first screen comes; it hears nothing
// for a press that ends no wait.
it(`tells the app the reader stayed, only when they went on here`, async () => {
    const sent: string[] = [];
    stubGlobal(`location`, {
        get href(): string {
            return sent.at(-1) ?? ``;
        },
        set href(link: string) {
            sent.push(link);
        },
    });
    window.__INTENTIC_DESKTOP__ = { version: `1.0.0`, installId: `test`, update: null };
    Object.defineProperty(document, `readyState`, { configurable: true, get: () => `complete` });
    try {
        goToThisComputer(`unrolled`, app);
        window.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Shift` }));
        window.dispatchEvent(new Event(`pointerdown`));
        jest.advanceTimersByTime(1_000);
        window.dispatchEvent(new Event(`pointerdown`));
        jest.advanceTimersByTime(1_000);
        expect(sent).toEqual([`intentic://window?do=stay`]);
    } finally {
        delete window.__INTENTIC_DESKTOP__;
        unstubAllGlobals();
    }
});
