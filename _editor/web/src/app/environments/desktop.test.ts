import { freshImport } from "@intentic/testing/bun";
import { type DesktopRosterEntry, desktopRosterLink, ROSTER_IMAGE_MAX, ROSTER_IMAGES_BUDGET } from "./desktopRoster";

/* The page's window, as the module reads it: a browser's until a test marks it as the app's (`__INTENTIC_DESKTOP__`). */
interface FakeWindow {
    __INTENTIC_DESKTOP__?: unknown;
    __INTENTIC_OPEN__?: (path: string) => void;
    __INTENTIC_SANDBOX_FACE__?: true;
    close?: () => void;
    focus?: () => void;
    resizeTo?: (width: number, height: number) => void;
    outerHeight?: number;
}

const fakeWindow = (): FakeWindow => (globalThis as { window: FakeWindow }).window;

/* The sync handoff's whole payload is two sender-chosen values the Rust side trusts only from the app's own window (setup_link.rs). */
const load = (): Promise<typeof import("./desktop")> => {
    (globalThis as { window?: FakeWindow }).window = {};
    return freshImport<typeof import("./desktop")>("./desktop", import.meta.url);
};

test("the sync link carries the sandbox url and pairing token, encoded", async () => {
    const { desktopSyncLink } = await load();
    const link = desktopSyncLink({ url: `https://sandbox-abc.example.dev`, pair: `tok+/=123`, name: `My Sandbox` });
    const parsed = new URL(link);
    expect(parsed.protocol).toBe(`intentic:`);
    expect(parsed.host).toBe(`sync`);
    expect(parsed.searchParams.get(`url`)).toBe(`https://sandbox-abc.example.dev`);
    expect(parsed.searchParams.get(`pair`)).toBe(`tok+/=123`);
    expect(parsed.searchParams.get(`name`)).toBe(`My Sandbox`);
});

test("flags ride only when set, and a folder never does", async () => {
    const { desktopSyncLink } = await load();
    const bare = new URL(desktopSyncLink({ url: `https://s.example`, pair: `t` }));
    expect(bare.searchParams.get(`takeover`)).toBeNull();
    expect(bare.searchParams.get(`mirror`)).toBeNull();
    expect(bare.searchParams.get(`name`)).toBeNull();
    expect(bare.searchParams.get(`dir`)).toBeNull();

    const full = new URL(desktopSyncLink({ url: `https://s.example`, pair: `t`, takeover: true, mirror: true }));
    expect(full.searchParams.get(`takeover`)).toBe(`1`);
    expect(full.searchParams.get(`mirror`)).toBe(`1`);
});

/* A project setup names where the app's own folder lands in the sandbox; a folder the page made up never rides beside it. */
test("the setup link carries a project in place of a sync folder, and a blank one not at all", async () => {
    const { desktopSetupLink } = await load();
    const project = new URL(desktopSetupLink({ code: `abc`, sandboxId: `sbx_7`, name: `My App`, project: `My-App`, syncDir: `~/intentic/my-app-7` }));
    expect([...project.searchParams]).toEqual([
        [`code`, `abc`],
        [`sandbox`, `sbx_7`],
        [`name`, `My App`],
        [`project`, `My-App`],
    ]);
    expect(new URL(desktopSetupLink({ code: `abc`, sandboxId: `sbx_7`, profile: `desk` })).searchParams.get(`profile`)).toBe(`desk`);
    expect(new URL(desktopSetupLink({ code: `abc`, sandboxId: `sbx_7` })).searchParams.has(`profile`)).toBe(false);
    // Home draws the install itself, so it asks the app to keep it out of sight; nothing else does.
    expect(new URL(desktopSetupLink({ code: `abc`, sandboxId: `sbx_7`, stay: true })).searchParams.get(`stay`)).toBe(`1`);
    expect(new URL(desktopSetupLink({ code: `abc`, sandboxId: `sbx_7`, stay: false })).searchParams.has(`stay`)).toBe(false);
    const blank = new URL(desktopSetupLink({ code: `abc`, project: ``, syncDir: `~/intentic/work-7` }));
    expect([...blank.searchParams]).toEqual([
        [`code`, `abc`],
        [`syncDir`, `~/intentic/work-7`],
    ]);
});

/* THE LOOK THE READER ARRIVED IN rides the sign-in handoff, and only when there is one. */
test("the auth handoff carries the profile when the browser has one", async () => {
    const { desktopAuthLink } = await load();
    const bare = new URL(desktopAuthLink(`row+1`, `nonce`));
    expect(bare.host).toBe(`auth`);
    expect(bare.searchParams.get(`handoff`)).toBe(`row+1`);
    expect(bare.searchParams.get(`state`)).toBe(`nonce`);
    expect(bare.searchParams.get(`profile`)).toBeNull();
    expect(new URL(desktopAuthLink(`row`, `nonce`, `desk`)).searchParams.get(`profile`)).toBe(`desk`);
});

test("the scheme is announced only inside the app", async () => {
    const { announceDesktopMode } = await load();
    const location = { href: `` };
    (globalThis as { location?: unknown }).location = location;
    (globalThis as { document?: unknown }).document = { readyState: `complete` };
    // A browser has no app to tell.
    announceDesktopMode(`light`);
    expect(location.href).toBe(``);
    fakeWindow().__INTENTIC_DESKTOP__ = { version: `1.0.0`, installId: `id`, update: null };
    announceDesktopMode(`light`);
    expect(location.href).toBe(`intentic://window?do=mode&mode=light`);
});

/* A POPUP'S SCRIPT MAY CLOSE, RAISE AND RESIZE ITS OWN WINDOW; a window of the app is never a popup, so there each is a link. */
test("a browser window is closed, raised and widened by the page itself", async () => {
    const { closeOwnWindow, raiseOwnWindow, widenOwnWindow } = await load();
    const location = { href: `` };
    (globalThis as { location?: unknown }).location = location;
    (globalThis as { document?: unknown }).document = { readyState: `complete` };
    const own = fakeWindow();
    own.close = jest.fn();
    own.focus = jest.fn();
    own.resizeTo = jest.fn();
    own.outerHeight = 700;

    closeOwnWindow();
    raiseOwnWindow();
    widenOwnWindow(1279.6);

    expect(own.close).toHaveBeenCalledTimes(1);
    expect(own.focus).toHaveBeenCalledTimes(1);
    // Whole pixels at the height the window already has: only the width was asked for.
    expect(own.resizeTo).toHaveBeenCalledWith(1280, 700);
    expect(location.href).toBe(``);
});

// Every address the page is sent to, in order: what the app's navigation handler would see.
const recordedLocation = () => {
    const sent: string[] = [];
    (globalThis as { location?: unknown }).location = {
        get href(): string {
            return sent.at(-1) ?? ``;
        },
        set href(link: string) {
            sent.push(link);
        },
    };
    (globalThis as { document?: unknown }).document = { readyState: `complete` };
    return { sent };
};

test("a window of the app is closed, raised and widened by the app, one link each", async () => {
    const { closeOwnWindow, raiseOwnWindow, widenOwnWindow } = await load();
    const { sent } = recordedLocation();
    const own = fakeWindow();
    own.__INTENTIC_DESKTOP__ = { version: `1.0.0`, installId: `id`, update: null, frameless: true };
    own.close = jest.fn();
    own.focus = jest.fn();
    own.resizeTo = jest.fn();
    jest.useFakeTimers();
    try {
        closeOwnWindow();
        raiseOwnWindow();
        widenOwnWindow(1279.6);
        jest.advanceTimersByTime(1_000);
    } finally {
        jest.useRealTimers();
    }

    expect(sent).toEqual([`intentic://window?do=close`, `intentic://window?do=raise`, `intentic://window?do=fit&width=1280`]);
    // Nothing is asked of a window that would ignore it.
    expect(own.close).not.toHaveBeenCalled();
    expect(own.focus).not.toHaveBeenCalled();
    expect(own.resizeTo).not.toHaveBeenCalled();
});

/* NO WEBVIEW TAKES ITS WINDOW TO FULL SCREEN WITH THE PAGE, so the page says each change and the app does it. */
test("the app's window follows the page into full screen and out, and a browser is left to do it itself", async () => {
    const { installDesktopFullscreen } = await load();
    const { sent } = recordedLocation();
    const listeners = new Map<string, () => void>();
    interface FakeDocument {
        readyState: string;
        fullscreenElement: object | null;
        addEventListener: (type: string, listener: () => void) => void;
    }
    const page: FakeDocument = {
        readyState: `complete`,
        fullscreenElement: null,
        addEventListener: (type, listener) => listeners.set(type, listener),
    };
    // SAFETY: the module reads only `readyState`, `fullscreenElement` and `addEventListener` off the document here.
    (globalThis as { document?: FakeDocument }).document = page;

    installDesktopFullscreen();
    expect(listeners.size).toBe(0);

    fakeWindow().__INTENTIC_DESKTOP__ = { version: `1.0.0`, installId: `id`, update: null, frameless: true };
    installDesktopFullscreen();
    jest.useFakeTimers();
    try {
        // A slideshow in the office editor's frame: the frame element is this document's fullscreen element.
        page.fullscreenElement = {};
        listeners.get(`fullscreenchange`)?.();
        page.fullscreenElement = null;
        listeners.get(`fullscreenchange`)?.();
        jest.advanceTimersByTime(1_000);
    } finally {
        jest.useRealTimers();
    }
    expect(sent).toEqual([`intentic://window?do=fullscreen&value=1`, `intentic://window?do=fullscreen&value=0`]);
});

/* WEBKIT KEEPS ONLY THE LAST ADDRESS SET IN ONE TASK: links sent together leave one per task, a beat apart, in order. */
test("links sent together reach the app one at a time, the first at once", async () => {
    const { openDesktopLink } = await load();
    const { sent } = recordedLocation();
    jest.useFakeTimers();
    try {
        openDesktopLink(`intentic://window?do=ready`);
        openDesktopLink(`intentic://window?do=mode&mode=dark`);
        openDesktopLink(`intentic://window?do=dirty&value=1`);
        expect(sent).toEqual([`intentic://window?do=ready`]);
        jest.advanceTimersByTime(49);
        expect(sent).toEqual([`intentic://window?do=ready`]);
        jest.advanceTimersByTime(1);
        expect(sent).toEqual([`intentic://window?do=ready`, `intentic://window?do=mode&mode=dark`]);
        jest.advanceTimersByTime(1_000);
        expect(sent).toEqual([`intentic://window?do=ready`, `intentic://window?do=mode&mode=dark`, `intentic://window?do=dirty&value=1`]);
        // Once the queue is empty, the next link leaves at once again.
        openDesktopLink(`intentic://window?do=raise`);
        expect(sent.at(-1)).toBe(`intentic://window?do=raise`);
    } finally {
        jest.useRealTimers();
    }
});

/* THIS COMPUTER, ASKED FOR BY NAME (setup_link.rs `LauncherTo`): its folder from the switcher and every way back, its
   agents from Home's first run, each wearing the workspace's rail when the press says it. */
test("This computer is asked for at its folder, or at its agents, with the rail the workspace had", async () => {
    const { openThisComputer } = await load();
    const { sent } = recordedLocation();
    jest.useFakeTimers();
    try {
        openThisComputer();
        openThisComputer(`folded`);
        openThisComputer(`unrolled`, `agents`);
        jest.advanceTimersByTime(1_000);
    } finally {
        jest.useRealTimers();
    }
    expect(sent).toEqual([`intentic://launcher?to=files`, `intentic://launcher?to=files&rail=folded`, `intentic://launcher?to=agents&rail=unrolled`]);
});

/* THE LOOK RIDES BESIDE THE SCHEME, so the app hands the reader's look to the next page it builds (windows.rs). */
test("the look the reader keeps is announced beside the scheme", async () => {
    const { announceDesktopMode } = await load();
    const { sent } = recordedLocation();
    fakeWindow().__INTENTIC_DESKTOP__ = { version: `1.0.0`, installId: `id`, update: null };
    announceDesktopMode(`dark`, `sanctum`);
    expect(sent).toEqual([`intentic://window?do=mode&mode=dark&look=sanctum`]);
});

/* THE ACCOUNT'S SANDBOXES, handed to the app for its local windows: one row each, in a shape the app takes whole. */
test("the roster link carries each sandbox's id, name, place and whether it is shared, and nothing else", async () => {
    const link = new URL(
        desktopRosterLink([
            { id: `cm9x_01`, name: `Shop & API`, place: `cloud`, shared: false },
            { id: `b-2`, name: `Kasia's`, place: `shared`, shared: true },
        ]),
    );
    expect(`${link.protocol}//${link.host}`).toBe(`intentic://roster`);
    expect(JSON.parse(link.searchParams.get(`list`) ?? ``)).toEqual([
        { id: `cm9x_01`, name: `Shop & API`, place: `cloud`, shared: false },
        { id: `b-2`, name: `Kasia's`, place: `shared`, shared: true },
    ]);
});

// (2026-11-09) A logo rides as the small thumbnail the device remembers; a large one, or anything that is not an image
// data URL, is left out of its row, and so is every logo past the link's budget.
test("the roster link carries small logos within its budget, and leaves the rest out", async () => {
    const small = `data:image/webp;base64,${`A`.repeat(1_000)}`;
    const half = `data:image/webp;base64,${`B`.repeat(ROSTER_IMAGE_MAX - 30)}`;
    const many = Array.from({ length: Math.ceil(ROSTER_IMAGES_BUDGET / half.length) + 1 }, (_, index) => ({
        id: `fill-${index}`,
        name: `Fill`,
        place: `own`,
        shared: false,
        image: half,
    }));
    const sent: DesktopRosterEntry[] = JSON.parse(
        new URL(
            desktopRosterLink([
                { id: `small`, name: `Small`, place: `own`, shared: false, image: small },
                { id: `huge`, name: `Huge`, place: `own`, shared: false, image: `data:image/png;base64,${`C`.repeat(ROSTER_IMAGE_MAX)}` },
                { id: `remote`, name: `Remote`, place: `own`, shared: false, image: `https://example.com/logo.png` },
                ...many,
            ]),
        ).searchParams.get(`list`) ?? ``,
    );
    expect(sent.slice(0, 3)).toEqual([
        { id: `small`, name: `Small`, place: `own`, shared: false, image: small },
        { id: `huge`, name: `Huge`, place: `own`, shared: false },
        { id: `remote`, name: `Remote`, place: `own`, shared: false },
    ]);
    const carried = sent.filter((row) => row.image !== undefined);
    expect(carried.reduce((total, row) => total + (row.image?.length ?? 0), 0)).toBeLessThanOrEqual(ROSTER_IMAGES_BUDGET);
    expect(sent.at(-1)).toEqual({ id: `fill-${many.length - 1}`, name: `Fill`, place: `own`, shared: false });
});

// The app drops a whole list for one row it cannot take (setup_link.rs `is_roster_entry`), so the page meets its rules.
test("a row the app would refuse is mended or left out, never sent as it is", async () => {
    const ZS = `ż`.repeat(199);
    const rows: unknown = JSON.parse(
        new URL(
            desktopRosterLink([
                { id: `../escape`, name: `Out`, place: `own`, shared: false },
                { id: `tabs`, name: ` a\tb\n `, place: `own`, shared: false },
                { id: `blank`, name: `\u0007`, place: `own`, shared: false },
                { id: `long`, name: `${ZS}😀😀`, place: `own`, shared: false },
            ]),
        ).searchParams.get(`list`) ?? ``,
    );
    expect(rows).toEqual([
        { id: `tabs`, name: `a b`, place: `own`, shared: false },
        { id: `blank`, name: `blank`, place: `own`, shared: false },
        // Cut at 200 characters, between two of them: the emoji is whole or absent.
        { id: `long`, name: `${ZS}😀`, place: `own`, shared: false },
    ]);
});

// Who is signed in rides beside the list, for the local window's rail: an address always, a name and an https avatar
// when there are any; an uploaded avatar (a data URL) and an address the app would refuse are not sent.
test("the account rides beside the sandboxes, in the shape the app takes", async () => {
    const accountOf = (link: string): string | null => new URL(link).searchParams.get(`account`);
    expect([
        accountOf(desktopRosterLink([], { email: `ada@example.com`, name: ` Ada\tL `, image: `https://lh3.example.com/a.png` })),
        accountOf(desktopRosterLink([], { email: `ada@example.com`, name: ``, image: `data:image/png;base64,AAAA` })),
        accountOf(desktopRosterLink([], { email: `ada@example.com`, name: null, image: `http://lh3.example.com/a.png` })),
        accountOf(desktopRosterLink([], { email: `not an address`, name: `Ada` })),
        accountOf(desktopRosterLink([])),
    ]).toEqual([
        JSON.stringify({ email: `ada@example.com`, name: `Ada L`, image: `https://lh3.example.com/a.png` }),
        JSON.stringify({ email: `ada@example.com` }),
        JSON.stringify({ email: `ada@example.com` }),
        null,
        null,
    ]);
});

// The app's face on this computer's sandboxes lists what runs here, not the account's: a roster from it would read every
// sandbox on another computer as one the account no longer has (2026-12-18).
test("the app's face on this computer's sandboxes tells the app no roster", async () => {
    const { announceDesktopRoster } = await load();
    const { sent } = recordedLocation();
    fakeWindow().__INTENTIC_DESKTOP__ = { version: `1.0.0`, installId: `id`, update: null };
    fakeWindow().__INTENTIC_SANDBOX_FACE__ = true;
    announceDesktopRoster([{ id: `s1`, name: `Shop`, place: `own`, shared: false }], { email: `ada@example.com` });
    expect(sent).toEqual([]);
});

test("the roster is told to the app only inside it, and only when it changed", async () => {
    const { announceDesktopRoster } = await load();
    const { sent } = recordedLocation();
    const shop = { id: `s1`, name: `Shop`, place: `cloud`, shared: false };
    // A browser has no app to tell.
    announceDesktopRoster([shop]);
    expect(sent).toEqual([]);
    fakeWindow().__INTENTIC_DESKTOP__ = { version: `1.0.0`, installId: `id`, update: null };
    jest.useFakeTimers();
    try {
        announceDesktopRoster([shop], { email: `ada@example.com` });
        announceDesktopRoster([{ ...shop }], { email: `ada@example.com` });
        jest.advanceTimersByTime(1_000);
        // The same rows under another account is a change.
        announceDesktopRoster([shop], { email: `bo@example.com` });
        jest.advanceTimersByTime(1_000);
        // A sign-out's empty list, with nobody signed in, is a change like any other.
        announceDesktopRoster([]);
        jest.advanceTimersByTime(1_000);
    } finally {
        jest.useRealTimers();
    }
    expect(sent.map((link) => [new URL(link).searchParams.get(`list`), new URL(link).searchParams.get(`account`)])).toEqual([
        [JSON.stringify([shop]), JSON.stringify({ email: `ada@example.com` })],
        [JSON.stringify([shop]), JSON.stringify({ email: `bo@example.com` })],
        [`[]`, null],
    ]);
});

/* THE APP TAKING A LOADED PAGE TO A PATH WITHOUT A RELOAD (windows.rs `open_in_place`). */
test("the page registers its opener only inside the app, and routes only its own paths", async () => {
    const { installDesktopOpener } = await load();
    const went: string[] = [];
    const go = async (path: string): Promise<void> => {
        went.push(path);
    };
    // A browser has no app to call it.
    installDesktopOpener(go);
    expect(fakeWindow()).toEqual({});

    fakeWindow().__INTENTIC_DESKTOP__ = { version: `1.0.0`, installId: `id`, update: null };
    installDesktopOpener(go);
    const open = fakeWindow().__INTENTIC_OPEN__;
    open?.(`/?sandbox=cm2research`);
    open?.(`/setup`);
    // Not a path of this page: another host, or no root at all.
    open?.(`//elsewhere.example/x`);
    // A browser reads the backslash as a slash, so this is `//elsewhere.example` too, and the load fallback would go there.
    open?.(`/\\elsewhere.example`);
    open?.(`https://elsewhere.example/`);
    open?.(`setup`);
    expect(went).toEqual([`/?sandbox=cm2research`, `/setup`]);
});

test("a path the page could not route in place is loaded, as the app would have loaded it", async () => {
    const { installDesktopOpener } = await load();
    const { sent } = recordedLocation();
    fakeWindow().__INTENTIC_DESKTOP__ = { version: `1.0.0`, installId: `id`, update: null };
    const quiet = jest.spyOn(console, `error`).mockImplementation(() => undefined);
    installDesktopOpener(() => Promise.reject(new Error(`no route`)));
    fakeWindow().__INTENTIC_OPEN__?.(`/?sandbox=gone`);
    await Promise.resolve();
    await Promise.resolve();
    quiet.mockRestore();
    expect(sent).toEqual([`/?sandbox=gone`]);
});
