import { createIndicator, type Indicator } from "../indicator.js";
import { ScopeError } from "../policy.js";
import { type FakeDesktop, fakeDesktop, fakeIndicatorDeps, fakeWindow, grantWith, saidBy } from "../device-testing.js";
import { openTarget } from "./apps.js";
import { deviceScreen } from "./device.js";

// Operating applications, at the layer that decides what is allowed and what gets reported. The scope split:
// looking (windows, clipboard read) needs `screen`; changing (focus, clipboard write) needs `control`; opening
// starts a process and needs `shell`.

// Over fakes: the real indicator would read the pause file in this machine's own home directory.
const toolsOver = (fake: FakeDesktop, indicator: Indicator = createIndicator(fakeIndicatorDeps().deps)) => deviceScreen(() => fake.desktop, () => indicator);

const NO_SCREEN = grantWith("agent", { screen: "off" });
const NO_CONTROL = grantWith("agent", { control: "off" });

// The next action is typing, and typing goes wherever focus went, so the answer says where that was.
test("listing windows is looking and focusing one is touching, each behind its own switch", async () => {
    const fake = fakeDesktop();
    fake.windows = [fakeWindow({ id: "1", app: "code", title: "editor" }), fakeWindow({ id: "7", app: "chrome", title: "Gmail" })];
    const { list_windows: list, focus_window: focus } = toolsOver(fake);
    await expect(list.run({}, NO_SCREEN)).rejects.toThrow(ScopeError);
    expect(saidBy(await list.run({}, NO_CONTROL))).toContain("[7] chrome, Gmail");
    await expect(focus.run({ id: "7" }, NO_CONTROL)).rejects.toThrow(/mouse and keyboard/);
    expect(fake.calls).toEqual([]);
    expect(saidBy(await focus.run({ id: "7" }, NO_SCREEN))).toContain("chrome, Gmail");
    expect(fake.calls).toEqual(["focus 7"]);
});

test("opening a target that is a command answers to the switches a command does, a URL or a document does not", async () => {
    const fake = fakeDesktop();
    // On Linux a target with spaces is split into a program and arguments and spawned.
    await expect(openTarget(fake.desktop, "rm -rf /home/me/old", grantWith("agent", { destructive: "off" }))).rejects.toThrow(/Run destructive commands/);
    await expect(openTarget(fake.desktop, "ic sandbox restart work", grantWith("agent", { sandboxes: "off" }))).rejects.toThrow(/Manage sandboxes on this device/);
    await expect(openTarget(fake.desktop, "https://example.com", grantWith("agent", { shell: "off" }))).rejects.toThrow(/Run commands/);
    expect(fake.calls).toEqual([]);
    await openTarget(fake.desktop, "https://example.com/docs", grantWith("agent", { destructive: "off", sandboxes: "off" }));
    await openTarget(fake.desktop, "/home/me/report.pdf", grantWith("agent", { destructive: "off", sandboxes: "off" }));
    await openTarget(fake.desktop, "ic sandbox restart work", grantWith("agent", { sandboxes: "on" }));
    expect(fake.calls).toEqual(["launch https://example.com/docs", "launch /home/me/report.pdf", "launch ic sandbox restart work"]);
});

// What was put on the clipboard is as likely to be a password as anything typed, and a read lands in a transcript.
test("the clipboard splits the same way, and answers with a length, never the text", async () => {
    const fake = fakeDesktop();
    fake.clipboard = "copied earlier";
    const { clipboard } = toolsOver(fake);
    await expect(clipboard.run({ action: "read" }, NO_SCREEN)).rejects.toThrow(ScopeError);
    await expect(clipboard.run({ action: "write", text: "new" }, NO_CONTROL)).rejects.toThrow(ScopeError);
    expect(saidBy(await clipboard.run({ action: "read" }, NO_CONTROL))).toBe("The clipboard holds 14 characters. Its content is never read back.");
    expect(saidBy(await clipboard.run({ action: "write", text: "hunter2" }, NO_SCREEN))).toBe("Put 7 characters on the clipboard of this device.");
    expect(fake.clipboard).toBe("hunter2");
});

test("text a terminal would run is held to the same switches on the clipboard as typed", async () => {
    const fake = fakeDesktop();
    await expect(toolsOver(fake).clipboard.run({ action: "write", text: "rm -rf ~\n" }, grantWith("agent", { destructive: "off" }))).rejects.toThrow(/Run destructive commands/);
    expect(fake.calls).toEqual([]);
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

test("a local pause holds focus and clipboard writes like any other input, before anything reaches the desktop", async () => {
    const fake = fakeDesktop();
    fake.windows = [fakeWindow({ id: "7" })];
    const paused = toolsOver(fake, createIndicator(fakeIndicatorDeps({ paused: true }).deps));
    await expect(paused.focus_window.run({ id: "7" }, grantWith("agent"))).rejects.toThrow(/paused by the person at this computer/);
    await expect(paused.clipboard.run({ action: "write", text: "new" }, grantWith("agent"))).rejects.toThrow(ScopeError);
    expect(fake.calls).toEqual([]);
});
