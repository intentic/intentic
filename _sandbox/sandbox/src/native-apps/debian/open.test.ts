import { kindOfWindow, newOpenLog, readOpenLog } from "./open.js";

test.each([
    ["_NET_WM_WINDOW_TYPE(ATOM) = _NET_WM_WINDOW_TYPE_NORMAL\nWM_TRANSIENT_FOR:  not found.\n", "main"],
    ["_NET_WM_WINDOW_TYPE:  not found.\nWM_TRANSIENT_FOR:  not found.\n", "main"],
    ["_NET_WM_WINDOW_TYPE(ATOM) = _NET_WM_WINDOW_TYPE_SPLASH\n", "splash"],
    ["_NET_WM_WINDOW_TYPE(ATOM) = _NET_WM_WINDOW_TYPE_DIALOG\n", "dialog"],
    ["_NET_WM_WINDOW_TYPE(ATOM) = _NET_WM_WINDOW_TYPE_NORMAL\nWM_TRANSIENT_FOR(WINDOW): window id # 0x1000006\n", "dialog"],
] as const)("%j is the app's %s window", (xprop, kind) => {
    expect(kindOfWindow(xprop)).toBe(kind);
});

describe("newOpenLog", () => {
    test("gives each start an empty log only its owner reads, and answers what the last one wrote", async () => {
        const first = await newOpenLog("Some/App");
        await first.writeFile("first");
        expect((await first.stat()).mode & 0o777).toBe(0o600);
        await first.close();
        expect(await readOpenLog("Some/App")).toBe("first");

        const second = await newOpenLog("Some/App");
        await second.writeFile("second");
        await second.close();
        expect(await readOpenLog("Some/App")).toBe("second");
        expect(await readOpenLog("Never started")).toBe("");
    });
});
