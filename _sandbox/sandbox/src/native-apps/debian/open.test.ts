import { kindOfWindow } from "./open.js";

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
