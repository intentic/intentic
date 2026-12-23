import { kindOfWindow, newOpenLog, readOpenLog } from "./open.js";

describe("kindOfWindow", () => {
    test("reads a normal window with no owner as the app's main one", () => {
        expect(kindOfWindow("_NET_WM_WINDOW_TYPE(ATOM) = _NET_WM_WINDOW_TYPE_NORMAL\nWM_TRANSIENT_FOR:  not found.\n")).toBe("main");
        expect(kindOfWindow("_NET_WM_WINDOW_TYPE:  not found.\nWM_TRANSIENT_FOR:  not found.\n")).toBe("main");
    });

    test("reads a splash, and a dialog or a window owned by another as no main window", () => {
        expect(kindOfWindow("_NET_WM_WINDOW_TYPE(ATOM) = _NET_WM_WINDOW_TYPE_SPLASH\n")).toBe("splash");
        expect(kindOfWindow("_NET_WM_WINDOW_TYPE(ATOM) = _NET_WM_WINDOW_TYPE_DIALOG\n")).toBe("dialog");
        expect(kindOfWindow("_NET_WM_WINDOW_TYPE(ATOM) = _NET_WM_WINDOW_TYPE_NORMAL\nWM_TRANSIENT_FOR(WINDOW): window id # 0x1000006\n")).toBe("dialog");
    });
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
