import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import type { IcRun } from "../ic-run.js";
import { icInFlight } from "../sandboxes.js";
import { driveImport } from "./drives.js";
import { layoutsMatching, osSettingsTools, soundInputSet, wifiConnect } from "./settings.js";
import type { OsDeps } from "./verb.js";
import { grantWith, saidBy } from "../../device-testing.js";

// The settings tools are thin callers of `ic os`: which argv each verb is, and that every golden answer reads, is the
// contract's to test (schemas/intentic-os.test.ts). Here is what this side decides: the switches, a password's way, ic's
// exit codes in words, and the calls that are more than one verb. ic is a fake that records what it was asked.

const scopes = (overrides: Partial<DeviceScopes> = {}): DeviceScopes => grantWith(["shell", "write", "screen", "control", "sandboxes"], overrides);

// The contract's example of every answer, the file ic's Rust is held to.
const GOLDEN_PATH = join(repoRoot(import.meta.url), "_shared/sandbox-contract/golden/intentic-os.json");
// SAFETY: the golden is this repository's own file; the assertions below fail on any answer it lacks.
const GOLDEN = JSON.parse(readFileSync(GOLDEN_PATH, "utf8")) as Record<string, object[]>;
const golden = (name: string): object => GOLDEN[name]?.[0] ?? {};

interface Asked {
    readonly args: readonly string[];
    readonly deadlineMs: number | undefined;
    readonly input: string | undefined;
}

// An ic that answers what `answer` makes of each call and remembers each argv, its deadline and its stdin.
const answering = (answer: (args: readonly string[]) => IcRun): { readonly deps: OsDeps; readonly asked: Asked[] } => {
    const asked: Asked[] = [];
    return {
        asked,
        deps: {
            ic: async (args, { deadlineMs, input }) => {
                asked.push({ args, deadlineMs, input });
                return answer(args);
            },
        },
    };
};
const fakeIc = (run: IcRun): ReturnType<typeof answering> => answering(() => run);
const ok = (output: string): IcRun => ({ code: 0, output });
// One golden answer the way ic prints it: a note on stderr first, then its one line of JSON.
const printed = (answer: object): IcRun => ok(`note: answered slowly\n${JSON.stringify(answer)}\n`);

// Every tool with arguments it takes. Whether release.json exists is all that is read of it, so any file stands in for it.
const CALLS: Record<string, Record<string, unknown>> = {
    os_wifi_connect: { ssid: "Office", password: "hunter22" },
    os_wifi_forget: { ssid: "Office" },
    os_wifi_radio: { on: false },
    os_sound_set: { volume: 20 },
    os_sound_output: { id: 58 },
    os_sound_input_set: { muted: true },
    os_sound_effects_set: { surround: true },
    os_display_set: { output: "DP-2", scale: 1.5 },
    os_display_arrange: { screens: [{ output: "DP-2", x: 1920, y: 0 }] },
    os_keyboard_set: { layout: "de" },
    os_pointer_set: { device: "touchpad", tap: true },
    os_brightness_set: { percent: 40 },
    os_games_set: { first: "front" },
    os_bluetooth_switch: { on: false },
    os_bluetooth_pair: { address: "AC:DE:48:00:11:23" },
    os_bluetooth_connect: { address: "AC:DE:48:00:11:22" },
    os_bluetooth_disconnect: { address: "AC:DE:48:00:11:22" },
    os_bluetooth_forget: { address: "AC:DE:48:00:11:22" },
    os_printers_add: { address: "192.168.1.40" },
    os_printers_sign_in: { id: "brother-hl-2030", user: "ann", password: "hunter22" },
    os_printers_remove: { id: "brother-hl-2030" },
    os_printers_prefer: { id: "brother-hl-2030" },
    os_printers_cancel: { job: 14 },
    os_printers_print: { file: join(homedir(), "Invoice.pdf") },
    os_scanners_scan: { to: join(homedir(), "Lease.pdf") },
    os_time_zone_set: { zone: "Europe/Warsaw" },
    os_screen_rest: { screen: "dark" },
    os_power_set: { darkAfterMinutes: 10 },
    os_drive_files: { device: "/dev/sda1" },
    os_drive_import: { device: "/dev/sda1", sandbox: "work" },
    os_drive_eject: { device: "/dev/sda1" },
};
const toolsOver = (deps: OsDeps): ReturnType<typeof osSettingsTools> => osSettingsTools(GOLDEN_PATH, deps);

test("the tools are offered on Intentic OS alone, a read behind either switch and a change behind Manage sandboxes, whatever else is on", async () => {
    expect(osSettingsTools(join(GOLDEN_PATH, "missing-release.json"))).toEqual([]);
    const ic = fakeIc({ code: 3, output: "not Intentic OS" });
    const tools = toolsOver(ic.deps);
    expect(tools.length).toBeGreaterThan(20);
    for (const { name, annotations, call } of tools) {
        const args = CALLS[name] ?? {};
        const refusing = annotations.readOnlyHint ? scopes({ shell: "off", sandboxes: "off" }) : scopes({ sandboxes: "off", destructive: "on" });
        await expect(call(args, refusing), name).rejects.toThrow(/Manage sandboxes on this device/);
    }
    expect(ic.asked).toEqual([]);
    for (const { name, annotations, call } of tools) {
        const allowed = annotations.readOnlyHint ? scopes({ sandboxes: "off" }) : scopes();
        await expect(call(CALLS[name] ?? {}, allowed), name).rejects.toThrow(/not running Intentic OS/);
    }
    expect(ic.asked).toHaveLength(tools.length);
});

test("a value that is no name, level or path here is refused before ic is asked, and a refused password is not quoted", async () => {
    const ic = fakeIc(ok(""));
    const tools = new Map(toolsOver(ic.deps).map((entry) => [entry.name, entry]));
    const twoLines = saidBy((await tools.get("os_wifi_connect")?.call({ ssid: "Office", password: "hunter22\nreboot" }, scopes())) ?? {});
    expect(twoLines).toContain("a Wi-Fi password is one line");
    expect(twoLines).not.toContain("hunter22");
    for (const [name, args] of [
        ["os_drive_import", { device: "/dev/../etc/shadow", sandbox: "work" }],
        ["os_drive_import", { device: "/dev/sda1", sandbox: "work", path: "../escape" }],
        ["os_drive_files", { device: "/dev/sda1", path: "../../etc" }],
        ["os_keyboard_set", { layout: "--help" }],
        ["os_time_zone_set", { zone: "../../etc/shadow" }],
        ["os_brightness_set", { percent: 0 }],
        ["os_games_set", { first: "always" }],
        ["os_games_set", { screen: "--json", tearing: true }],
        ["os_bluetooth_pair", { address: "--json" }],
        ["os_printers_add", { address: "--json" }],
        ["os_printers_sign_in", { id: "ricoh", user: "ann:a", password: "x" }],
        ["os_printers_remove", { id: "../spool" }],
        ["os_printers_print", { file: "/tmp/a.pdf", pages: "3-" }],
        ["os_scanners_show", { address: "--json" }],
    ] as const) {
        expect(await tools.get(name)?.call(args, scopes()), name).toMatchObject({ isError: true });
    }
    for (const [name, args] of [
        ["os_sound_set", {}],
        ["os_sound_input_set", {}],
        ["os_sound_effects_set", {}],
        ["os_display_set", { output: "DP-2" }],
        ["os_pointer_set", { device: "mouse" }],
        ["os_games_set", {}],
        ["os_games_set", { tearing: true }],
        ["os_games_set", { screen: "DP-1" }],
    ] as const) {
        await expect(tools.get(name)?.call(args, scopes()), name).rejects.toThrow(/^Nothing was changed/);
    }
    expect(ic.asked).toEqual([]);
});

test("a password reaches ic on stdin and nowhere in its argv; without one, ic is given nothing", async () => {
    const ic = fakeIc(ok("joined"));
    await wifiConnect("Neighbours 5G", "correct horse battery", scopes(), ic.deps);
    await wifiConnect("-Home Fiber", undefined, scopes(), ic.deps);
    expect(ic.asked).toEqual([
        {
            args: ["os", "network", "wifi", "connect", "--password-stdin", "--", "Neighbours 5G"],
            deadlineMs: 120_000,
            input: "correct horse battery",
        },
        { args: ["os", "network", "wifi", "connect", "--", "-Home Fiber"], deadlineMs: 120_000, input: undefined },
    ]);
});

test("a password never comes back in the answer, however ic ended and even from one that echoes it", async () => {
    const answers: string[] = [];
    for (const code of [0, 1, 5]) {
        answers.push(await wifiConnect("Office", "hunter22", scopes(), fakeIc({ code, output: "psk hunter22" }).deps).catch(String));
    }
    expect(answers[0]).toContain("psk <the password>");
    expect(answers[1]).toMatch(/could not join "Office"/);
    expect(answers[2]).toMatch(/"Office" did not accept that password/);
    expect(answers.join("\n")).not.toContain("hunter22");
    // One it was not given is asked for some way that leaves no copy in the chat.
    await expect(wifiConnect("Office", undefined, scopes(), fakeIc({ code: 5, output: "" }).deps)).rejects.toThrow(
        /needs a password.*Do not ask the owner to paste it into chat/,
    );
});

test("the server edition says it has no screen", async () => {
    const tools = toolsOver(fakeIc({ code: 4, output: "this edition has no screen" }).deps);
    for (const { name, call } of tools.filter((entry) => /display|keyboard|pointer|games|brightness|bluetooth_status/.test(entry.name))) {
        await expect(call(CALLS[name] ?? {}, scopes()), name).rejects.toThrow(/has no screen \(it is the server edition\)/);
    }
});

test("a microphone is picked before its level is set, so the level is the picked one's, and one that cannot be picked changes nothing", async () => {
    const after = golden("soundInputs");
    const ic = answering((args) => (args[2] === "input" ? ok("") : printed(after)));
    expect(JSON.parse(await soundInputSet({ id: 61, volume: 80, muted: false }, scopes(), ic.deps))).toEqual(after);
    expect(JSON.parse(await soundInputSet({ id: 61 }, scopes(), ic.deps))).toEqual(after);
    expect(ic.asked.map((asked) => asked.args.slice(2))).toEqual([
        ["input", "61"],
        ["set-input", "--volume", "80", "--unmute", "--json"],
        ["input", "61"],
        ["inputs", "--json"],
    ]);
    const gone = fakeIc({ code: 1, output: "error: no microphone 61" });
    await expect(soundInputSet({ id: 61, volume: 80 }, scopes(), gone.deps)).rejects.toThrow("error: no microphone 61");
    expect(gone.asked).toHaveLength(1);
});

test("only the effects named are changed, and the answer is all of them after", async () => {
    const after = golden("soundEffects");
    const ic = fakeIc(printed(after));
    const tools = new Map(toolsOver(ic.deps).map((entry) => [entry.name, entry]));
    const said = saidBy((await tools.get("os_sound_effects_set")?.call({ even: true, surround: false }, scopes())) ?? {});
    expect(JSON.parse(said)).toEqual(after);
    expect(ic.asked.map((asked) => asked.args.join(" "))).toEqual(["os sound set-effects --even on --surround off --json"]);
});

test("a layout search takes a code typed whole as that code alone, and anything else in every name, case and accents aside", () => {
    const layouts = [
        { layout: "de", name: "German", variants: [{ variant: "nodeadkeys", name: "German (no dead keys)" }] },
        {
            layout: "us",
            name: "English (US)",
            variants: [
                { variant: "dvorak", name: "English (Dvorak)" },
                { variant: "intl", name: "English (with dead keys)" },
            ],
        },
        { layout: "ru", name: "Russian", variants: [] },
        { layout: "fr", name: "French", variants: [{ variant: "bepo", name: "French (BEPO)" }] },
    ];
    const found = (search: string): string[] =>
        layoutsMatching(layouts, search).map(({ layout, variants }) => [layout, ...variants.map((variant) => variant.variant)].join(" "));
    // "de" is in "with dead keys" too.
    expect(found(" DE ")).toEqual(["de nodeadkeys"]);
    expect(found("uss")).toEqual(["ru"]);
    // Only the variants it names, unless the layout itself is named.
    expect(found("dvorak")).toEqual(["us dvorak"]);
    expect(found("Bépo")).toEqual(["fr bepo"]);
    expect(found("klingon")).toEqual([]);
});

describe("os_drive_import", () => {
    const stick = { device: "/dev/sda1", sandbox: "work" };
    const progress = JSON.stringify(golden("driveImportProgress"));

    test("holds the sandbox it copies into in flight for the whole copy, reads the result past the progress lines, and lets go however it ends", async () => {
        const during: boolean[] = [];
        const watching = (run: IcRun): OsDeps =>
            answering(() => {
                during.push(icInFlight.has("work"));
                return run;
            }).deps;
        expect(await driveImport(stick, scopes(), watching(ok([progress, progress, JSON.stringify(golden("driveImport"))].join("\n"))))).toStartWith(
            'Copied 42 files (117.7 MB) from /dev/sda1 into the sandbox "work", at /work/Imports/KINGSTON-2026-10-16.',
        );
        expect(icInFlight.has("work")).toBe(false);
        await expect(driveImport(stick, scopes(), watching({ code: 1, output: "docker: no such container" }))).rejects.toThrow(
            "docker: no such container",
        );
        expect(during).toEqual([true, true]);
        expect(icInFlight.has("work")).toBe(false);
    });

    test("a drive that would not fit says so in ic's own words, after its progress lines", async () => {
        const full = fakeIc({ code: 6, output: `${progress}\nneeds 7.2 GB, and work has 3.1 GB free` });
        await expect(driveImport(stick, scopes(), full.deps)).rejects.toThrow(/nothing was copied\. needs 7\.2 GB, and work has 3\.1 GB free$/);
    });
});
