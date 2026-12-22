import { DesktopError } from "@intentic/desktop-automation";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { type Caller, calling, createIndicator, type Indicator, PAUSE_HOTKEY } from "../indicator.js";
import { ScopeError } from "../policy.js";
import { type FakeDesktop, fakeDesktop, fakeElement, fakeIndicatorDeps, grantWith, saidBy, UNSHRUNK } from "../device-testing.js";
import { deviceScreen } from "./device.js";

/* The policy half of GUI control, driven against a fake desktop and an indicator over fakes, so no test here reads
   this machine's own pause or opens a notice on its screen. */

const indicator = (): Indicator => createIndicator(fakeIndicatorDeps().deps);

const toolsOver = (fake: FakeDesktop, shown: Indicator = indicator()) => deviceScreen(() => fake.desktop, () => shown);
type DeviceInput = Parameters<ReturnType<typeof toolsOver>["pointer"]["run"]>[0];

// May act and not see, so an action's answer is its sentence and the desktop's calls are the action's alone.
const DRIVING = grantWith("agent", { screen: "off" });

// One call of the device tool on a desktop of the agent's own coordinates (UNSHRUNK), and what it said.
const act = async (fake: FakeDesktop, input: DeviceInput, scopes = DRIVING, shown: Indicator = indicator()): Promise<string> =>
    saidBy(await toolsOver(fake, shown).pointer.run(input, scopes));

test("every action is refused when the machine may not be driven, before anything is put on its screen", async () => {
    const desktop = fakeDesktop(UNSHRUNK);
    const fake = fakeIndicatorDeps();
    const noControl = grantWith("agent", { control: "off" });
    await expect(act(desktop, { action: "left_click", coordinate: [10, 10] }, noControl, createIndicator(fake.deps))).rejects.toThrow(ScopeError);
    await expect(act(desktop, { action: "type", text: "hello" }, noControl, createIndicator(fake.deps))).rejects.toThrow(/mouse and keyboard/);
    await expect(act(desktop, { action: "wait", ms: 1 }, noControl, createIndicator(fake.deps))).rejects.toThrow(ScopeError);
    expect(desktop.calls).toEqual([]);
    expect(fake.helpers).toEqual([]);
});

// Seeing and touching are separate grants: a machine may be driven without being watched, and vice versa.
test("control does not require the screen grant, and an action nobody may see says so instead of showing it", async () => {
    const desktop = fakeDesktop(UNSHRUNK);
    expect(await act(desktop, { action: "left_click", coordinate: [4, 5] })).toBe(
        `left click at (4, 5). (No screenshot: "See the screen" is off for this device.)`,
    );
    expect(desktop.calls).toEqual(["click left 4,5"]);
    await expect(toolsOver(desktop).screenshot.run({}, DRIVING)).rejects.toThrow(ScopeError);
});

test("an action that may be seen answers with a screenshot, or in words when nothing on the screen changed", async () => {
    const fake = fakeDesktop(UNSHRUNK);
    const tools = toolsOver(fake);
    await tools.screenshot.run({}, grantWith("agent"));
    const still = await tools.pointer.run({ action: "key", text: "Return" }, grantWith("agent"));
    expect(still["content"]).toHaveLength(1);
    expect(saidBy(still)).toMatch(/^Pressed Return\. The screen did not change: /);
    fake.shade = 50;
    const moved = await tools.pointer.run({ action: "key", text: "Return" }, grantWith("agent"));
    expect(moved["content"]).toMatchObject([{ text: "Pressed Return." }, { text: expect.stringContaining("the same part of the screen as before") }, { type: "image" }]);
});

// A Wayland desktop that types through its portal cannot vouch for characters the keyboard layout may lack, and says so.
test("the desktop's caveat on a typed text is said with its sentence", async () => {
    const fake = fakeDesktop(UNSHRUNK);
    const caveat = "check on screen that \"ż\" went in";
    expect(await act({ ...fake, desktop: { ...fake.desktop, type: async () => caveat } }, { action: "type", text: "zażółć" })).toMatch(
        /^Typed 6 characters\. check on screen that "ż" went in \(/,
    );
    expect(await act(fake, { action: "type", text: "plain" })).toMatch(/^Typed 5 characters\. \(/);
});

test("each action reaches the matching desktop method", async () => {
    const desktop = fakeDesktop(UNSHRUNK);
    await act(desktop, { action: "mouse_move", coordinate: [1, 2] });
    await act(desktop, { action: "left_click", coordinate: [3, 4] });
    await act(desktop, { action: "right_click", coordinate: [5, 6] });
    await act(desktop, { action: "middle_click", coordinate: [7, 8] });
    await act(desktop, { action: "double_click", coordinate: [9, 10] });
    await act(desktop, { action: "left_click_drag", coordinate: [1, 1], to: [2, 2] });
    await act(desktop, { action: "type", text: "hi" });
    await act(desktop, { action: "key", text: "ctrl+c" });
    await act(desktop, { action: "scroll", coordinate: [5, 5], direction: "up", amount: 2 });
    expect(desktop.calls).toEqual([
        "move 1,2",
        "click left 3,4",
        "click right 5,6",
        "click middle 7,8",
        "double 9,10",
        "drag 1,1->2,2",
        "type hi",
        "key ctrl+c",
        "scroll up 2 @5,5",
    ]);
});

/* Refused, not clamped. */
test("a coordinate outside the screenshot is refused, and says how big it is; a drag is checked at both ends", async () => {
    const desktop = fakeDesktop(UNSHRUNK);
    await expect(act(desktop, { action: "left_click", coordinate: [1000, 500] })).rejects.toThrow(/\(1000, 500\) is outside screenshot.*1000×800/s);
    await expect(act(desktop, { action: "left_click", coordinate: [-1, 5] })).rejects.toThrow(DesktopError);
    await expect(act(desktop, { action: "left_click_drag", coordinate: [10, 10], to: [9000, 10] })).rejects.toThrow(/\(9000, 10\) is outside/);
    expect(desktop.calls).toEqual([]);
});

test("pointer actions need a coordinate, and say so in the tool's own words", async () => {
    const desktop = fakeDesktop(UNSHRUNK);
    await expect(act(desktop, { action: "left_click" })).rejects.toThrow(/\[x, y\] in screenshot pixels/);
    await expect(act(desktop, { action: "type" })).rejects.toThrow(/"text" is required/);
    await expect(act(desktop, { action: "key", text: "" })).rejects.toThrow(/Return.*ctrl\+c/);
});

test("wait is bounded, so a mis-typed number cannot hold the machine", async () => {
    jest.useFakeTimers();
    try {
        const pending = act(fakeDesktop(UNSHRUNK), { action: "wait", ms: 600_000 });
        await advanceTimersByTimeAsync(10_000);
        await expect(pending).resolves.toMatch(/^Waited 10000ms\./);
    } finally {
        jest.useRealTimers();
    }
});

// The transcript records what happened; the text itself is the user's business, not the log's.
test("what gets reported names the action but never echoes typed text", async () => {
    const desktop = fakeDesktop(UNSHRUNK);
    expect(await act(desktop, { action: "type", text: "hunter2" })).toMatch(/^Typed 7 characters\. \(No/);
    expect(await act(desktop, { action: "key", text: "ctrl+c" })).toMatch(/^Pressed ctrl\+c\. \(No/);
});

// Every action that moves the pointer or presses a key, each one well-formed.
const INPUTS: readonly DeviceInput[] = [
    { action: "mouse_move", coordinate: [1, 2] },
    { action: "left_click", coordinate: [3, 4] },
    { action: "right_click", coordinate: [5, 6] },
    { action: "middle_click", coordinate: [7, 8] },
    { action: "double_click", coordinate: [9, 10] },
    { action: "left_click_drag", coordinate: [1, 1], to: [2, 2] },
    { action: "type", text: "hi" },
    { action: "key", text: "ctrl+c" },
    { action: "scroll", coordinate: [5, 5], direction: "up", amount: 2 },
];

const ALPHA: Caller = { sandboxUrl: "https://alpha.example.dev", log: () => undefined };

test("an input action is put on the machine's own screen first, under the name of the link that sent it", async () => {
    const desktop = fakeDesktop(UNSHRUNK);
    const fake = fakeIndicatorDeps();
    await calling.run(ALPHA, async () => await act(desktop, { action: "left_click", coordinate: [3, 4] }, DRIVING, createIndicator(fake.deps)));
    expect(fake.helpers.map((helper) => helper.shown)).toEqual([
        [`Intentic agent is controlling this computer · alpha.example.dev · ${PAUSE_HOTKEY} pauses`],
    ]);
    expect(desktop.calls).toEqual(["click left 3,4"]);
});

test("while the person at the machine has paused, every input action is refused in their words and none reaches the desktop", async () => {
    const desktop = fakeDesktop(UNSHRUNK);
    const paused = createIndicator(fakeIndicatorDeps({ paused: true }).deps);
    await Promise.all(
        INPUTS.map(async (input) => await expect(act(desktop, input, DRIVING, paused)).rejects.toThrow(/^Refused: paused by the person at this computer: /)),
    );
    expect(desktop.calls).toEqual([]);
});

// A wait moves nothing, and it is how an agent refused by a pause can wait for the person.
test("wait is not input: it is neither shown nor refused while paused", async () => {
    jest.useFakeTimers();
    try {
        const fake = fakeIndicatorDeps({ paused: true });
        const pending = act(fakeDesktop(UNSHRUNK), { action: "wait", ms: 1_000 }, DRIVING, createIndicator(fake.deps));
        await advanceTimersByTimeAsync(1_000);
        await expect(pending).resolves.toMatch(/^Waited 1000ms\./);
        expect(fake.helpers).toEqual([]);
    } finally {
        jest.useRealTimers();
    }
});

/* What no switch allows, and what the destructive switch decides. */

test("keys that lock or leave the desktop are refused whatever the switches say, however they are spelled", async () => {
    const desktop = fakeDesktop(UNSHRUNK);
    for (const combo of ["super+l", "win+L", "cmd+l", "ctrl+alt+Delete", "alt+ctrl+del", "ctrl+alt+BackSpace", "ctrl+alt+F2"]) {
        await expect(act(desktop, { action: "key", text: combo }, grantWith("agent")), combo).rejects.toThrow(/^Refused: .*signs in/);
    }
    expect(desktop.calls).toEqual([]);
    // The same keys in other company are ordinary work.
    await act(desktop, { action: "key", text: "ctrl+l" });
    await act(desktop, { action: "key", text: "super+e" });
    expect(desktop.calls).toEqual(["key ctrl+l", "key super+e"]);
});

test("typing a command that deletes needs the destructive switch, as running it would; prose does not", async () => {
    const desktop = fakeDesktop(UNSHRUNK);
    const careful = { ...DRIVING, destructive: "off", programs: "off" } as const;
    await expect(act(desktop, { action: "type", text: "rm -rf ~/projects\n" }, careful)).rejects.toThrow(/Run destructive commands/);
    expect(desktop.calls).toEqual([]);
    await act(desktop, { action: "type", text: "Please remove the old projects folder." }, careful);
    await act(desktop, { action: "type", text: "rm -rf ~/projects\n" });
    expect(desktop.calls).toEqual(["type Please remove the old projects folder.", "type rm -rf ~/projects\n"]);
});

test("typing a command that manages a sandbox needs the sandboxes switch, as the sandbox tools do", async () => {
    const desktop = fakeDesktop(UNSHRUNK);
    const noSandboxes = { ...DRIVING, sandboxes: "off" } as const;
    await expect(act(desktop, { action: "type", text: "ic sandbox restart work\n" }, noSandboxes)).rejects.toThrow(/Manage sandboxes on this device/);
    await expect(act(desktop, { action: "type", text: "docker stop intentic-sandbox-work\n" }, noSandboxes)).rejects.toThrow(ScopeError);
    expect(desktop.calls).toEqual([]);
    await act(desktop, { action: "type", text: "ic sandbox restart work\n" });
    expect(desktop.calls).toEqual(["type ic sandbox restart work\n"]);
});

test("a pointer action can name an element instead of a coordinate, and goes to where it is now", async () => {
    const fake = fakeDesktop(UNSHRUNK);
    const tools = toolsOver(fake);
    fake.elements = [fakeElement({ id: "42.7", bounds: { x: 100, y: 200, width: 80, height: 30 } })];
    const ref = /^([a-z]{2}\d+) button/m.exec(saidBy(await tools.ui_elements.run({}, grantWith("agent"))))?.[1] ?? "";
    // It moved since the listing: the click follows it.
    fake.elements = [fakeElement({ id: "42.7", bounds: { x: 700, y: 500, width: 80, height: 30 } })];
    expect(saidBy(await tools.pointer.run({ action: "left_click", element: ref }, DRIVING))).toContain(`left click at element ${ref}.`);
    expect(fake.calls).toEqual(["click left 740,515"]);
    fake.elements = [];
    await expect(tools.pointer.run({ action: "left_click", element: ref }, DRIVING)).rejects.toThrow(/no longer in that window/);
});

test("coordinates are read in the latest screenshot and mapped back to the desktop; an older screenshot is refused", async () => {
    const fake = fakeDesktop();
    const tools = toolsOver(fake);
    // The fake desktop is 3840×1080, shown at 1456×409: one image pixel is about 2.64 desktop pixels.
    const [, first] = /^Screenshot (\S+): 1456×409, the whole desktop.* Displays: 1 \(primary\): /.exec(saidBy(await tools.screenshot.run({}, grantWith("agent")))) ?? [];
    await tools.pointer.run({ action: "left_click", coordinate: [728, 204], frame: first }, DRIVING);
    expect(fake.calls.at(-1)).toBe("click left 1921,540");
    fake.shade = 50;
    await tools.screenshot.run({}, grantWith("agent"));
    await expect(tools.pointer.run({ action: "left_click", coordinate: [728, 204], frame: first }, DRIVING)).rejects.toThrow(/out of date/);
});
