import { createIndicator, type Indicator } from "../indicator.js";
import { ScopeError } from "../policy.js";
import { type FakeDesktop, fakeDesktop, fakeIndicatorDeps, fakeWindow, grantWith, saidBy, UNSHRUNK } from "../device-testing.js";
import { openTarget } from "./apps.js";
import { deviceScreen } from "./device.js";

// Operating applications, at the layer that decides what is allowed and what gets reported. The scope split:
// looking (windows, clipboard read) needs `screen`; changing (focus, clipboard write) needs `control`; opening
// starts a process and needs `shell`.

// Over fakes: the real indicator would read the pause file in this machine's own home directory.
const toolsOver = (fake: FakeDesktop, indicator: Indicator = createIndicator(fakeIndicatorDeps().deps)) => deviceScreen(() => fake.desktop, () => indicator);

const NO_SCREEN = grantWith("agent", { screen: "off" });
const NO_CONTROL = grantWith("agent", { control: "off" });

test("listing windows is looking, so it needs the screen grant", async () => {
    const fake = fakeDesktop();
    fake.windows = [fakeWindow({ id: "7", app: "chrome", title: "Gmail" })];
    const { list_windows: list } = toolsOver(fake);
    await expect(list.run({}, NO_SCREEN)).rejects.toThrow(ScopeError);
    expect(saidBy(await list.run({}, NO_CONTROL))).toContain("Gmail");
});

test("focusing is touching, so it needs the control grant, not the screen one", async () => {
    const fake = fakeDesktop();
    fake.windows = [fakeWindow({ id: "7", app: "chrome", title: "Gmail" })];
    const { focus_window: focus } = toolsOver(fake);
    await expect(focus.run({ id: "7" }, NO_CONTROL)).rejects.toThrow(/mouse and keyboard/);
    expect(fake.calls).toEqual([]);
    await focus.run({ id: "7" }, NO_SCREEN);
    expect(fake.calls).toEqual(["focus 7"]);
});

// The agent's next action is typing, and typing goes wherever focus went, so the tool says where that was.
test("focus reports the window it actually landed on", async () => {
    const fake = fakeDesktop();
    fake.windows = [fakeWindow({ id: "1", app: "code", title: "editor" }), fakeWindow({ id: "2", app: "chrome", title: "Gmail" })];
    const said = saidBy(await toolsOver(fake).focus_window.run({ id: "2" }, grantWith("agent")));
    expect(said).toContain("chrome, Gmail");
    expect(said).toMatch(/Typing now goes here/);
});

test("opening a target that is a command answers to the switches a command does, a URL or a document does not", async () => {
    const fake = fakeDesktop();
    // On Linux a target with spaces is split into a program and arguments and spawned.
    await expect(openTarget(fake.desktop, "rm -rf /home/me/old", grantWith("agent", { destructive: "off" }))).rejects.toThrow(/Run destructive commands/);
    await expect(openTarget(fake.desktop, "ic sandbox restart work", grantWith("agent", { sandboxes: "off" }))).rejects.toThrow(/Manage sandboxes on this device/);
    expect(fake.calls).toEqual([]);
    await openTarget(fake.desktop, "https://example.com/docs", grantWith("agent", { destructive: "off", sandboxes: "off" }));
    await openTarget(fake.desktop, "/home/me/report.pdf", grantWith("agent", { destructive: "off", sandboxes: "off" }));
    await openTarget(fake.desktop, "ic sandbox restart work", grantWith("agent", { sandboxes: "on" }));
    expect(fake.calls).toEqual(["launch https://example.com/docs", "launch /home/me/report.pdf", "launch ic sandbox restart work"]);
});

test("opening starts a process, so it rides the shell grant", async () => {
    const fake = fakeDesktop();
    await expect(openTarget(fake.desktop, "https://example.com", grantWith("agent", { shell: "off" }))).rejects.toThrow(/Run commands/);
    expect(await openTarget(fake.desktop, "https://example.com", grantWith("agent"))).toContain("https://example.com");
    expect(fake.calls).toEqual(["launch https://example.com"]);
});

test("the clipboard splits the same way: reading looks, writing changes", async () => {
    const fake = fakeDesktop();
    fake.clipboard = "copied earlier";
    const { clipboard } = toolsOver(fake);
    await expect(clipboard.run({ action: "read" }, NO_SCREEN)).rejects.toThrow(ScopeError);
    await expect(clipboard.run({ action: "write", text: "new" }, NO_CONTROL)).rejects.toThrow(ScopeError);
    expect(saidBy(await clipboard.run({ action: "read" }, NO_CONTROL))).toBe("The clipboard holds 14 characters. Its content is never read back.");
    await clipboard.run({ action: "write", text: "new" }, NO_SCREEN);
    expect(fake.clipboard).toBe("new");
});

// What was PUT on the clipboard is as likely to be a password as anything typed, so it is counted, not echoed; what the
// owner copied is too, and a read lands in a transcript.
test("the clipboard reports a length, never the text, written or read", async () => {
    const fake = fakeDesktop();
    const { clipboard } = toolsOver(fake);
    expect(saidBy(await clipboard.run({ action: "write", text: "hunter2" }, grantWith("agent")))).toBe("Put 7 characters on the clipboard of this device.");
    expect(saidBy(await clipboard.run({ action: "read" }, grantWith("agent")))).toBe("The clipboard holds 7 characters. Its content is never read back.");
});

test("text a terminal would run is held to the same switches on the clipboard as typed", async () => {
    const fake = fakeDesktop();
    await expect(toolsOver(fake).clipboard.run({ action: "write", text: "rm -rf ~\n" }, grantWith("agent", { destructive: "off" }))).rejects.toThrow(/Run destructive commands/);
    expect(fake.calls).toEqual([]);
});

test("an empty clipboard says so rather than answering with nothing", async () => {
    expect(saidBy(await toolsOver(fakeDesktop()).clipboard.run({ action: "read" }, grantWith("agent")))).toMatch(/empty/);
});

// Windows put the id into a PowerShell string where `$(…)` runs, and sway reads `;` as a second command: only the
// spellings the window lists hand out reach a backend.
test("focus refuses an id no window list hands out before the desktop sees it", async () => {
    const fake = fakeDesktop();
    const { focus_window: focus } = toolsOver(fake);
    for (const id of [`1$(Start-Process calc)`, `"; calc; "`, `5] exec xterm; [con_id=5`, `0x1 windowkill`, `1:2:3`, `--help`]) {
        await expect(focus.run({ id }, grantWith("agent"))).rejects.toThrow(`"${id}" is not a window id: take a window list first`);
    }
    expect(fake.calls).toEqual([]);
    // Every spelling a lister hands out: an HWND or a sway container, wmctrl's hex, cua-driver's pid and window.
    for (const id of [`132456`, `0x04600007`, `4242:17`]) {
        await focus.run({ id }, grantWith("agent"));
    }
    expect(fake.calls).toEqual([`focus 132456`, `focus 0x04600007`, `focus 4242:17`]);
});

// The rendering is what the model reads to choose a window, so it carries the id it must pass back, the app
// and title a person would recognise, and the geometry that makes "click the middle of it" arithmetic.
test("the window list reads as something to choose from, and no windows is a sentence", async () => {
    const fake = fakeDesktop(UNSHRUNK);
    const { list_windows: list } = toolsOver(fake);
    expect(saidBy(await list.run({}, grantWith("agent")))).toBe("No windows are open on this device.");
    fake.windows = [
        fakeWindow({ id: "1", app: "code", title: "editor", focused: true }),
        fakeWindow({ id: "2", app: "chrome", title: "Gmail", bounds: { x: 10, y: 20, width: 800, height: 600 } }),
    ];
    const rows = saidBy(await list.run({}, grantWith("agent"))).split("\n");
    expect(rows[0]).toMatch(/^2 windows \(\* = focused\)\. .* pixels in a screenshot of the whole desktop\.$/);
    // The focused one is marked, because it is where typing would land right now.
    expect(rows[1]).toMatch(/^\* \[1\] code, editor/);
    expect(rows[2]).toBe("  [2] chrome, Gmail  (800×600 at 10,20)");
});

test("a local pause holds focus and clipboard writes like any other input, before anything reaches the desktop", async () => {
    const fake = fakeDesktop();
    fake.windows = [fakeWindow({ id: "7" })];
    const paused = toolsOver(fake, createIndicator(fakeIndicatorDeps({ paused: true }).deps));
    await expect(paused.focus_window.run({ id: "7" }, grantWith("agent"))).rejects.toThrow(/paused by the person at this computer/);
    await expect(paused.clipboard.run({ action: "write", text: "new" }, grantWith("agent"))).rejects.toThrow(ScopeError);
    expect(fake.calls).toEqual([]);
});
