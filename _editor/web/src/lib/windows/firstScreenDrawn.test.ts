import { advanceTimersByTimeAsync, freshImport } from "@intentic/testing/bun";
import { DESKTOP_APP, desktopPages } from "../../testing/desktopPages";

// What a page tells the desktop app about its first screen (firstScreenDrawn.ts): its bar's `ready` promising a `drawn`, and
// the `drawn` once its first route has mounted and every part holding that screen back has let go, once, and nothing
// at all outside the app.

const READY = `intentic://window?do=ready&screen=later`;
const DRAWN = `intentic://window?do=drawn`;

const page = desktopPages();
const load = async (window: object = { __INTENTIC_DESKTOP__: DESKTOP_APP }) => {
    // Out of sight there are no animation frames, so a painted frame is waited for by the clock alone (lib/afterPaint.ts).
    const links = page(window, { visibilityState: `hidden` });
    const screen = await freshImport<typeof import("./firstScreenDrawn")>("./firstScreenDrawn", import.meta.url);
    const sent = async (ms = 200): Promise<string[]> => {
        await advanceTimersByTimeAsync(ms);
        return links();
    };
    return { ...screen, sent };
};

test(`the screen promised by the bar is said once, after its route and the parts still coming have landed or failed`, async () => {
    const { announceBarReady, firstRouteMounted, holdFirstScreenUntil, sent } = await load();
    const [lands, fails] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    announceBarReady();
    holdFirstScreenUntil(lands.promise);
    holdFirstScreenUntil(fails.promise);
    expect(await sent()).toEqual([READY]);
    firstRouteMounted();
    lands.resolve();
    expect(await sent()).toEqual([READY]);
    fails.reject(new Error(`no chat`));
    expect(await sent()).toEqual([READY, DRAWN]);
    firstRouteMounted();
    holdFirstScreenUntil(new Promise<void>(() => undefined));
    expect(await sent()).toEqual([READY, DRAWN]);
});

test(`a part that never lands holds the screen back for three seconds at most`, async () => {
    const { firstRouteMounted, holdFirstScreenUntil, sent } = await load();
    holdFirstScreenUntil(new Promise<void>(() => undefined));
    firstRouteMounted();
    await advanceTimersByTimeAsync(1_900);
    expect(await sent(0)).toEqual([]);
    expect(await sent()).toEqual([DRAWN]);
});

test(`a page outside the app says nothing`, async () => {
    const { announceBarReady, firstRouteMounted, sent } = await load({});
    announceBarReady();
    firstRouteMounted();
    expect(await sent(5_000)).toEqual([]);
});
