import { type Desktop, DesktopError, ElementRefs, FrameLog, parseChord } from "@intentic/desktop-automation";
import { type ScreenGate, screenTools } from "@intentic/desktop-automation/screen-tools";
import { COMMAND_CLASS_LABELS } from "@intentic/sandbox-contract/policy/command-classes";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { calling, type Indicator, machineIndicator } from "../indicator.js";
import { assertScope, ScopeError } from "../policy.js";
import { reachIntenticOsScreen } from "./os/power.js";
import { assertNoDeviceGrant, assertNoSandboxPower, assertNoScreenTrust, destructiveClasses } from "./shell.js";

// GUI work for what has no command-line way in. The tools are @intentic/desktop-automation's (screen-tools.ts), shared with
// the sandbox's own desktop; this file decides what of them this device allows. Looking (a screenshot, the windows, a
// window's controls, how much the clipboard holds) needs `screen`, everything that moves, types or changes needs
// `control`, and neither implies the other.

/* What no agent may press, whatever its switches: each leaves the desktop for one nothing here can reach again until
   a person signs back in (the lock screen, the secure attention screen, a text console), so the agent that pressed
   it can neither see nor undo what it did. Matched on the parsed chord, so "win+l", "super+L" and "cmd+l" are one. */
const LOCKOUT_CHORDS: readonly { readonly modifiers: readonly string[]; readonly key: RegExp; readonly why: string }[] = [
    { modifiers: ["super"], key: /^l$/i, why: "locks the screen" },
    { modifiers: ["ctrl", "alt"], key: /^(Delete|End)$/, why: "opens the secure sign-in screen" },
    { modifiers: ["ctrl", "alt"], key: /^BackSpace$/, why: "ends the graphical session" },
    { modifiers: ["ctrl", "alt"], key: /^F([1-9]|1[0-2])$/, why: "switches to a text console" },
];

const assertNotLockout = (combo: string): void => {
    const chord = parseChord(combo);
    const held = [...chord.modifiers].sort().join("+");
    const blocked = LOCKOUT_CHORDS.find((rule) => [...rule.modifiers].sort().join("+") === held && rule.key.test(chord.key));
    if (blocked !== undefined) {
        throw new DesktopError(
            `Refused: ${combo} ${blocked.why}, and nothing driving this device can get back from there until a person signs in. Ask the user to do it themselves.`,
        );
    }
};

/* Text that would delete if a terminal ran it. Typing into a shell IS running a command, so text the command
   classifier reads as destructive needs the same "Run destructive commands" switch run_command does: without this,
   `device type "rm -rf ~\n"` is the spelling that gets past it. Ordinary prose matches nothing and costs nothing. */
export const assertTypable = (text: string, scopes: DeviceScopes): void => {
    // And `ic sandbox restart work` typed is the sandbox tools by another door, held to their switch.
    assertNoSandboxPower(text, scopes, "typed");
    assertNoScreenTrust(text, "typed");
    assertNoDeviceGrant(text, "typed");
    if (scopes.destructive === "on") {
        return;
    }
    const classes = destructiveClasses(text);
    if (classes.length > 0) {
        throw new ScopeError(
            `Refused: typed into a terminal, this would ${classes.map((commandClass) => COMMAND_CLASS_LABELS[commandClass]).join(" and ")} on this device, ` +
                `and "Run destructive commands" is switched off for it. Typing a command is running it, so the same switch decides. ` +
                `Turn it on in its capability card to allow this, or type something that does not delete.`,
        );
    }
};

// What the device's switches and the person at it allow. Every action but `wait` is judged, then put on the machine's own
// screen, and refused while its person pauses.
const deviceGate = (indicator: () => Indicator): ScreenGate<DeviceScopes> => ({
    look: (scopes) => assertScope(scopes, "screen"),
    drive: (scopes) => assertScope(scopes, "control"),
    typed: assertTypable,
    pressed: assertNotLockout,
    acting: async () => await indicator().control(calling.getStore()),
    // The confirming frame needs the `screen` grant too; a device driven but not watched gets this sentence instead.
    unseen: (scopes) => (scopes.screen === "on" ? undefined : `(No screenshot: "See the screen" is off for this device.)`),
});

// The screen tools over this machine's desktop. What the agent has been shown of it (every screenshot's frame, the refs of
// the newest element listing) is kept for the process's life, one record since every link drives the same one screen.
export const deviceScreen = (
    screen: () => Desktop,
    indicator: () => Indicator = machineIndicator,
    reach: () => Promise<void> = reachIntenticOsScreen,
) =>
    screenTools(
        {
            open: async () => {
                await reach();
                return { screen: screen() };
            },
            frames: new FrameLog(),
            refs: new ElementRefs(),
            pointerTool: "device",
            place: "this device",
            displays: true,
            // How much, not what: a clipboard routinely holds a password the user copied a minute ago, and the answer travels
            // back into a transcript. (2026-11-24: the comment said so while the code returned the whole text.)
            readsClipboard: false,
        },
        deviceGate(indicator),
    );
