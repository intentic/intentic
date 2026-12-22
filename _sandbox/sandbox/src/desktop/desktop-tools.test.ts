import { type Desktop, DesktopError, decodePng, ElementRefs, encodePng, FrameLog, type Rect, type UiElement } from "@intentic/desktop-automation";
import { MARK_COLOURS } from "@intentic/desktop-automation/marks";
import { unstubbed } from "@intentic/testing";
import { z } from "zod";
import { ownerHoldOpen } from "./agent-desktop.js";
import { desktopRouter, type DesktopSeat } from "./desktop-tools.js";

/* The sandbox desktop's element tools as the daemon's MCP door calls them, over a fake desktop: a marked screenshot
   whose legend hands out refs, a click aimed by ref, an action without the pointer, the owner's hold, and what an agent
   is told where no accessibility reader is installed. The real desktop is desktop-tools.integration.test.ts's. */

const CallResultSchema = z.object({
    content: z.array(z.object({ type: z.string(), text: z.string().optional(), data: z.string().optional() })),
    isError: z.boolean(),
});

type CallResult = z.infer<typeof CallResultSchema>;

const element = (overrides: Partial<UiElement>): UiElement => ({
    id: "e",
    role: "push button",
    name: "OK",
    value: undefined,
    bounds: { x: 0, y: 0, width: 10, height: 10 },
    enabled: true,
    focused: false,
    actions: ["invoke"],
    depth: 1,
    ...overrides,
});

interface FakeScreen {
    readonly desktop: Desktop;
    readonly calls: string[];
}

// A 1280×800 grey screen whose shade moves with every action, so the confirming look sees it change and settle.
const fakeScreen = (reader: boolean): FakeScreen => {
    const calls: string[] = [];
    let shade = 60;
    const controls = [
        element({ id: "save", name: "Save", bounds: { x: 100, y: 100, width: 80, height: 30 } }),
        element({ id: "name", role: "text", name: "Name", value: "", actions: ["set_value", "focus"], bounds: { x: 100, y: 200, width: 200, height: 24 } }),
    ];
    const noReader = async (): Promise<never> => {
        throw new DesktopError(
            "Reading a window's controls here needs cua-driver, which is not installed. Use a screenshot and its coordinates.",
            "Install cua-driver (https://cua.ai/driver): curl -fsSL https://cua.ai/driver/install.sh | bash",
        );
    };
    const desktop = unstubbed<Desktop>("desktop", {
        frame: async () => ({ width: 1280, height: 800, origin: { x: 0, y: 0 } }),
        capture: async (region?: Rect) => {
            const width = region?.width ?? 1280;
            const height = region?.height ?? 800;
            return encodePng({ width, height, data: new Uint8Array(width * height * 3).fill(shade) });
        },
        click: async (at, button) => {
            calls.push(`click ${button} ${at.x},${at.y}`);
            shade += 1;
        },
        readClipboard: async () => "copied here",
        writeClipboard: async (written) => void calls.push(`clipboard ${written}`),
        elements: reader ? async (window) => ({ window: { id: window ?? "4711:0x400001", title: "Signup", app: "zenity" }, elements: controls, truncated: false }) : noReader,
        element: reader ? async (_window, id) => controls.find((control) => control.id === id) : noReader,
        elementAct: async (window, id, action, value) => {
            calls.push(`${action} ${window}/${id} ${value ?? ""}`.trim());
            shade += 1;
        },
    });
    return { desktop, calls };
};

const seatOn = (screen: FakeScreen): DesktopSeat => ({
    desk: async () => ({ display: { name: ":99", width: 1280, height: 800 }, screen: screen.desktop, shellPrefix: "DISPLAY=:99" }),
    frames: new FrameLog(),
    refs: new ElementRefs(),
});

const caller = (seat: DesktopSeat) => {
    const router = desktopRouter("/nonexistent/wayland-0", seat);
    let id = 0;
    return async (name: string, args: Record<string, unknown> = {}): Promise<CallResult> => {
        id += 1;
        const answer = await router.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
        return CallResultSchema.parse(answer?.result);
    };
};

const text = (result: CallResult): string => result.content.flatMap((part) => (part.text === undefined ? [] : [part.text])).join("\n");

const refFor = (legend: string, name: string): string => {
    const ref = new RegExp(`"${name}".* ref=(\\S+)$`, "m").exec(legend)?.[1];
    if (ref === undefined) {
        throw new Error(`no ref for ${name} in:\n${legend}`);
    }
    return ref;
};

test("the element tools are listed beside the others, and input and screenshot take a ref and marks", async () => {
    const answer = await desktopRouter("/nonexistent/wayland-0", seatOn(fakeScreen(true))).handle({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const { tools } = z
        .object({ tools: z.array(z.object({ name: z.string(), description: z.string(), inputSchema: z.object({ properties: z.record(z.string(), z.unknown()) }) })) })
        .parse(answer?.result);
    expect(tools.map((entry) => entry.name)).toEqual(["screenshot", "list_windows", "ui_elements", "ui_act", "input", "focus_window", "open", "clipboard"]);
    const schema = (name: string): string[] => Object.keys(tools.find((entry) => entry.name === name)?.inputSchema.properties ?? {});
    expect(schema("input")).toContain("element");
    // One screen, so no monitor to choose.
    expect(schema("screenshot")).toEqual(["window", "region", "marks"]);
    expect(tools.find((entry) => entry.name === "screenshot")?.description).toContain("`marks: true`");
});

test("a marked screenshot, a click by its ref, then set_value on another of its refs", async () => {
    const screen = fakeScreen(true);
    const call = caller(seatOn(screen));
    const shot = await call("screenshot", { marks: true });
    expect(shot.isError).toBe(false);
    const legend = text(shot);
    expect(legend).toMatch(/^Screenshot \S+: 1280×800, the whole desktop\. .*X display :99/s);
    expect(legend).toMatch(/\nMarked 2 controls of the window \[4711:0x400001\] "Signup" \(zenity\)\. .*`element` to the input tool/);
    expect(legend).toMatch(/\n\[1\] push button "Save" ref=[a-z]{2}1\n\[2\] text "Name" = "" ref=[a-z]{2}2$/);
    const image = decodePng(Buffer.from(shot.content.find((part) => part.type === "image")?.data ?? "", "base64"));
    expect(Array.from(image.data.subarray((100 * 1280 + 100) * 3, (100 * 1280 + 100) * 3 + 3))).toEqual([...(MARK_COLOURS[0] ?? [])]);

    const clicked = await call("input", { action: "left_click", element: refFor(legend, "Save") });
    expect(clicked.isError).toBe(false);
    expect(text(clicked)).toMatch(/^left click at element [a-z]{2}1\./);
    const set = await call("ui_act", { element: refFor(legend, "Name"), action: "set_value", value: "Ada" });
    expect(set.isError).toBe(false);
    expect(text(set)).toMatch(/^Set the text "Name" to 3 characters \([a-z]{2}2\)\./);
    expect(screen.calls).toEqual(["click left 140,115", "set_value 4711:0x400001/name Ada"]);
    // An action the element does not offer is refused by name, and nothing is sent.
    const toggled = await call("ui_act", { element: refFor(legend, "Name"), action: "toggle" });
    expect(text(toggled)).toMatch(/does not offer toggle; it offers set_value, focus/);
    expect(screen.calls).toHaveLength(2);
});

test("a listing hands out refs too, and the next one or a marked screenshot replaces them", async () => {
    const call = caller(seatOn(fakeScreen(true)));
    const listing = text(await call("ui_elements"));
    expect(listing).toMatch(/^Window \[4711:0x400001\] "Signup" \(zenity\): 2 controls\.\n.*`element` to the input tool/);
    const old = /^([a-z]{2}1) push button "Save"/m.exec(listing)?.[1] ?? "";
    await call("screenshot", { marks: true });
    const stale = await call("input", { action: "left_click", element: old });
    expect(stale.isError).toBe(true);
    expect(text(stale)).toMatch(/from an older list of elements/);
});

test("while the owner drives, ui_act is refused and reading the controls is not", async () => {
    const screen = fakeScreen(true);
    const call = caller(seatOn(screen));
    const legend = text(await call("screenshot", { marks: true }));
    const handBack = ownerHoldOpen();
    try {
        const refused = await call("ui_act", { element: refFor(legend, "Save"), action: "invoke" });
        expect(refused.isError).toBe(true);
        expect(text(refused)).toMatch(/^Refused: the owner is using this desktop right now/);
        expect((await call("clipboard", { action: "write", text: "new" })).isError).toBe(true);
        expect((await call("ui_elements")).isError).toBe(false);
        // A wait moves nothing, and it is how an agent waits for the owner to be done.
        expect((await call("input", { action: "wait", ms: 1 })).isError).toBe(false);
        expect(screen.calls).toEqual([]);
    } finally {
        handBack();
    }
});

// The desktop is the sandbox's, so what is on its clipboard is the agent's own to read, unlike a person's computer.
test("the clipboard is read as its text", async () => {
    expect(text(await caller(seatOn(fakeScreen(true)))("clipboard", { action: "read" }))).toBe("copied here");
});

test("without an accessibility reader, the element tools say so and the screenshot still comes, unmarked", async () => {
    const call = caller(seatOn(fakeScreen(false)));
    const listed = await call("ui_elements");
    expect(listed.isError).toBe(true);
    expect(text(listed)).toBe(
        "Reading a window's controls here needs cua-driver, which is not installed. Use a screenshot and its coordinates. The sandbox's browser pack installs what the desktop needs; it arrives with the sandbox's next rebuild.",
    );
    const shot = await call("screenshot", { marks: true });
    expect(shot.isError).toBe(false);
    expect(text(shot)).toMatch(/\nNo marks on it: Reading a window's controls here needs cua-driver, which is not installed\. Use a screenshot and its coordinates\.$/);
    expect(shot.content.some((part) => part.type === "image")).toBe(true);
    const byRef = await call("input", { action: "left_click", element: "kd1" });
    expect(text(byRef)).toMatch(/is not an element ref\. List a window's elements first \(ui_elements\)/);
});
