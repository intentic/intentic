import { freshImport } from "@intentic/testing/bun";
import type { DesktopSandboxApp } from "./desktopApps";

/* The page's window, as the module reads it: a browser's until a test marks it as the app's. */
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
    const module = await freshImport<typeof import("./desktopApps")>("./desktopApps", import.meta.url);
    return { ...module, sent };
};

// Links to the app go one after another, a beat apart (desktop.ts `openDesktopLink`).
beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());
const handedOver = (): void => void jest.advanceTimersByTime(1_000);

const GIMP: DesktopSandboxApp = { key: `debian:gimp`, name: `GIMP`, mark: { color: `#5c5543` }, running: true };

test("the app is told what each pinned sandbox has, and again only once that changed", async () => {
    const { announceDesktopApps, sent } = await load({ __INTENTIC_DESKTOP__: { ...APP, pinnedApps: true } });

    announceDesktopApps(`a`, [GIMP]);
    announceDesktopApps(`b`, []);
    announceDesktopApps(`a`, [{ ...GIMP }]);
    announceDesktopApps(`a`, [{ ...GIMP, running: false }]);
    handedOver();

    const said = sent.map((link) => {
        const { host, searchParams } = new URL(link);
        return [host, searchParams.get(`sandbox`), JSON.parse(searchParams.get(`list`) ?? ``)];
    });
    expect(said).toEqual([
        [`apps`, `a`, [GIMP]],
        [`apps`, `b`, []],
        [`apps`, `a`, [{ ...GIMP, running: false }]],
    ]);
});

test("nothing is told where nobody would take it", async () => {
    const pages: readonly FakeWindow[] = [
        {},
        // An app from before it offered them.
        { __INTENTIC_DESKTOP__: { ...APP, presence: true } },
        // The app's face on this computer's own sandboxes, whose list is not the account's.
        { __INTENTIC_DESKTOP__: { ...APP, pinnedApps: true }, __INTENTIC_SANDBOX_FACE__: true },
    ];
    for (const page of pages) {
        const { announceDesktopApps, desktopTakesApps, sent } = await load(page);
        announceDesktopApps(`a`, [GIMP]);
        handedOver();
        expect({ page, takes: desktopTakesApps(), sent }).toEqual({ page, takes: false, sent: [] });
    }
});
