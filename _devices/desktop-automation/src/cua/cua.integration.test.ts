import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CuaClient } from "./cua-client.js";
import { cuaRole, misattributed, parseCuaElements } from "./cua-elements.js";
import { intenticCuaDriverPath } from "./cua-pin.js";
import { cuaDesktop, cuaDriverCandidates, cuaKey, parseCuaWindows } from "./cua.js";
import { DesktopError } from "../types.js";
import { z } from "zod";

/* cua-driver as a Desktop: what its answers become, and the stdio client against a stand-in driver that speaks just
   enough MCP. The shapes are cua-driver-rs 0.69.0's, read off live runs under Xvfb (2026-11-30). The pinned binary
   itself is driven in cua.live.integration.test.ts. */

// A tool result carrying only structured content, as list_windows and get_window_state answer.
const answered = (structuredContent: unknown) => ({ content: [], structuredContent, isError: false });

test("keys are spelled the driver's way, modifiers kept", () => {
    expect(cuaKey("ctrl+shift+Page_Up")).toEqual({ key: "pageup", modifiers: ["ctrl", "shift"] });
    expect(cuaKey("Return")).toEqual({ key: "return", modifiers: [] });
    expect(cuaKey("alt+F4")).toEqual({ key: "f4", modifiers: ["alt"] });
    expect(cuaKey("cmd+c")).toEqual({ key: "c", modifiers: ["super"] });
});

test("windows come frontmost first by z_index, higher in front, and off-screen ones are left out", () => {
    // gtk3-demo behind a zenity dialog, as 0.69.0 listed them on an openbox desktop.
    const listed = parseCuaWindows(
        answered({
            windows: [
                { app_name: "Gtk3-demo", bounds: { x: 200, y: 100, width: 810, height: 656 }, pid: 68427, title: "Application Class", window_id: 4194311, z_index: 0 },
                { app_name: "zenity", bounds: { x: 485, y: 235, width: 310, height: 330 }, pid: 68426, title: "Signup", window_id: 6291460, z_index: 1 },
                { app_name: "Hidden", bounds: { x: 0, y: 0, width: 10, height: 10 }, pid: 7, title: "h", window_id: 8, is_on_screen: false, z_index: 5 },
                { app_name: "No pid", window_id: 9 },
            ],
        }),
    );
    expect(listed.map((window) => [window.id, window.focused])).toEqual([
        ["68426:6291460", true],
        ["68427:4194311", false],
    ]);
    expect(listed[0]).toEqual({ id: "68426:6291460", title: "Signup", app: "zenity", bounds: { x: 485, y: 235, width: 310, height: 330 }, focused: true, pid: 68426 });
});

test("with no stacking order at all, no window is said to have the keyboard", () => {
    const listed = parseCuaWindows(answered({ windows: [{ app_name: "a", pid: 1, title: "a", window_id: 2, z_index: null }] }));
    expect(listed.map((window) => window.focused)).toEqual([false]);
});

test("AT-SPI and AX roles read in the vocabulary of the Windows backend", () => {
    expect(["push button", "toggle button", "entry", "text box", "link", "page tab", "spin button", "table cell", "AXTextField", "AXStaticText", "slider"].map(cuaRole)).toEqual([
        "button",
        "button",
        "edit",
        "edit",
        "hyperlink",
        "tab item",
        "spinner",
        "data item",
        "edit",
        "text",
        "slider",
    ]);
});

test("elements keep the driver's desktop frames, offer what their actions and roles allow, and read new text under its control", () => {
    // A Chromium 156 window, cut down: a container named only in U+FFFC, a field, a check box that is checked, a
    // disclosure button and the paragraph read under it.
    const window = { x: 50, y: 50, width: 700, height: 500 };
    const { elements, complete } = parseCuaElements(
        answered({
            snapshot_id: "s00000003",
            elements: [
                { element_token: "s00000003:6", element_index: 6, role: "panel", label: "￼￼￼", actions: ["doDefault", "showContextMenu"], frame: { x: 54, y: 50, w: 692, h: 496 }, depth: 3 },
                { element_token: "s00000003:35", element_index: 35, role: "entry", label: "Customer", actions: ["activate", "showContextMenu"], frame: { x: 132, y: 330, w: 186, h: 22 }, depth: 8 },
                { element_token: "s00000003:36", element_index: 36, role: "check box", label: "Gift wrap", actions: ["uncheck"], selected: true, frame: { x: 325, y: 332, w: 14, h: 14 }, depth: 7 },
                { element_token: "s00000003:40", element_index: 40, role: "toggle button", label: "More", actions: ["press"], frame: { x: 66, y: 351, w: 676, h: 19 }, depth: 8 },
                { element_token: "s00000003:47", element_index: 47, role: "link", label: "Download Chrome", actions: ["doDefault"], frame: { x: 612, y: 156, w: 118, h: 18 }, depth: 7 },
                { role: "filler", label: "no token" },
            ],
            observations: [
                { role: "static", label: "More", parent_index: 40, depth: 9 },
                { role: "static", label: "Hidden text", parent_index: 40, depth: 9 },
                { role: "static", label: "Order form", depth: 8 },
                { role: "static", label: "", depth: 8 },
            ],
            elements_complete: true,
        }),
        window,
    );
    expect(elements.map((element) => [element.id, element.role, element.name, element.actions])).toEqual([
        ["s00000003:35", "edit", "Customer", ["invoke", "set_value"]],
        ["s00000003:36", "check box", "Gift wrap", ["toggle"]],
        ["s00000003:40", "button", "More", ["toggle"]],
        // Its own label "More" repeats its name and is left out; the text it discloses is kept, under it.
        ["s00000003:text1", "text", "Hidden text", []],
        ["s00000003:47", "hyperlink", "Download Chrome", ["invoke"]],
        ["s00000003:text2", "text", "Order form", []],
    ]);
    expect(elements[0]?.bounds).toEqual({ x: 132, y: 330, width: 186, height: 22 });
    expect(elements[1]?.value).toBe("on");
    expect(complete).toBe(true);
});

test("a control GTK 4 places at its window's own origin has no known place, rather than a corner to click", () => {
    // zenity 4.1.90's forms dialog under cua-driver 0.69.0: every control reported at the dialog's top-left.
    const window = { x: 485, y: 235, width: 310, height: 330 };
    const {
        elements: [dialog, name, ok],
    } = parseCuaElements(
        answered({
            snapshot_id: "s00000002",
            elements: [
                { element_token: "s00000002:0", element_index: 0, role: "dialog", label: "Signup", actions: ["window.close", "default.activate"], frame: { x: 485, y: 235, w: 310, h: 330 }, depth: 0 },
                { element_token: "s00000002:1", element_index: 1, role: "text box", label: "Name", actions: ["activate"], frame: { x: 485, y: 235, w: 186, h: 34 }, depth: 8 },
                { element_token: "s00000002:6", element_index: 6, role: "button", label: "OK", actions: ["click"], frame: { x: 485, y: 235, w: 120, h: 44 }, depth: 4 },
            ],
        }),
        window,
    );
    expect(dialog?.bounds).toEqual(window);
    expect(name?.bounds).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    expect(name?.actions).toEqual(["invoke", "set_value"]);
    expect(ok?.bounds).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    expect(ok?.actions).toEqual(["invoke"]);
});

test("a snapshot whose placed controls all lie outside the window asked about is someone else's", () => {
    const window = { x: 579, y: 18, width: 700, height: 500 };
    const control = (y: number) => ({ id: "s1:0", role: "edit", name: "", value: undefined, bounds: { x: 600, y, width: 600, height: 400 }, enabled: true, focused: false, actions: [], depth: 1 });
    expect(misattributed([control(600)], window)).toBe(true);
    expect(misattributed([control(600), control(100)], window)).toBe(false);
    expect(misattributed([], window)).toBe(false);
});

test("the driver is looked for where it was named, then where intentic-machine installs it, then on PATH and its installers' places", () => {
    const candidates = cuaDriverCandidates({ INTENTIC_CUA_DRIVER: "/opt/cua", PATH: "/usr/bin:/bin" }, "/home/me");
    expect(candidates[0]).toBe("/opt/cua");
    const onPath = candidates.indexOf(join("/usr/bin", process.platform === "win32" ? "cua-driver.exe" : "cua-driver"));
    expect(onPath).toBeGreaterThan(0);
    expect(candidates).toContain(join("/home/me", ".local", "bin", "cua-driver"));
    if (process.platform !== "win32") {
        expect(candidates.indexOf(intenticCuaDriverPath("/home/me"))).toBe(1);
    }
});

// One call the stand-in driver recorded.
const CallSchema = z.object({ name: z.string(), args: z.record(z.string(), z.unknown()) });

/* A stand-in driver: answers initialize, start_session and the tools a Desktop calls, recording each call's name and
   arguments in a file. Like 0.69, each read of a window is a new snapshot whose tokens alone are live: an action by a
   token of an older one is refused as stale. Its set_value refuses a background write the way 0.69 does for a Chromium
   field, and takes the foreground one. The window changes when the test drops a file beside it: "typed" names the
   field after its text (as GTK 3 does), "sent" takes the button away. */
const fakeDriver = async (): Promise<{
    readonly path: string;
    readonly calls: () => Promise<z.infer<typeof CallSchema>[]>;
    readonly change: (what: "typed" | "sent") => Promise<void>;
}> => {
    const dir = await mkdtemp(join(tmpdir(), "fake-cua-"));
    const path = join(dir, "cua-driver");
    const log = join(dir, "calls.jsonl");
    await writeFile(
        path,
        `#!/usr/bin/env node
const fs = require("node:fs");
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
const answer = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
const refuse = (id, text, structuredContent) => answer(id, { isError: true, content: [{ type: "text", text }], structuredContent });
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
const window = { app_name: "chrome", bounds: { x: 50, y: 50, width: 700, height: 500 }, pid: 42, title: "Probe Page", window_id: 7, z_index: 3 };
let reads = 0;
const snapshot = () => "s" + String(reads).padStart(8, "0");
const scene = () => {
    const id = snapshot();
    const rows = [{ element_token: id + ":1", element_index: 1, role: "entry", label: fs.existsSync(${JSON.stringify(join(dir, "typed"))}) ? "Grace" : "Customer", actions: ["activate"], frame: { x: 132, y: 330, w: 186, h: 22 }, depth: 8 }];
    if (!fs.existsSync(${JSON.stringify(join(dir, "sent"))})) rows.push({ element_token: id + ":2", element_index: 2, role: "push button", label: "Place order", actions: ["press"], frame: { x: 471, y: 330, w: 86, h: 22 }, depth: 7 });
    return { snapshot_id: id, elements: rows, observations: [{ role: "static", label: "idle", depth: 7 }], elements_complete: true };
};
const live = (token) => token === undefined || token.startsWith(snapshot() + ":");
rl.on("line", (line) => {
    const message = JSON.parse(line);
    if (message.id === undefined) return;
    if (message.method === "initialize") return answer(message.id, { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fake" } });
    const { name, arguments: args } = message.params;
    fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ name, args }) + "\\n");
    if (name === "start_session") return answer(message.id, { content: [{ type: "text", text: "active " + args.session }] });
    if (name === "get_screen_size") return answer(message.id, { structuredContent: { width: 640, height: 400, scale_factor: 2 } });
    if (name === "get_desktop_state") return answer(message.id, { content: [{ type: "image", data: png, mimeType: "image/png" }] });
    if (name === "list_windows") return answer(message.id, { structuredContent: { windows: [window] } });
    if (name === "get_window_state") { reads += 1; return answer(message.id, { structuredContent: scene() }); }
    if (!live(args.element_token)) return refuse(message.id, "element_token is stale or unknown", { refusal: { code: "stale_element_token" } });
    if (name === "set_value" && args.delivery_mode !== "foreground") return refuse(message.id, "set_value: element [1] has no accessibility write route\\nNext: click it and type", { code: "set_value_unavailable", escalation: { recommended: "foreground" } });
    if (name === "type_text") return refuse(message.id, "no focused window");
    answer(message.id, { content: [{ type: "text", text: "ok" }] });
});
`,
    );
    await chmod(path, 0o755);
    const calls = async () =>
        (await readFile(log, "utf8"))
            .trim()
            .split("\n")
            .map((line) => CallSchema.parse(JSON.parse(line)));
    return { path, calls, change: async (what) => await writeFile(join(dir, what), "") };
};

test.skipIf(process.platform === "win32")("the client starts a session once, reads the desktop in its pixels, and throws a driver's error in its words", async () => {
    const driver = await fakeDriver();
    const client = new CuaClient(driver.path, process.env);
    try {
        const screen = cuaDesktop(client);
        // Points times the backing scale: the screenshot's own pixels.
        expect(await screen.frame()).toEqual({ width: 1280, height: 800, origin: { x: 0, y: 0 } });
        expect((await screen.capture()).subarray(1, 4).toString()).toBe("PNG");
        await screen.click({ x: 10.4, y: 20.6 }, "right");
        await screen.move({ x: 5, y: 6 });
        await expect(screen.type("hello")).rejects.toThrow(new DesktopError("cua-driver type_text: no focused window"));
        const calls = await driver.calls();
        expect(calls.filter((call) => call.name === "start_session")).toHaveLength(1);
        expect(calls.find((call) => call.name === "click")?.args).toEqual({ x: 10, y: 21, button: "right", target: { kind: "desktop", display_id: "primary" }, session: "intentic" });
        expect(calls.find((call) => call.name === "move_cursor")?.args["scope"]).toBe("desktop");
    } finally {
        client.stop();
    }
});

test.skipIf(process.platform === "win32")("elements are read as a structured list, and acted on by token: escalated where the driver says so, refused when stale", async () => {
    const driver = await fakeDriver();
    const client = new CuaClient(driver.path, process.env);
    try {
        const screen = cuaDesktop(client);
        const tree = await screen.elements();
        expect(tree.window).toEqual({ id: "42:7", title: "Probe Page", app: "chrome" });
        expect(tree.elements.map((element) => element.id)).toEqual(["s00000001:1", "s00000001:2", "s00000001:text0"]);
        await screen.elementAct("42:7", "s00000001:1", "set_value", "Grace");
        await expect(screen.elementAct("42:7", "s00000001:text0", "invoke")).rejects.toThrow(/nothing to act on/);
        await expect(screen.elementAct("42:7", "s00000001:1", "focus")).rejects.toThrow(/cannot give an element the keyboard/);
        await expect(screen.elementAct("42:7", "s00000009:1", "invoke")).rejects.toThrow(/not from its latest listing/);
        // A read this adapter did not make (another program on the same driver) leaves its tokens stale: said plainly.
        await client.call("get_window_state", { pid: 42, window_id: 7 });
        await expect(screen.elementAct("42:7", "s00000001:2", "invoke")).rejects.toThrow(/older listing/);
        const calls = await driver.calls();
        expect(calls.find((call) => call.name === "get_window_state")?.args).toMatchObject({ pid: 42, window_id: 7, tree_format: "elements", include_screenshot: false });
        expect(calls.filter((call) => call.name === "set_value").map((call) => call.args["delivery_mode"])).toEqual([undefined, "foreground"]);
    } finally {
        client.stop();
    }
});

// The sandbox's desktop tools build a Desktop for every call, over one driver session: a listing made through one is
// what the next points at and acts on, without listing again.
test.skipIf(process.platform === "win32")("a listing holds across Desktops on one driver, its elements found again as the window changes, and refused once gone", async () => {
    const driver = await fakeDriver();
    const client = new CuaClient(driver.path, process.env);
    try {
        const listed = await cuaDesktop(client).elements("42:7");
        const [field, button] = listed.elements;
        // Another Desktop looks again: a new read, so new tokens, each listed element found under its listed id.
        expect(await cuaDesktop(client).element("42:7", field?.id ?? "")).toMatchObject({ id: "s00000001:1", name: "Customer", bounds: { x: 132, y: 330, width: 186, height: 22 } });
        // The field takes its text as its name; the button is acted on by the token of the latest read, not the listing's.
        await driver.change("typed");
        expect(await cuaDesktop(client).element("42:7", field?.id ?? "")).toMatchObject({ id: "s00000001:1", name: "Grace" });
        await cuaDesktop(client).elementAct("42:7", button?.id ?? "", "invoke");
        expect((await driver.calls()).filter((call) => call.name === "click").map((call) => call.args["element_token"])).toEqual(["s00000003:2"]);
        // The window changed under the listing: the button is gone, and pointing at it or acting on it is refused.
        await driver.change("sent");
        expect(await cuaDesktop(client).element("42:7", button?.id ?? "")).toBeUndefined();
        await expect(cuaDesktop(client).elementAct("42:7", button?.id ?? "", "invoke")).rejects.toThrow(/no longer in window 42:7/);
        // A new listing replaces the old one: its ids are the ones that hold now.
        const again = await cuaDesktop(client).elements("42:7");
        await expect(cuaDesktop(client).elementAct("42:7", field?.id ?? "", "set_value", "x")).rejects.toThrow(/not from its latest listing/);
        expect(again.elements.map((element) => element.name)).toEqual(["Grace", "idle"]);
    } finally {
        client.stop();
    }
});
