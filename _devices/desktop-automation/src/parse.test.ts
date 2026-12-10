import {
    appClassOf,
    focusRefusal,
    isWindowId,
    looksLikeUrl,
    parseDisplaysJson,
    parseElementTreeJson,
    parseSessionJson,
    parseSwayOutputs,
    parseSwayTree,
    parseWindowsJson,
    parseWmctrl,
    parseXrandrMonitors,
    parseXwininfoTree,
    roleOf,
    withAbsoluteBounds,
} from "./parse.js";
import { DesktopError } from "./types.js";

/* Reading a platform's window list. */

const WMCTRL = [
    "0x03400007  0 4242   0    0    1920 1080 code.Code            box  intentic — device.ts — Visual Studio Code",
    "0x02a00003  0 1337   100  50   1280 720  google-chrome.Google-chrome box  Inbox (12) — Gmail",
    "0x01000002  0 999    0    0    400  300  Navigator.Firefox    box  ",
].join("\n");

test("a wmctrl class with a parenthesised instance keeps the host out of the title", () => {
    const [chromium, after] = parseWmctrl(
        [
            "0x01e00004  0 812    0    0    1280 800  chromium-browser (/tmp/a11y-test/ch-e2e).Chromium-browser  45e5f100898c Pressed Grace Hopper - Google Chrome for Testing",
            "0x01a00003  0 700    0    0    400  300  N/A  box  (untitled) notes.txt",
        ].join("\n"),
    );
    expect(chromium?.app).toBe("Chromium-browser");
    expect(chromium?.title).toBe("Pressed Grace Hopper - Google Chrome for Testing");
    expect(chromium?.pid).toBe(812);
    expect(after?.app).toBe("N/A");
    expect(after?.title).toBe("(untitled) notes.txt");
});

// The shapes CodeQL found the old one-regex parser took polynomial time on: read at once, or the test times out.
test("a long crafted wmctrl line is read without backtracking", () => {
    const hostless = `0x01  0 1 0 0 1 1 ${"!\t(\t)".repeat(20_000)}`;
    const padded = `0x02  0 1 0 0 1 1 ${"!\t".repeat(20_000)}x`;
    const windows = parseWmctrl(`${hostless}\n${padded}`);
    expect(windows.map((window) => window.id)).toEqual(["0x02"]);
    expect(windows[0]?.title.endsWith("!\tx")).toBe(true);
});

test("wmctrl rows keep the whole title, spaces, dashes and all", () => {
    const windows = parseWmctrl(WMCTRL);
    expect(windows).toHaveLength(3);
    expect(windows[0]?.title).toBe("intentic — device.ts — Visual Studio Code");
    expect(windows[1]?.title).toBe("Inbox (12) — Gmail");
});

test("the app is the recognisable half of the WM class", () => {
    const windows = parseWmctrl(WMCTRL);
    expect(windows.map((window) => window.app)).toEqual(["Code", "Google-chrome", "Firefox"]);
});

test("a Wine window keeps its program's name, dots and all, rather than the `exe` after the last dot", () => {
    expect(appClassOf("7zfm.exe.7zFM.exe")).toBe("7zFM.exe");
    expect(appClassOf("notepad++.exe.notepad++.exe")).toBe("notepad++.exe");
    expect(appClassOf("code.Code")).toBe("Code");
    expect(appClassOf("Navigator.firefox")).toBe("firefox");
    expect(appClassOf("xterm")).toBe("xterm");
});

test("geometry comes through as numbers, ready to click the middle of", () => {
    const [, chrome] = parseWmctrl(WMCTRL);
    expect(chrome?.bounds).toEqual({ x: 100, y: 50, width: 1280, height: 720 });
});

// wmctrl prints hex ids, xdotool answers in decimal — the same window, and it must be recognised as focused.
test("the focused window is matched across hex and decimal spellings", () => {
    const windows = parseWmctrl(WMCTRL, String(0x03400007));
    expect(windows.filter((window) => window.focused).map((window) => window.app)).toEqual(["Code"]);
});

// How a program the sandbox started finds its own windows: wmctrl's pid column is the window's _NET_WM_PID.
test("each window names the process that owns it, and one wmctrl reports as 0 names none", () => {
    expect(parseWmctrl(WMCTRL).map((window) => window.pid)).toEqual([4242, 1337, 999]);
    const [old] = parseWmctrl("0x00a00001  0 0      10   10   200  100  xmessage.Xmessage    box  hello");
    expect(old).not.toHaveProperty("pid");
});

test("an untitled window still lists, and junk lines are skipped", () => {
    const windows = parseWmctrl(`${WMCTRL}\ngarbage\n\n`);
    expect(windows).toHaveLength(3);
    expect(windows[2]?.title).toBe("");
});

const SWAY = JSON.stringify({
    id: 1,
    nodes: [
        {
            id: 2,
            nodes: [
                {
                    id: 3,
                    name: "workspace 1",
                    nodes: [
                        { id: 10, name: "Firefox — Gmail", app_id: "firefox", rect: { x: 0, y: 0, width: 1920, height: 1040 }, focused: true },
                        {
                            id: 11,
                            name: "Alacritty",
                            window_properties: { class: "Alacritty" },
                            rect: { x: 0, y: 0, width: 960, height: 520 },
                            focused: false,
                        },
                    ],
                    floating_nodes: [{ id: 12, name: "Calculator", app_id: "gnome-calculator", rect: { x: 40, y: 40, width: 300, height: 400 } }],
                },
            ],
        },
    ],
});

test("sway's tree is flattened to its leaves, tiled and floating alike", () => {
    const windows = parseSwayTree(SWAY);
    expect(windows.map((window) => window.title).toSorted()).toEqual(["Alacritty", "Calculator", "Firefox — Gmail"]);
    // A container that holds other windows is a split, not a window, whatever its name.
    expect(windows.map((window) => window.title)).not.toContain("workspace 1");
});

test("sway windows carry app id or X11 class, whichever they have", () => {
    const windows = parseSwayTree(SWAY);
    expect(windows.find((window) => window.title === "Firefox — Gmail")?.app).toBe("firefox");
    expect(windows.find((window) => window.title === "Alacritty")?.app).toBe("Alacritty");
    expect(windows.find((window) => window.focused)?.title).toBe("Firefox — Gmail");
});

// An empty list tells the agent nothing is open; a lister that answered garbage has said no such thing.
test("unparseable output is a DesktopError quoting it, not an empty desktop", () => {
    expect(() => parseSwayTree("not json")).toThrow(new DesktopError("swaymsg answered something that is not a window list: not json"));
    expect(() => parseWindowsJson("")).toThrow(new DesktopError("PowerShell answered something that is not a window list: nothing"));
    expect(parseWindowsJson("[]")).toEqual([]);
});

/* PowerShell emits one pipeline row as an object and multiple rows as an array. */
test("PowerShell's single-window output is read as a list", () => {
    const one = parseWindowsJson('{"id":"263248","title":"Untitled - Notepad","app":"notepad","x":0,"y":0,"width":800,"height":600,"focused":true}');
    expect(one).toHaveLength(1);
    expect(one[0]?.app).toBe("notepad");
    expect(one[0]?.focused).toBe(true);
});

test("PowerShell's many-window output is read the same way", () => {
    const many = parseWindowsJson(
        '[{"id":"1","title":"A","app":"a","x":0,"y":0,"width":10,"height":10,"focused":false},{"id":"2","title":"B","app":"b","x":1,"y":2,"width":3,"height":4,"focused":true}]',
    );
    expect(many.map((window) => window.id)).toEqual(["1", "2"]);
    expect(many[1]?.bounds).toEqual({ x: 1, y: 2, width: 3, height: 4 });
});

test("two top-level windows owned by one process remain two windows", () => {
    const windows = parseWindowsJson(
        '[{"id":"21","title":"Intentic","app":"intentic","x":0,"y":0,"width":800,"height":600,"focused":false},{"id":"22","title":"Set up a sandbox?","app":"intentic","x":100,"y":100,"width":400,"height":220,"focused":true}]',
    );
    expect(windows.map((window) => window.id)).toEqual(["21", "22"]);
    expect(windows.map((window) => window.app)).toEqual(["intentic", "intentic"]);
});

// A handle of 0 is a process without a real window; listing it would offer the agent something unfocusable.
test("windows without a usable handle are dropped", () => {
    expect(parseWindowsJson('{"id":"0","title":"ghost","app":"svchost"}')).toEqual([]);
});

test("what counts as something to OPEN rather than a program to run", () => {
    expect(looksLikeUrl("https://example.com")).toBe(true);
    expect(looksLikeUrl("www.example.com")).toBe(true);
    expect(looksLikeUrl("mailto:someone@example.com")).toBe(true);
    expect(looksLikeUrl("code")).toBe(false);
    expect(looksLikeUrl("/usr/bin/firefox")).toBe(false);
});

/* Reading the session, which is the read `windows()` cannot make: on the machine this was written for,. */

test("the foreground holder comes back even when it is the lock screen's own window", () => {
    const state = parseSessionJson('{"locked":true,"id":"66048","title":"Windows Default Lock Screen","app":"LockApp"}');
    expect(state?.locked).toBe(true);
    expect(state?.foreground).toEqual({ id: "66048", title: "Windows Default Lock Screen", app: "LockApp" });
});

test("a zero handle is Windows saying nobody, not a window to go looking for", () => {
    expect(parseSessionJson('{"locked":false,"id":"0","title":"","app":""}')).toEqual({ locked: false, foreground: undefined });
});

// The distinction the old doctor line could not draw: a machine nobody could read reported as an idle one.
test("output that is not the shape asked for is undefined, not an unlocked desktop", () => {
    expect(parseSessionJson("")).toBeUndefined();
    expect(parseSessionJson("Get-Process : Access is denied.")).toBeUndefined();
    expect(parseSessionJson('{"id":"12","title":"A","app":"a"}')).toBeUndefined();
});

test("a refusal on a locked session says that, rather than listing what it might have been", () => {
    const said = focusRefusal("1900772", 3, { locked: true, foreground: { id: "66048", title: "", app: "LockApp" } });
    expect(said).toContain("sign-in screen");
    expect(said).toContain("sign in on that machine");
    expect(said).not.toContain("full-screen app");
});

test("a refusal with the desktop unlocked names the window that kept the keyboard", () => {
    const said = focusRefusal("4242", 3, { locked: false, foreground: { id: "99", title: "Save changes?", app: "notepad" } });
    expect(said).toContain(`"Save changes?" [notepad]`);
});

test("an untitled holder is still named by its program", () => {
    expect(focusRefusal("4242", 3, { locked: false, foreground: { id: "99", title: "", app: "ApplicationFrameHost" } })).toContain(
        "an untitled window [ApplicationFrameHost]",
    );
});

test("nothing in the foreground reads as a window that is gone, not as a machine that refused", () => {
    expect(focusRefusal("4242", 3, { locked: false, foreground: undefined })).toContain("the window is gone");
});

// The only branch allowed to be vague, and it says so instead of dressing a failed read as a diagnosis.
test("a session that could not be read admits it", () => {
    expect(focusRefusal("4242", 3, undefined)).toContain("nothing here could read which window has it");
});

test("monitors are read from every lister, primary marked, geometry kept as given", () => {
    const xrandr = "Monitors: 2\n 0: +*DP-1 2560/597x1440/336+0+0  DP-1\n 1: +HDMI-1 1920/527x1080/296+2560+0  HDMI-1\n";
    expect(parseXrandrMonitors(xrandr)).toEqual([
        { name: "DP-1", primary: true, bounds: { x: 0, y: 0, width: 2560, height: 1440 } },
        { name: "HDMI-1", primary: false, bounds: { x: 2560, y: 0, width: 1920, height: 1080 } },
    ]);
    // What rog's two monitors answered, a single object when only one is plugged in.
    const windows = '[{"name":"\\\\\\\\.\\\\DISPLAY5","primary":false,"x":0,"y":0,"width":1920,"height":1200},{"name":"\\\\\\\\.\\\\DISPLAY6","primary":true,"x":1920,"y":0,"width":3840,"height":2160}]';
    expect(parseDisplaysJson(windows).map((display) => [display.primary, display.bounds.x, display.bounds.width])).toEqual([
        [false, 0, 1920],
        [true, 1920, 3840],
    ]);
    expect(parseDisplaysJson('{"name":"one","primary":true,"x":0,"y":0,"width":800,"height":600}')).toHaveLength(1);
    const sway = '[{"name":"eDP-1","active":true,"rect":{"x":0,"y":0,"width":1920,"height":1080}},{"name":"HDMI-A-1","active":false,"rect":{"x":0,"y":0,"width":0,"height":0}}]';
    expect(parseSwayOutputs(sway)).toEqual([{ name: "eDP-1", primary: true, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }]);
});

test("UI Automation's element rows become roles in English, actions from the patterns each offers, and no unaddressable row", () => {
    const tree = parseElementTreeJson(
        JSON.stringify({
            window: { id: "11273660", title: "mig", app: "Code", class: "Chrome_WidgetWin_1" },
            elements: [
                { id: "42.1", type: "ControlType.Button", name: "Close", x: 5691, y: 0, width: 69, height: 51, enabled: true, invoke: true, focusable: true, depth: 2 },
                { id: "42.2", type: "ControlType.CheckBox", name: "Wrap", value: "On", toggle: true, offscreen: true, x: 0, y: 0, width: 10, height: 10 },
                { id: "42.3", type: "ControlType.Edit", name: "Search", value: "", settable: true, enabled: false },
                { id: "", type: "ControlType.Pane", name: "nothing to find it by" },
            ],
            truncated: true,
        }),
    );
    expect(tree.window).toEqual({ id: "11273660", title: "mig", app: "Code" });
    expect(tree.truncated).toBe(true);
    expect(tree.elements.map((element) => [element.role, element.actions])).toEqual([
        ["button", ["invoke", "focus"]],
        ["check box", ["toggle"]],
        ["edit", ["set_value"]],
    ]);
    // Off screen keeps its id and actions, at no size: it can be acted on, not pointed at.
    expect(tree.elements[1]?.bounds).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    expect(tree.elements[2]?.enabled).toBe(false);
    expect(roleOf("ControlType.SplitButton")).toBe("split button");
    expect(() => parseElementTreeJson("Add-Type : cannot compile")).toThrow(DesktopError);
});

test("a window's exact place comes from xwininfo where wmctrl counted the frame twice", () => {
    // Under openbox (2026-10-05): wmctrl said 606,407; the client really starts at 605,389, below an 18 px title bar.
    const tree = parseXwininfoTree(
        [
            "  Root window id: 0x3c1 (the root window) (has no name)",
            '        0x400024 "xmessage": ("xmessage" "Xmessage")  71x68+1+18  +605+389',
            "                 0x40002a (has no name): ()  14x26+-1+-1  +-9+393",
        ].join("\n"),
    );
    expect(tree.get(0x400024)).toEqual({ x: 605, y: 389, width: 71, height: 68 });
    expect(tree.get(0x40002a)).toEqual({ x: -9, y: 393, width: 14, height: 26 });
    const [listed] = parseWmctrl("0x00400024  0 0      606  407  71   68   xmessage.Xmessage     host xmessage");
    expect(listed === undefined ? undefined : withAbsoluteBounds([listed], tree)[0]?.bounds).toEqual({ x: 605, y: 389, width: 71, height: 68 });
});

// Every backend puts a window id into a command (a PowerShell script, a sway command line, xdotool's arguments), so only
// the spellings the listers hand out pass: an HWND or a sway container (decimal), wmctrl's hex, cua-driver's pid:window.
test("a window id is one of the spellings the window lists hand out, and nothing else", () => {
    for (const id of ["132456", "-2147221222", "0x04600007", "0X04600007", "4242:17"]) {
        expect(isWindowId(id)).toBe(true);
    }
    for (const id of ["", "1$(calc)", "5] exec xterm; [con_id=5", "0x1 windowkill", "1:2:3", "--sync", "0x", "1.5", " 7", "7\n"]) {
        expect(isWindowId(id)).toBe(false);
    }
});
