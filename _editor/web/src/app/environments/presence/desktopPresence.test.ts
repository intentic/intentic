import { freshImport } from "@intentic/testing/bun";
import type { DesktopPresence } from "./desktopPresence";

/* The page's window, as the module reads it: a browser's until a test marks it as the app's workspace. */
interface FakeWindow {
    __INTENTIC_DESKTOP__?: unknown;
    __INTENTIC_SANDBOX_FACE__?: true;
}

const APP = { version: `1.0.0`, installId: `id`, update: null };

const load = async (window: FakeWindow) => {
    const sent: string[] = [];
    Object.assign(globalThis, {
        window,
        document: { readyState: `complete` },
        location: {
            set href(link: string) {
                sent.push(link);
            },
        },
    });
    const module = await freshImport<typeof import("./desktopPresence")>("./desktopPresence", import.meta.url);
    return { ...module, sent };
};

// Links to the app go one after another, a beat apart (desktop.ts `openDesktopLink`).
beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());
const handedOver = (): void => void jest.advanceTimersByTime(1_000);

const ROWS: readonly DesktopPresence[] = [
    { id: `a`, presence: `working`, needsYou: 2, working: 1 },
    { id: `b`, presence: `asleep`, needsYou: undefined, working: undefined },
];

test("the app is told how each sandbox stands, and again only once that changed", async () => {
    const { announceDesktopPresence, sent } = await load({ __INTENTIC_DESKTOP__: { ...APP, presence: true } });

    announceDesktopPresence(ROWS);
    announceDesktopPresence(ROWS.map((row) => ({ ...row })));
    handedOver();
    announceDesktopPresence(ROWS.slice(1));
    handedOver();

    expect(sent.map((link) => link.split(`?`)[0])).toEqual([`intentic://presence`, `intentic://presence`]);
    // What a sandbox has not said is left out, as the app's presence.rs reads an absent count.
    expect(sent.map((link) => JSON.parse(new URL(link).searchParams.get(`list`) ?? ``))).toEqual([
        [{ id: `a`, presence: `working`, needsYou: 2, working: 1 }, { id: `b`, presence: `asleep` }],
        [{ id: `b`, presence: `asleep` }],
    ]);
});

test("nothing is told where nobody would take it", async () => {
    const pages: readonly FakeWindow[] = [
        // A browser.
        {},
        // An app from before it carried this.
        { __INTENTIC_DESKTOP__: APP },
        // The app's face on this computer's own sandboxes, whose list is not the account's.
        { __INTENTIC_DESKTOP__: { ...APP, presence: true }, __INTENTIC_SANDBOX_FACE__: true },
    ];
    for (const page of pages) {
        const { announceDesktopPresence, desktopTakesPresence, sent } = await load(page);
        announceDesktopPresence(ROWS);
        handedOver();
        expect({ page, takes: desktopTakesPresence(), sent }).toEqual({ page, takes: false, sent: [] });
    }
});
