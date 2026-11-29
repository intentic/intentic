import { freshImport } from "@intentic/testing/bun";

// What a page tells the desktop app about its first screen (firstScreenDrawn.ts): its bar's `ready` promising a `drawn`, and
// the `drawn` once its first route has mounted and every part holding that screen back has let go, once, and nothing
// at all outside the app.

type FirstScreen = typeof import("./firstScreenDrawn");

const READY = `intentic://window?do=ready&screen=later`;
const DRAWN = `intentic://window?do=drawn`;

const saved = { window: globalThis.window, document: globalThis.document, location: globalThis.location };
afterEach(() => {
    jest.useRealTimers();
    Object.assign(globalThis, saved);
});

const load = async (inApp: boolean): Promise<FirstScreen & { readonly sent: string[] }> => {
    const sent: string[] = [];
    // The page's globals as the modules read them: the app's mark on its window, a loaded document, and where links go.
    // No animation frames, so a painted frame is waited for by the clock alone (lib/afterPaint.ts).
    Object.assign(globalThis, {
        window: inApp ? { __INTENTIC_DESKTOP__: { version: `1.436.0`, installId: `i`, update: null } } : {},
        document: { readyState: `complete`, visibilityState: `hidden` },
        location: {
            set href(link: string) {
                sent.push(link);
            },
        },
    });
    const screen = await freshImport<FirstScreen>("./firstScreenDrawn", import.meta.url);
    return { ...screen, sent };
};

// Long enough for the links to leave a beat apart (app/environments/desktop.ts `openDesktopLink`) and the painted frames to be waited.
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 200));

test(`the bar's ready promises the screen, and the screen is said once its route has mounted, once`, async () => {
    const { announceBarReady, firstRouteMounted, sent } = await load(true);
    announceBarReady();
    await settle();
    expect(sent).toEqual([READY]);
    firstRouteMounted();
    firstRouteMounted();
    await settle();
    expect(sent).toEqual([READY, DRAWN]);
});

test(`a part of the screen still coming holds it back until it lands, or fails`, async () => {
    const { firstRouteMounted, holdFirstScreenUntil, sent } = await load(true);
    let land: (() => void) | undefined;
    let fail: (() => void) | undefined;
    holdFirstScreenUntil(new Promise<void>((resolve) => (land = resolve)));
    holdFirstScreenUntil(new Promise<void>((_, reject) => (fail = () => reject(new Error(`no chat`)))));
    firstRouteMounted();
    await settle();
    land?.();
    await settle();
    expect(sent).toEqual([]);
    fail?.();
    await settle();
    expect(sent).toEqual([DRAWN]);
});

test(`a part that never lands holds the screen back for three seconds at most`, async () => {
    const { firstRouteMounted, holdFirstScreenUntil, sent } = await load(true);
    jest.useFakeTimers();
    holdFirstScreenUntil(new Promise<void>(() => undefined));
    firstRouteMounted();
    jest.advanceTimersByTime(2_900);
    await Promise.resolve();
    expect(sent).toEqual([]);
    jest.advanceTimersByTime(100);
    for (let turn = 0; turn < 5; turn += 1) {
        await Promise.resolve();
        jest.advanceTimersByTime(100);
    }
    expect(sent).toEqual([DRAWN]);
});

test(`a hold after the screen was said changes nothing`, async () => {
    const { firstRouteMounted, holdFirstScreenUntil, sent } = await load(true);
    firstRouteMounted();
    await settle();
    holdFirstScreenUntil(new Promise<void>(() => undefined));
    await settle();
    expect(sent).toEqual([DRAWN]);
});

test(`a page outside the app says nothing`, async () => {
    const { announceBarReady, firstRouteMounted, holdFirstScreenUntil, sent } = await load(false);
    announceBarReady();
    holdFirstScreenUntil(Promise.resolve());
    firstRouteMounted();
    await settle();
    expect(sent).toEqual([]);
});
