import type { UiElement, WindowInfo } from "../types.js";
import { type DrawnShell, shellElements } from "./shell-elements.js";

/* A window of the app that draws the screen, on the second monitor and drawn at twice its page's size, beside one of
   another program's. */

const BROWSER: WindowInfo = { id: "7", title: "Intentic Browser 2", app: "intentic-browser", bounds: { x: 1920, y: 0, width: 2560, height: 1440 }, focused: true };
const TERMINAL: WindowInfo = { id: "9", title: "sh", app: "foot", bounds: { x: 0, y: 0, width: 800, height: 600 }, focused: false };

const control = (id: string, name: string, x: number, more: Partial<DrawnShell["elements"][number]> = {}): DrawnShell["elements"][number] => ({
    id,
    role: "button",
    name,
    x,
    y: 10,
    width: 40,
    height: 20,
    enabled: true,
    focused: false,
    actions: ["invoke"],
    ...more,
});

const SHELL: DrawnShell = {
    width: 1280,
    height: 720,
    elements: [control("a-1", "New tab", 100), control("a-2", "Search or type a URL", 200, { role: "edit", value: "", actions: ["set_value", "focus"] })],
    pages: [{ tab: 3, title: "Music", x: 0, y: 84, width: 1280, height: 636 }],
};

const fixture = (shell: DrawnShell = SHELL) => {
    const did: string[] = [];
    const note =
        (what: string) =>
        async (...args: unknown[]): Promise<undefined> => {
            did.push([what, ...args.map((arg) => JSON.stringify(arg))].join(" "));
        };
    const elements = shellElements(
        {
            apps: ["intentic-browser"],
            read: async (title) => {
                did.push(`read ${title}`);
                return shell;
            },
        },
        { windows: async () => [BROWSER, TERMINAL], focusWindow: note("focus"), click: note("click"), key: note("key"), type: note("type") },
        {
            elements: async (window) => ({ window: { id: window ?? "", title: "", app: "other" }, elements: [], truncated: false }),
            element: async () => undefined,
            elementAct: note("others"),
        },
    );
    return { elements, did };
};

it("lists the focused window's controls and its web pages where they are on the screen", async () => {
    const { elements } = fixture();
    const tree = await elements.elements();
    expect(tree.window).toEqual({ id: "7", title: "Intentic Browser 2", app: "intentic-browser" });
    expect(tree.elements.map(({ role, name, bounds }: UiElement) => [role, name, bounds])).toEqual([
        ["button", "New tab", { x: 2120, y: 20, width: 80, height: 40 }],
        ["edit", "Search or type a URL", { x: 2320, y: 20, width: 80, height: 40 }],
        ["document", "Music", { x: 1920, y: 168, width: 2560, height: 1272 }],
    ]);
});

it("presses a control on the screen, its window in front first", async () => {
    const { elements, did } = fixture();
    await elements.elementAct("7", "a-1", "invoke");
    expect(did).toEqual([`focus "7"`, "read Intentic Browser 2", `click {"x":2160,"y":40} "left"`]);
});

it("types over what a field holds, and empties it for no value", async () => {
    const { elements, did } = fixture();
    await elements.elementAct("7", "a-2", "set_value", "ä.example");
    expect(did.slice(2)).toEqual([`click {"x":2360,"y":40} "left"`, `key "ctrl+a"`, `type "ä.example"`]);
    did.length = 0;
    await elements.elementAct("7", "a-2", "set_value", "");
    expect(did.slice(3)).toEqual([`key "ctrl+a"`, `key "Delete"`]);
});

it("says a control is gone rather than press where it was", async () => {
    const { elements, did } = fixture();
    await expect(elements.elementAct("7", "b-1", "invoke")).rejects.toThrow("no longer in that window");
    expect(did.some((what) => what.startsWith("click"))).toBe(false);
    await expect(elements.elements("12")).rejects.toThrow("no longer open");
});

it("leaves another program's window to what reads those", async () => {
    const { elements, did } = fixture();
    expect((await elements.elements("9")).window.app).toBe("other");
    await elements.elementAct("9", "x", "invoke");
    expect(did).toEqual([`others "9" "x" "invoke" null`.replace(" null", " ")]);
});
