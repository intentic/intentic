import { freshImport } from "@intentic/testing/bun";
import { DESKTOP_APP, desktopPages } from "../../testing/desktopPages";
import { type DesktopRosterEntry, desktopRosterLink, ROSTER_IMAGE_MAX, ROSTER_IMAGES_BUDGET } from "./desktopRoster";

const page = desktopPages();
const load = (): Promise<typeof import("./desktop")> => freshImport<typeof import("./desktop")>("./desktop", import.meta.url);
const inApp = { __INTENTIC_DESKTOP__: { ...DESKTOP_APP, frameless: true } };
const params = (link: string): Record<string, string> => Object.fromEntries(new URL(link).searchParams);

/* The Rust side acts on every value a link carries (setup_link.rs), so an absent or blank one must not ride at all. */
test("a link to the app carries each value encoded, and leaves out what is absent, blank or false", async () => {
    page();
    const { desktopSyncLink, desktopSetupLink, desktopRepairLink, desktopAuthLink } = await load();
    expect(desktopSyncLink({ url: `https://s.example`, pair: `t` })).toBe(`intentic://sync?url=https%3A%2F%2Fs.example&pair=t`);
    expect(params(desktopSyncLink({ url: `https://s.example`, pair: `tok+/=123`, name: `My Sandbox`, takeover: true, mirror: true }))).toEqual({
        url: `https://s.example`,
        pair: `tok+/=123`,
        name: `My Sandbox`,
        takeover: `1`,
        mirror: `1`,
    });
    expect(params(desktopAuthLink(`row+1`, `nonce`))).toEqual({ handoff: `row+1`, state: `nonce` });
    expect(desktopRepairLink()).toBe(`intentic://repair`);
    // A project names where the app's own folder lands in the sandbox; a folder the page made up never rides beside it.
    expect(params(desktopSetupLink({ code: `abc`, sandboxId: `sbx_7`, project: `My-App`, syncDir: `~/intentic/my-app-7`, stay: true }))).toEqual({
        code: `abc`,
        sandbox: `sbx_7`,
        project: `My-App`,
        stay: `1`,
    });
    expect(params(desktopSetupLink({ code: `abc`, project: ``, syncDir: `~/intentic/work-7`, stay: false }))).toEqual({
        code: `abc`,
        syncDir: `~/intentic/work-7`,
    });
});

/* A POPUP'S SCRIPT MAY CLOSE, RAISE AND RESIZE ITS OWN WINDOW; a window of the app is never a popup, so there each is a link. */
test("a window is closed, raised and widened by the page in a browser, and by the app in the app", async () => {
    const { closeOwnWindow, raiseOwnWindow, widenOwnWindow } = await load();
    const workedIn = (window: object) => {
        const own = { ...window, close: jest.fn(), focus: jest.fn(), resizeTo: jest.fn(), outerHeight: 700 };
        const links = page(own);
        closeOwnWindow();
        raiseOwnWindow();
        widenOwnWindow(1279.6);
        return { links: links(), own: [own.close, own.focus, own.resizeTo].map((called) => called.mock.calls) };
    };
    expect(workedIn({})).toEqual({ links: [], own: [[[]], [[]], [[1280, 700]]] });
    expect(workedIn(inApp)).toEqual({
        links: [`intentic://window?do=close`, `intentic://window?do=raise`, `intentic://window?do=fit&width=1280`],
        own: [[], [], []],
    });
});

test("a tab is kept for the window of its app by the app alone", async () => {
    const { awaitAppWindow } = await load();
    const said = (window: object) => {
        const links = page(window);
        awaitAppWindow(true);
        awaitAppWindow(false);
        return links();
    };
    expect(said({})).toEqual([]);
    expect(said(inApp)).toEqual([`intentic://window?do=awaits&value=1`, `intentic://window?do=awaits&value=0`]);
});

/* NO WEBVIEW TAKES ITS WINDOW TO FULL SCREEN WITH THE PAGE, so the page says each change and the app does it. */
test("the app's window follows the page into full screen and out, and a browser is left to do it itself", async () => {
    const { installDesktopFullscreen } = await load();
    const changes: (() => void)[] = [];
    const document = { fullscreenElement: null as object | null, addEventListener: (_type: string, heard: () => void) => void changes.push(heard) };
    page({}, document);
    installDesktopFullscreen();
    expect(changes).toEqual([]);

    const links = page(inApp, document);
    installDesktopFullscreen();
    for (const element of [{}, null]) {
        document.fullscreenElement = element;
        changes[0]?.();
    }
    expect(links()).toEqual([`intentic://window?do=fullscreen&value=1`, `intentic://window?do=fullscreen&value=0`]);
});

/* WEBKIT KEEPS ONLY THE LAST ADDRESS SET IN ONE TASK: links sent together leave one per task, a beat apart, in order. */
test("links sent together reach the app one at a time, the first at once", async () => {
    const { openDesktopLink } = await load();
    page(inApp);
    const heard = (): string => globalThis.location.href;
    openDesktopLink(`intentic://1`);
    openDesktopLink(`intentic://2`);
    openDesktopLink(`intentic://3`);
    expect(heard()).toBe(`intentic://1`);
    jest.advanceTimersByTime(49);
    expect(heard()).toBe(`intentic://1`);
    jest.advanceTimersByTime(1);
    expect(heard()).toBe(`intentic://2`);
    jest.advanceTimersByTime(1_000);
    expect(heard()).toBe(`intentic://3`);
    // Once the queue is empty, the next link leaves at once again.
    openDesktopLink(`intentic://4`);
    expect(heard()).toBe(`intentic://4`);
});

/* A WINDOW OF THE APP'S OWN ENGINE BEGINS A PROCESS FOR EVERY ADDRESS A PAGE GOES TO, so what can be told without is. */
test("what the app takes without the page going there is told at once, in the order it was said in", async () => {
    const { openDesktopLink } = await load();
    const told: string[] = [];
    let takes = false;
    const tell = (link: string): boolean => {
        if (takes) {
            told.push(link);
        }
        return takes;
    };
    const links = page({ ...inApp, __INTENTIC_TELL__: tell });
    // Not yet: the page goes to the first, and the second waits for that.
    openDesktopLink(`intentic://1`);
    openDesktopLink(`intentic://2`);
    takes = true;
    openDesktopLink(`intentic://3`);
    expect(told).toEqual([]);
    expect(links()).toEqual([`intentic://1`]);
    expect(told).toEqual([`intentic://2`, `intentic://3`]);
    openDesktopLink(`intentic://4`);
    openDesktopLink(`intentic://5`);
    expect(told.slice(2)).toEqual([`intentic://4`, `intentic://5`]);
    expect(links()).toEqual([`intentic://1`]);
});

test("the scheme and the look are announced only inside the app", async () => {
    const { announceDesktopMode } = await load();
    const browser = page();
    announceDesktopMode(`light`);
    expect(browser()).toEqual([]);
    const links = page(inApp);
    announceDesktopMode(`light`);
    announceDesktopMode(`dark`, `sanctum`);
    expect(links()).toEqual([`intentic://window?do=mode&mode=light`, `intentic://window?do=mode&mode=dark&look=sanctum`]);
});

/* THE ACCOUNT'S SANDBOXES, handed to the app for its local windows. The app drops a whole list for one row it cannot take
   (setup_link.rs `is_roster_entry`), so the page meets its rules. */
describe("the roster link", () => {
    const own = { place: `own`, shared: false };
    const listed = (rows: readonly DesktopRosterEntry[]): DesktopRosterEntry[] => JSON.parse(params(desktopRosterLink(rows))[`list`] ?? ``);

    test("mends a row the app would refuse, or leaves it out", () => {
        const long = `ż`.repeat(199);
        expect(
            listed([
                { id: `cm9x_01`, name: `Shop & API`, place: `cloud`, shared: false },
                { id: `../escape`, name: `Out`, ...own },
                { id: `tabs`, name: ` a\tb\n `, ...own },
                { id: `blank`, name: `\u0007`, ...own },
                { id: `long`, name: `${long}😀😀`, ...own },
            ]),
        ).toEqual([
            { id: `cm9x_01`, name: `Shop & API`, place: `cloud`, shared: false },
            { id: `tabs`, name: `a b`, ...own },
            { id: `blank`, name: `blank`, ...own },
            // Cut at 200 characters, between two of them: the emoji is whole or absent.
            { id: `long`, name: `${long}😀`, ...own },
        ]);
    });

    // What Passwords gives a password to unasked: never somebody else's sandbox (the app's keyring.rs).
    test("says where the account's own sandboxes are, and no shared one", () => {
        const address = `https://shop.sbx.test`;
        expect(
            listed([
                { id: `s1`, name: `Shop`, ...own, address },
                { id: `s2`, name: `Kasia's`, place: `shared`, shared: true, address },
            ]),
        ).toEqual([
            { id: `s1`, name: `Shop`, ...own, address },
            { id: `s2`, name: `Kasia's`, place: `shared`, shared: true },
        ]);
    });

    // A browser caps a navigation near 2 MB, so only small logos ride, within one budget per link.
    test("carries small logos within its budget, and leaves the rest out", () => {
        const image = (size: number): string => `data:image/webp;base64,${`A`.repeat(size)}`;
        const half = { name: `Fill`, ...own, image: image(ROSTER_IMAGE_MAX - 30) };
        const many = Array.from({ length: Math.ceil(ROSTER_IMAGES_BUDGET / half.image.length) + 1 }, (_, index) => ({
            id: `fill-${index}`,
            ...half,
        }));
        const sent = listed([
            { id: `small`, name: `Small`, ...own, image: image(1_000) },
            { id: `huge`, name: `Huge`, ...own, image: image(ROSTER_IMAGE_MAX) },
            { id: `remote`, name: `Remote`, ...own, image: `https://example.com/logo.png` },
            ...many,
        ]);
        expect(sent.slice(0, 3).map((row) => row.image?.length)).toEqual([image(1_000).length, undefined, undefined]);
        expect(sent).toHaveLength(3 + many.length);
        expect(sent.reduce((total, row) => total + (row.image?.length ?? 0), 0)).toBeLessThanOrEqual(ROSTER_IMAGES_BUDGET);
        expect(sent.at(-1)?.image).toBeUndefined();
    });

    test("carries the account with an https avatar, and none whose address the app would refuse", () => {
        const accountOf = (account?: Parameters<typeof desktopRosterLink>[1]) =>
            JSON.parse(params(desktopRosterLink([], account))[`account`] ?? `null`);
        const email = `ada@example.com`;
        expect(accountOf({ email, name: ` Ada\tL `, image: `https://lh3.example.com/a.png` })).toEqual({
            email,
            name: `Ada L`,
            image: `https://lh3.example.com/a.png`,
        });
        expect(accountOf({ email, name: ``, image: `data:image/png;base64,AAAA` })).toEqual({ email });
        expect(accountOf({ email, name: null, image: `http://lh3.example.com/a.png` })).toEqual({ email });
        expect(accountOf({ email: `not an address`, name: `Ada` })).toBeNull();
        expect(accountOf()).toBeNull();
    });

    test("is told only inside the app, only when it changed, and never from its face on this computer's own sandboxes", async () => {
        const { announceDesktopRoster } = await load();
        const shop = { id: `s1`, name: `Shop`, ...own };
        const ada = { email: `ada@example.com` };
        // That face lists what runs here: a roster from it would read every other sandbox as gone (2026-12-18).
        for (const elsewhere of [{}, { ...inApp, __INTENTIC_SANDBOX_FACE__: true }]) {
            const links = page(elsewhere);
            announceDesktopRoster([shop], ada);
            expect(links()).toEqual([]);
        }
        const links = page(inApp);
        announceDesktopRoster([shop], ada);
        announceDesktopRoster([{ ...shop }], ada);
        // The same rows under another account is a change, and so is a sign-out's empty list.
        announceDesktopRoster([shop], { email: `bo@example.com` });
        announceDesktopRoster([]);
        expect(links().map((link) => [params(link)[`list`], params(link)[`account`]])).toEqual([
            [JSON.stringify([shop]), JSON.stringify(ada)],
            [JSON.stringify([shop]), JSON.stringify({ email: `bo@example.com` })],
            [`[]`, undefined],
        ]);
    });
});

/* THE APP TAKING A LOADED PAGE TO A PATH WITHOUT A RELOAD (windows.rs `open_in_place`). */
test("the page routes the paths the app opens, only its own, and loads one it could not route", async () => {
    const { installDesktopOpener } = await load();
    const browser = {};
    page(browser);
    installDesktopOpener(async () => undefined);
    expect(browser).toEqual({});

    const own: Partial<Window> = { ...inApp };
    const links = page(own);
    const went: string[] = [];
    installDesktopOpener(async (path) => {
        went.push(path);
        if (path === `/gone`) {
            throw new Error(`no route`);
        }
    });
    const quiet = jest.spyOn(console, `error`).mockImplementation(() => undefined);
    // A browser reads a backslash as a slash, so `/\` is another host too.
    for (const path of [`/?sandbox=cm2research`, `//elsewhere.example/x`, `/\\elsewhere.example`, `https://elsewhere.example/`, `setup`, `/gone`]) {
        own.__INTENTIC_OPEN__?.(path);
        // oxlint-disable-next-line no-await-in-loop -- each path routed before the next
        await Promise.resolve();
    }
    quiet.mockRestore();
    expect(went).toEqual([`/?sandbox=cm2research`, `/gone`]);
    expect(links()).toEqual([`/gone`]);
});
