import { type AppWindowsPlace, faceOfWindow, type HeirTimes, rememberWindow, type WindowFace, windowHeir } from "./app-windows.js";

test.each([
    ["_NET_WM_WINDOW_TYPE(ATOM) = _NET_WM_WINDOW_TYPE_NORMAL\nWM_TRANSIENT_FOR:  not found.\n", "main", false],
    ["_NET_WM_WINDOW_TYPE:  not found.\nWM_TRANSIENT_FOR:  not found.\nWM_NORMAL_HINTS:  not found.\n", "main", false],
    ["_NET_WM_WINDOW_TYPE(ATOM) = _NET_WM_WINDOW_TYPE_SPLASH\n", "splash", false],
    ["_NET_WM_WINDOW_TYPE(ATOM) = _NET_WM_WINDOW_TYPE_DIALOG\n", "dialog", false],
    ["_NET_WM_WINDOW_TYPE(ATOM) = _NET_WM_WINDOW_TYPE_NORMAL\nWM_TRANSIENT_FOR(WINDOW): window id # 0x1000006\n", "dialog", false],
    [
        "WM_NORMAL_HINTS(WM_SIZE_HINTS):\n\t\tprogram specified minimum size: 300 by 350\n\t\tprogram specified maximum size: 300 by 350\n",
        "main",
        true,
    ],
    [
        "WM_NORMAL_HINTS(WM_SIZE_HINTS):\n\t\tprogram specified minimum size: 300 by 350\n\t\tprogram specified maximum size: 1300 by 350\n",
        "main",
        false,
    ],
] as const)("%j is the app's %s window, of one size: %p", (xprop, kind, fixed) => {
    expect(faceOfWindow(xprop)).toEqual({ kind, fixed });
});

/* The window a view goes on to when its own closes, over a desktop in memory: Discord's updater and its real window, an
   editor's two windows side by side, another program's window. */

const TIMES: HeirTimes = { passing: 200, replaced: 60, look: 5 };
const MAIN: WindowFace = { kind: "main", fixed: false };
const SPLASH: WindowFace = { kind: "main", fixed: true };

interface Shown {
    readonly pid: number;
    readonly group: number;
    readonly face: WindowFace;
}

// Ids are kept per process life (rememberWindow), so each desktop hands out its own.
let nextId = 0x100000;
const desktop = () => {
    const windows = new Map<string, Shown>();
    const listeners = new Set<() => void>();
    const running = new Set<number>();
    const tell = (): void => {
        for (const listener of listeners) {
            listener();
        }
    };
    const place: AppWindowsPlace = {
        windows: async () => [...windows].map(([id, { pid }]) => ({ id, pid })),
        face: async (id) => windows.get(id)?.face ?? { kind: "dialog", fixed: false },
        groupOf: async (pid) => [...windows.values()].find((each) => each.pid === pid)?.group,
        running: ({ pid, group }) => running.has(pid) || (group !== undefined && running.has(group)),
        listed: () => [...windows.keys()].map(Number),
        onWindows: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
    return {
        place,
        listeners,
        opens: (shown: Shown, id = `0x${(nextId++).toString(16)}`): string => {
            windows.set(id, shown);
            running.add(shown.pid);
            tell();
            return id;
        },
        closes: (id: string): void => {
            windows.delete(id);
            tell();
        },
        ends: (pid: number) => running.delete(pid),
    };
};
const learnt = () => new Promise((resolve) => setImmediate(resolve));

test("an updater of one size gives way to the app's real window, which comes after it closed", async () => {
    const desk = desktop();
    desk.opens({ pid: 90, group: 90, face: MAIN });
    const updater = desk.opens({ pid: 70, group: 70, face: SPLASH });
    const heir = windowHeir(desk.place, updater, TIMES);
    await learnt();
    desk.closes(updater);
    expect(heir.hopeful()).toBe(true);
    const next = heir.next();
    setTimeout(() => desk.opens({ pid: 70, group: 70, face: { kind: "splash", fixed: true } }), 10);
    let real = "";
    setTimeout(() => {
        real = desk.opens({ pid: 70, group: 70, face: MAIN });
    }, 90);
    expect(await next).toBe(real);
    expect(real).not.toBe("");
});

test("one closed before anyone looked is known from its start, and another process of that start's group carries on", async () => {
    const desk = desktop();
    const updater = desk.opens({ pid: 70, group: 69, face: SPLASH });
    rememberWindow(updater, { pid: 70, group: 69 }, SPLASH);
    desk.closes(updater);
    desk.ends(70);
    const real = desk.opens({ pid: 71, group: 69, face: MAIN });
    expect(await windowHeir(desk.place, updater, TIMES).next()).toBe(real);
});

test.each([
    ["a passing window", SPLASH],
    ["a main window, replaced as it closed", MAIN],
] as const)("the app's next window may have the id of %s, which X gave it again", async (_what, face) => {
    const desk = desktop();
    const first = desk.opens({ pid: 70, group: 69, face });
    rememberWindow(first, { pid: 70, group: 69 }, face);
    const heir = windowHeir(desk.place, first, TIMES);
    await learnt();
    desk.closes(first);
    desk.opens({ pid: 71, group: 69, face: MAIN }, first);
    expect(await heir.next()).toBe(first);
});

test("an app's second window, open beside the first all along, is not what the first's view goes on to", async () => {
    const desk = desktop();
    const first = desk.opens({ pid: 70, group: 70, face: MAIN });
    const second = desk.opens({ pid: 70, group: 70, face: MAIN });
    const heir = windowHeir(desk.place, first, TIMES);
    await learnt();
    desk.closes(first);
    expect(await heir.next()).toBeUndefined();
    // One that comes up as the other closes has taken its place.
    const again = windowHeir(desk.place, second, TIMES);
    await learnt();
    const third = desk.opens({ pid: 70, group: 70, face: MAIN });
    desk.closes(second);
    expect(await again.next()).toBe(third);
});

test("an app that ended has no next window, and another program's window is not it", async () => {
    const desk = desktop();
    const updater = desk.opens({ pid: 70, group: 70, face: SPLASH });
    const heir = windowHeir(desk.place, updater, TIMES);
    await learnt();
    desk.closes(updater);
    desk.opens({ pid: 90, group: 70, face: MAIN });
    desk.ends(70);
    expect(heir.hopeful()).toBe(false);
    expect(await heir.next()).toBeUndefined();
    expect(await windowHeir(desk.place, "0x7", TIMES).next()).toBeUndefined();
});

test("a view that closed stops looking and listening", async () => {
    const desk = desktop();
    const updater = desk.opens({ pid: 70, group: 70, face: SPLASH });
    const heir = windowHeir(desk.place, updater, { ...TIMES, passing: 60_000 });
    await learnt();
    desk.closes(updater);
    const next = heir.next();
    heir.stop();
    expect(await next).toBeUndefined();
    expect(desk.listeners.size).toBe(0);
});
