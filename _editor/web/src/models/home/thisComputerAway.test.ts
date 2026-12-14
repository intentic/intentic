import { createMemoryHistory, createRouter } from "vue-router";

/* This computer lit on the workspace's rail from its press until the reader is back: back by a route landing (the app's
   open of the sandbox pressed there), by a press or a key here, or by this page coming back on screen with no open of
   the app's following. A real router, so "a route landing" is the router's own. */

// What the app was asked for: the rail This computer comes up wearing.
const asked: string[] = [];
const app = (rail: string): void => void asked.push(rail);

const { appOpening, goToThisComputer, onThisComputer, whileAppOpens } = await import("./thisComputerAway");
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
