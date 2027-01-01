import { existsSync } from "node:fs";
import { plural } from "@intentic/base/format";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import {
    IC_OS_WIFI_PASSWORD_EXIT,
    icOsDisplayArrangeArgs,
    icOsDisplayListArgs,
    icOsDisplaySetArgs,
    icOsKeyboardLayoutsArgs,
    icOsKeyboardSetArgs,
    icOsKeyboardStatusArgs,
    icOsNetworkStatusArgs,
    icOsSoundInputArgs,
    icOsSoundInputsArgs,
    icOsSoundOutputArgs,
    icOsSoundOutputsArgs,
    icOsSoundSetArgs,
    icOsSoundSetInputArgs,
    icOsSoundStatusArgs,
    icOsWifiConnectArgs,
    icOsWifiForgetArgs,
    icOsWifiListArgs,
    icOsWifiRadioArgs,
    INTENTIC_OS_RELEASE_PATH,
    IntenticOsDisplayListSchema,
    type IntenticOsDisplayMode,
    IntenticOsDisplayModeSchema,
    IntenticOsDisplayNameSchema,
    type IntenticOsDisplaySpot,
    IntenticOsDisplaySpotSchema,
    type IntenticOsKeyboardLayout,
    IntenticOsKeyboardLayoutsSchema,
    IntenticOsKeyboardStatusSchema,
    IntenticOsNetworkStatusSchema,
    IntenticOsScaleSchema,
    IntenticOsSoundInputsSchema,
    IntenticOsSoundOutputsSchema,
    IntenticOsSoundStatusSchema,
    IntenticOsSsidSchema,
    IntenticOsWifiListSchema,
    IntenticOsXkbNameSchema,
} from "@intentic/sandbox-contract/schemas/intentic-os";
import { type McpTool, textResult } from "@intentic/sandbox-contract/peer-mcp-server";
import { z } from "zod";
import { deviceTool } from "../../device-tool.js";
import { assertScope } from "../../policy.js";
import { bluetoothTools } from "./bluetooth.js";
import { brightnessTools } from "./brightness.js";
import { clockTools } from "./clock.js";
import { driveTools } from "./drives.js";
import { gamesTools } from "./games.js";
import { pointerTools } from "./pointer.js";
import { powerTools } from "./power.js";
import { printersTools } from "./printers.js";
import { scannersTools } from "./scanners.js";
import { soundEffectsTools } from "./soundEffects.js";
import {
    answerJson,
    answerOf,
    CHANGE_DEADLINE_MS,
    icOs,
    MANAGING,
    NO_SCREEN,
    OS_DEPS,
    type OsDeps,
    readOs,
    type Refusal,
    said,
    SEEING,
} from "./verb.js";

// THE MACHINE'S OWN SETTINGS, on Intentic OS (2026-10-16): its network, its sound, its screens, its keyboard, its pointer,
// its Bluetooth, its printers and scanners, when its screen rests and it sleeps, its clock and the drives a person plugs into it. Every setting a
// person can change at the machine (System settings, on its own screen) is a tool here too, so the agent in the machine's own sandbox can do what they would: "connect to the guest
// Wi-Fi", "turn it down", "copy the USB stick into my sandbox". Not its PIN, nor what a sandbox may do on its screen: those
// are the owner's (../shell.ts). Nor turning it off, which nothing on this side could take back. Thin callers of `ic os …`, like the OS tools beside them (os.ts): argv
// spelled by the contract, ic's JSON read as the contract's, ic's exit codes said in words, and nothing of WirePlumber,
// sway or the system's own sockets spoken here. A read takes either seeing switch; a change takes "Manage sandboxes on this
// device", the switch that already says a sandbox may look after this box.

// The Wi-Fi list rescans first, which takes a few seconds, longer with many networks in reach.
const SCAN_DEADLINE_MS = 60_000;
// Joining a network: ic gives it a minute and a half to answer and hand out an address.
const JOIN_DEADLINE_MS = 2 * 60_000;

// Where a Wi-Fi password comes from when this machine does not know it: never the chat, where it would stay in the
// transcript for good.
const PASSWORD_FROM =
    "Do not ask the owner to paste it into chat, where it would stay in the transcript: ask them to join the network in System settings on this machine's own screen, or to give you the password some way that leaves no copy in the conversation, and pass it as `password`.";

const wifiPassword = (ssid: string, given: boolean): Refusal => ({
    code: IC_OS_WIFI_PASSWORD_EXIT,
    says: (output) =>
        given
            ? `"${ssid}" did not accept that password, so this machine did not join it. ${PASSWORD_FROM}\n\n${output}`
            : `"${ssid}" needs a password this machine does not know, so it did not join it. ${PASSWORD_FROM}\n\n${output}`,
});

const networkStatus = async (scopes: DeviceScopes, deps: OsDeps = OS_DEPS): Promise<string> =>
    answerJson(
        await readOs(
            scopes,
            deps,
            { args: icOsNetworkStatusArgs(), failed: "ic could not say how this device is online." },
            IntenticOsNetworkStatusSchema,
        ),
    );

const wifiList = async (scopes: DeviceScopes, deps: OsDeps = OS_DEPS): Promise<string> =>
    answerJson(
        await readOs(
            scopes,
            deps,
            { args: icOsWifiListArgs(), deadlineMs: SCAN_DEADLINE_MS, failed: "ic could not list the Wi-Fi networks in reach of this device." },
            IntenticOsWifiListSchema,
        ),
    );

// The password reaches ic on its stdin and nowhere else: not its argv (readable by anyone on the machine), not an error
// (icOs cuts it out of ic's output), not the audit log (mcp.ts records its length).
export const wifiConnect = async (ssid: string, password: string | undefined, scopes: DeviceScopes, deps: OsDeps = OS_DEPS): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const given = password !== undefined;
    const run = await icOs(deps, {
        args: icOsWifiConnectArgs(ssid, given),
        deadlineMs: JOIN_DEADLINE_MS,
        input: password,
        failed: `This device could not join "${ssid}".`,
        refusal: wifiPassword(ssid, given),
    });
    return `${said(run, `Joined "${ssid}".`)}\n\nos_network_status says how this device is online now.`;
};

const wifiForget = async (ssid: string, scopes: DeviceScopes, deps: OsDeps = OS_DEPS): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const run = await icOs(deps, {
        args: icOsWifiForgetArgs(ssid),
        deadlineMs: CHANGE_DEADLINE_MS,
        failed: `This device could not forget "${ssid}".`,
    });
    return `${said(run, `Forgot "${ssid}".`)}\n\nThis device will not rejoin it by itself, and joining it again takes its password.`;
};

const wifiRadio = async (on: boolean, scopes: DeviceScopes, deps: OsDeps = OS_DEPS): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const run = await icOs(deps, {
        args: icOsWifiRadioArgs(on),
        deadlineMs: CHANGE_DEADLINE_MS,
        failed: `This device's Wi-Fi could not be turned ${on ? "on" : "off"}.`,
    });
    return on
        ? `${said(run, "Wi-Fi is on.")}\n\nA network this device knows is rejoined by itself; os_wifi_list shows what is in reach.`
        : `${said(run, "Wi-Fi is off.")}\n\nos_wifi_radio with \`on: true\`, or System settings on this machine's own screen, turns it back on.`;
};

const soundStatus = async (scopes: DeviceScopes, deps: OsDeps = OS_DEPS): Promise<string> =>
    answerJson(
        await readOs(scopes, deps, { args: icOsSoundStatusArgs(), failed: "ic could not say this device's sound." }, IntenticOsSoundStatusSchema),
    );

// Only the fields given, as the contract's argv builders take them.
const levelsGiven = (volume: number | undefined, muted: boolean | undefined): { volume?: number; muted?: boolean } => ({
    ...(volume === undefined ? {} : { volume }),
    ...(muted === undefined ? {} : { muted }),
});

// ic answers a change with the sound as it is after it, which is what the tool answers too.
const soundSet = async (
    { volume, muted }: { readonly volume?: number | undefined; readonly muted?: boolean | undefined },
    scopes: DeviceScopes,
    deps: OsDeps = OS_DEPS,
): Promise<string> => {
    assertScope(scopes, "sandboxes");
    if (volume === undefined && muted === undefined) {
        throw new Error("Nothing was changed: give `volume`, `muted`, or both.");
    }
    const args = icOsSoundSetArgs(levelsGiven(volume, muted));
    const run = await icOs(deps, { args, deadlineMs: CHANGE_DEADLINE_MS, failed: "This device's sound could not be changed." });
    return answerJson(answerOf(run.output, IntenticOsSoundStatusSchema, args.join(" ")));
};

const soundOutputs = async (scopes: DeviceScopes, deps: OsDeps = OS_DEPS): Promise<string> =>
    answerJson(
        await readOs(
            scopes,
            deps,
            { args: icOsSoundOutputsArgs(), failed: "ic could not list what plays sound on this device." },
            IntenticOsSoundOutputsSchema,
        ),
    );

const soundOutput = async (id: number, scopes: DeviceScopes, deps: OsDeps = OS_DEPS): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const run = await icOs(deps, {
        args: icOsSoundOutputArgs(id),
        deadlineMs: CHANGE_DEADLINE_MS,
        failed: `Sound could not be moved to output ${id}.`,
    });
    return `${said(run, `Sound now plays on output ${id}.`)}\n\nos_sound_status names it.`;
};

const soundInputs = async (scopes: DeviceScopes, deps: OsDeps = OS_DEPS): Promise<string> =>
    answerJson(
        await readOs(
            scopes,
            deps,
            { args: icOsSoundInputsArgs(), failed: "ic could not list this device's microphones." },
            IntenticOsSoundInputsSchema,
        ),
    );

// Which microphone, how loud it hears, or both: the pick first, so the level lands on the one picked. Answers with the
// microphones as they are after.
export const soundInputSet = async (
    { id, volume, muted }: { readonly id?: number | undefined; readonly volume?: number | undefined; readonly muted?: boolean | undefined },
    scopes: DeviceScopes,
    deps: OsDeps = OS_DEPS,
): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const levels = volume !== undefined || muted !== undefined;
    if (id === undefined && !levels) {
        throw new Error("Nothing was changed: give `id`, `volume` or `muted`.");
    }
    if (id !== undefined) {
        await icOs(deps, {
            args: icOsSoundInputArgs(id),
            deadlineMs: CHANGE_DEADLINE_MS,
            failed: `This device could not hear through microphone ${id}.`,
        });
    }
    const args = levels ? icOsSoundSetInputArgs(levelsGiven(volume, muted)) : icOsSoundInputsArgs();
    const run = await icOs(deps, { args, deadlineMs: CHANGE_DEADLINE_MS, failed: "This device's microphone could not be changed." });
    return answerJson(answerOf(run.output, IntenticOsSoundInputsSchema, args.join(" ")));
};

const displayList = async (scopes: DeviceScopes, deps: OsDeps = OS_DEPS): Promise<string> =>
    answerJson(
        await readOs(
            scopes,
            deps,
            { args: icOsDisplayListArgs(), failed: "ic could not list this device's screens.", refusal: NO_SCREEN },
            IntenticOsDisplayListSchema,
        ),
    );

const displaySet = async (
    output: string,
    { mode, scale }: { readonly mode?: IntenticOsDisplayMode | undefined; readonly scale?: number | undefined },
    scopes: DeviceScopes,
    deps: OsDeps = OS_DEPS,
): Promise<string> => {
    assertScope(scopes, "sandboxes");
    if (mode === undefined && scale === undefined) {
        throw new Error("Nothing was changed: give `mode`, `scale`, or both.");
    }
    const run = await icOs(deps, {
        args: icOsDisplaySetArgs(output, { ...(mode === undefined ? {} : { mode }), ...(scale === undefined ? {} : { scale }) }),
        deadlineMs: CHANGE_DEADLINE_MS,
        failed: `The screen ${output} could not be changed.`,
        refusal: NO_SCREEN,
    });
    return `${said(run, `Changed ${output}.`)}\n\nos_display_list shows it as it is now.`;
};

const displayArrange = async (screens: readonly IntenticOsDisplaySpot[], scopes: DeviceScopes, deps: OsDeps = OS_DEPS): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const run = await icOs(deps, {
        args: icOsDisplayArrangeArgs(screens),
        deadlineMs: CHANGE_DEADLINE_MS,
        failed: "The screens could not be arranged.",
        refusal: NO_SCREEN,
    });
    return `${said(run, "Arranged the screens.")}\n\nos_display_list shows where each stands now.`;
};

const keyboardStatus = async (scopes: DeviceScopes, deps: OsDeps = OS_DEPS): Promise<string> =>
    answerJson(
        await readOs(
            scopes,
            deps,
            { args: icOsKeyboardStatusArgs(), failed: "ic could not say this device's keyboard layout.", refusal: NO_SCREEN },
            IntenticOsKeyboardStatusSchema,
        ),
    );

// Case and accents set aside, so "francais" finds "French" by its variants and "Français" alike.
const folded = (text: string): string => text.normalize("NFD").replaceAll(/\p{M}/gu, "").toLowerCase();

// The layouts whose code or name `holds` says yes to: a layout it holds for with all its variants, and one it holds for
// only some variants of with those.
const layoutsWhere = (layouts: readonly IntenticOsKeyboardLayout[], holds: (code: string, name: string) => boolean): IntenticOsKeyboardLayout[] =>
    layouts.flatMap((layout) => {
        if (holds(layout.layout, layout.name)) {
            return [layout];
        }
        const variants = layout.variants.filter((variant) => holds(variant.variant, variant.name));
        return variants.length === 0 ? [] : [{ ...layout, variants }];
    });

// The layouts a search names, applied on this side since ic lists every layout xkb knows (about a hundred, some 40 KB).
// An xkb code typed whole ("de", "ch", "dvorak") means that code alone, or "de" would bring every layout "with dead
// keys"; anything else is looked for in every code and name. Pure, so the matching is asserted without an ic.
export const layoutsMatching = (layouts: readonly IntenticOsKeyboardLayout[], search: string): IntenticOsKeyboardLayout[] => {
    const wanted = folded(search.trim());
    const byCode = layoutsWhere(layouts, (code) => folded(code) === wanted);
    return byCode.length > 0 ? byCode : layoutsWhere(layouts, (code, name) => folded(code).includes(wanted) || folded(name).includes(wanted));
};

const keyboardLayouts = async (search: string | undefined, scopes: DeviceScopes, deps: OsDeps = OS_DEPS): Promise<string> => {
    const { layouts } = await readOs(
        scopes,
        deps,
        { args: icOsKeyboardLayoutsArgs(), failed: "ic could not list the keyboard layouts this device knows.", refusal: NO_SCREEN },
        IntenticOsKeyboardLayoutsSchema,
    );
    if (search === undefined || search.trim() === "") {
        return answerJson({ layouts });
    }
    const found = layoutsMatching(layouts, search);
    return found.length === 0
        ? `No keyboard layout or variant matches "${search}". Search by a language or country ("German", "Swiss") or by an xkb code ("de", "ch"), or leave \`search\` out for all ${plural(layouts.length, "layout")}.`
        : answerJson({ layouts: found });
};

const keyboardSet = async (layout: string, variant: string | undefined, scopes: DeviceScopes, deps: OsDeps = OS_DEPS): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const named = variant === undefined ? layout : `${layout} (${variant})`;
    const run = await icOs(deps, {
        args: icOsKeyboardSetArgs(layout, variant),
        deadlineMs: CHANGE_DEADLINE_MS,
        failed: `The keyboard layout could not be set to ${named}.`,
        refusal: NO_SCREEN,
    });
    return `${said(run, `The keyboard layout is ${named} now.`)}\n\nos_keyboard_status names it.`;
};

// A Wi-Fi password is one line, and reaches ic on stdin and nowhere else. A refusal of it names the rule broken, never
// the value (zod's messages do not quote a string's input), and the audit log records only its length (mcp.ts).
const WifiPasswordSchema = z
    .string()
    .min(1)
    .max(128)
    .refine((password) => !/[\r\n]/.test(password), "a Wi-Fi password is one line");

// The tools, in the voice of the OS tools beside them: what each reads or changes, what to call first, and, for the two
// that can take this machine off its network, that the caller's own link goes with it. Grouped by what they change,
// first Wi-Fi and how the device is online.
const NETWORK_TOOLS = (deps: OsDeps): McpTool<DeviceScopes>[] => [
    deviceTool({
        name: "os_network_status",
        description: `How this device is online right now, as JSON from its \`ic os network status\`: \`connected\`, \`kind\` (wifi, ethernet or none), \`name\` (the Wi-Fi network's or the wired connection's) and \`signal\` (Wi-Fi strength 0-100, null on a wire). Changes nothing: call it before any Wi-Fi change. ${SEEING}`,
        input: z.object({}),
        run: async (_args, scopes) => textResult(await networkStatus(scopes, deps)),
    }),
    deviceTool({
        name: "os_wifi_list",
        description: `The Wi-Fi networks in reach of this device, as JSON from its \`ic os network wifi list\`, after a fresh scan of a few seconds: each network once, strongest first, with its \`signal\` (0-100), whether it asks for a password (\`secured\`), whether this device has joined it before and rejoins it by itself (\`known\`) and whether it is the one in use (\`active\`). \`adapter\` false means this device has no Wi-Fi; \`enabled\` false means Wi-Fi is turned off (os_wifi_radio). Changes nothing. ${SEEING}`,
        input: z.object({}),
        run: async (_args, scopes) => textResult(await wifiList(scopes, deps)),
    }),
    deviceTool({
        name: "os_wifi_connect",
        description: `Join a Wi-Fi network by its name (\`ssid\`, as os_wifi_list gives it) through this device's \`ic os network wifi connect\`. A known network, or one that asks for no password, needs none. One that needs a password this device does not know is refused, saying so: never ask the owner to type a password into chat, where it stays in the transcript. Ask them to join it in System settings on this machine's own screen, or pass \`password\` only when you have it some way that leaves no copy in the conversation. It reaches ic on stdin, never a command line, and this device's audit log keeps only its length. While the device switches networks its connection drops for a moment. ${MANAGING}`,
        input: z.object({
            ssid: IntenticOsSsidSchema.describe("The network's name, exactly as os_wifi_list gives it."),
            password: WifiPasswordSchema.optional().describe("Only for a network that asks for one this device does not know yet."),
        }),
        run: async ({ ssid, password }, scopes) => textResult(await wifiConnect(ssid, password, scopes, deps)),
    }),
    deviceTool({
        name: "os_wifi_forget",
        description: `Forget a Wi-Fi network this device has joined before (\`known\` in os_wifi_list), through its \`ic os network wifi forget\`: it stops rejoining it by itself, and joining it again takes the password. Forgetting the network in use takes this device off it, and when Wi-Fi is how it is online (os_network_status) that cuts every sandbox here off from the internet, your own model included, until someone at the machine joins a network again: get the owner's yes in chat first. ${MANAGING}`,
        input: z.object({ ssid: IntenticOsSsidSchema.describe("The network's name, exactly as os_wifi_list gives it.") }),
        run: async ({ ssid }, scopes) => textResult(await wifiForget(ssid, scopes, deps)),
    }),
    deviceTool({
        name: "os_wifi_radio",
        description: `Turn this device's Wi-Fi on or off, through its \`ic os network wifi on|off\`. Turned on, it rejoins a network it knows by itself. Turned off while Wi-Fi is how this device is online (os_network_status), it cuts every sandbox here off from the internet, your own model included, so nothing on this side could turn it back on: only someone at the machine can. Get the owner's yes in chat before turning it off. ${MANAGING}`,
        input: z.object({ on: z.boolean().describe("true turns Wi-Fi on, false turns it off.") }),
        run: async ({ on }, scopes) => textResult(await wifiRadio(on, scopes, deps)),
    }),
];

// How loud this device plays and where, and how loud it hears and through what.
const SOUND_TOOLS = (deps: OsDeps): McpTool<DeviceScopes>[] => [
    deviceTool({
        name: "os_sound_status",
        description: `This device's sound, as JSON from its \`ic os sound status\`: the \`volume\` of what plays now (0-100), whether it is \`muted\`, and the speaker or headphones it plays on (\`output\`, null when there are none). Changes nothing. ${SEEING}`,
        input: z.object({}),
        run: async (_args, scopes) => textResult(await soundStatus(scopes, deps)),
    }),
    deviceTool({
        name: "os_sound_set",
        description: `Set this device's volume, mute or unmute it, or both, through its \`ic os sound set\`, and answer with the sound as it is after (os_sound_status's JSON). ${MANAGING}`,
        input: z.object({
            volume: z.number().min(0).max(100).optional().describe("The volume, 0-100."),
            muted: z.boolean().optional().describe("true mutes, false unmutes."),
        }),
        run: async ({ volume, muted }, scopes) => textResult(await soundSet({ volume, muted }, scopes, deps)),
    }),
    deviceTool({
        name: "os_sound_outputs",
        description: `Every speaker, headphone and screen that can play this device's sound, as JSON from its \`ic os sound outputs\`: each with the \`id\` os_sound_output takes, its \`name\`, and \`default\` on the one in use. An id can change when a device is plugged in again, so list before you switch. Changes nothing. ${SEEING}`,
        input: z.object({}),
        run: async (_args, scopes) => textResult(await soundOutputs(scopes, deps)),
    }),
    deviceTool({
        name: "os_sound_output",
        description: `Play this device's sound on another speaker, headphones or screen, by its \`id\` from os_sound_outputs, through its \`ic os sound output\`. ${MANAGING}`,
        input: z.object({ id: z.number().int().nonnegative().describe("The output's id, from os_sound_outputs.") }),
        run: async ({ id }, scopes) => textResult(await soundOutput(id, scopes, deps)),
    }),
    deviceTool({
        name: "os_sound_inputs",
        description: `This device's microphones, as JSON from its \`ic os sound inputs\`: the \`volume\` the one in use hears at (0-100), whether it is \`muted\`, and each with its \`id\`, its \`name\` and \`default\` on the one in use. Changes nothing, and hears nothing. ${SEEING}`,
        input: z.object({}),
        run: async (_args, scopes) => textResult(await soundInputs(scopes, deps)),
    }),
    deviceTool({
        name: "os_sound_input_set",
        description: `Choose the microphone this device hears through, how loud it hears, or mute it, and answer with the microphones as they are after (os_sound_inputs's JSON). ${MANAGING}`,
        input: z.object({
            id: z.number().int().nonnegative().optional().describe("The microphone's id, from os_sound_inputs. Leave it out for the one in use."),
            volume: z.number().min(0).max(100).optional().describe("How loud it hears, 0-100."),
            muted: z.boolean().optional().describe("true mutes it, false unmutes it."),
        }),
        run: async ({ id, volume, muted }, scopes) => textResult(await soundInputSet({ id, volume, muted }, scopes, deps)),
    }),
];

// The screens and the keyboard (desktop edition).
const SCREEN_TOOLS = (deps: OsDeps): McpTool<DeviceScopes>[] => [
    deviceTool({
        name: "os_display_list",
        description: `This device's screens, as JSON from its \`ic os display list\`: each by its connector \`name\` (\`eDP-1\`, \`HDMI-A-1\`), what it says it is (\`make\`, \`model\`), whether it is \`enabled\`, the mode it shows now (\`current\`: width, height and refresh in Hz), every mode it offers (\`modes\`) and its \`scale\`. One with a \`loweredFrom\` was set to that mode and got no picture in it, so it shows a slower one: its cable or port does not carry more. One with \`halfColours\` shows the mode it was set to, with colours in less detail for the same reason. One that is \`unseen\` was just plugged in, and nobody at the machine has said yet that there is a picture on it; \`safer\` is the mode to try when there is none. \`place\` is where one in use stands beside the others, in points: the pointer goes over where two of them touch. The server edition has no screen and says so. Changes nothing. ${SEEING}`,
        input: z.object({}),
        run: async (_args, scopes) => textResult(await displayList(scopes, deps)),
    }),
    deviceTool({
        name: "os_display_set",
        description: `Change one of this device's screens through its \`ic os display set\`: its \`mode\` (one of its \`modes\` in os_display_list, as given there), its \`scale\` (how much bigger everything is drawn, 0.5-4), or both. It changes what the person at the machine sees at once, so say what you are changing. ${MANAGING}`,
        input: z.object({
            output: IntenticOsDisplayNameSchema.describe("The screen's connector name, from os_display_list."),
            mode: IntenticOsDisplayModeSchema.optional().describe("One of the screen's modes, exactly as os_display_list gives it."),
            scale: IntenticOsScaleSchema.optional().describe("1 for none, 2 for twice the size; 0.5-4."),
        }),
        run: async ({ output, mode, scale }, scopes) => textResult(await displaySet(output, { mode, scale }, scopes, deps)),
    }),
    deviceTool({
        name: "os_display_arrange",
        description: `Say where this device's screens stand beside each other, through its \`ic os display arrange\`: the pointer goes over where their edges touch. Each takes its \`output\` and the top left corner it is to have, in the points of \`place\` in os_display_list. Ones that would lie over each other or apart are put edge to edge, and one left out stays where it is. ${MANAGING}`,
        input: z.object({
            screens: z.array(IntenticOsDisplaySpotSchema).min(1).max(16).describe("The screens, each by its connector name from os_display_list, and its corner."),
        }),
        run: async ({ screens }, scopes) => textResult(await displayArrange(screens, scopes, deps)),
    }),
    deviceTool({
        name: "os_keyboard_status",
        description: `This device's keyboard layout, as JSON from its \`ic os keyboard status\`: the \`layout\` as xkb names it (\`us\`, \`de\`), its \`variant\` (null for the layout's own) and its \`name\` for a person ("German (no dead keys)"). The server edition has no screen and says so. Changes nothing. ${SEEING}`,
        input: z.object({}),
        run: async (_args, scopes) => textResult(await keyboardStatus(scopes, deps)),
    }),
    deviceTool({
        name: "os_keyboard_layouts",
        description: `The keyboard layouts this device knows, as JSON from its \`ic os keyboard layouts\`, each with its variants. There are about a hundred, so give \`search\`: a language or country ("German", "Swiss") or an xkb code ("de", "ch"), case and accents aside. A layout it matches comes with all its variants, and one only some of whose variants match comes with those. Changes nothing. ${SEEING}`,
        input: z.object({
            search: z.string().max(100).optional().describe("Part of a layout's or variant's name or xkb code. Leave it out for every layout."),
        }),
        run: async ({ search }, scopes) => textResult(await keyboardLayouts(search, scopes, deps)),
    }),
    deviceTool({
        name: "os_keyboard_set",
        description: `Set this device's keyboard layout through its \`ic os keyboard set\`: a \`layout\` and optionally a \`variant\`, each as os_keyboard_layouts names it. It changes what every key the person at the machine presses types, at once and for every program. ${MANAGING}`,
        input: z.object({
            layout: IntenticOsXkbNameSchema.describe("The layout's xkb code, like de."),
            variant: IntenticOsXkbNameSchema.optional().describe("The variant's xkb code, like nodeadkeys. Leave it out for the layout's own."),
        }),
        run: async ({ layout, variant }, scopes) => textResult(await keyboardSet(layout, variant, scopes, deps)),
    }),
];

const SETTINGS_TOOLS = (deps: OsDeps): McpTool<DeviceScopes>[] => [
    ...NETWORK_TOOLS(deps),
    ...SOUND_TOOLS(deps),
    ...SCREEN_TOOLS(deps),
    ...brightnessTools(deps),
    ...pointerTools(deps),
    ...gamesTools(deps),
    ...soundEffectsTools(deps),
    ...bluetoothTools(deps),
    ...printersTools(deps),
    ...scannersTools(deps),
    ...powerTools(deps),
    ...clockTools(deps),
    ...driveTools(deps),
];

/** The settings tools, on a machine that is Intentic OS (its release.json exists) and nowhere else, like osTools. */
export const osSettingsTools = (release: string = INTENTIC_OS_RELEASE_PATH, deps: OsDeps = OS_DEPS): McpTool<DeviceScopes>[] =>
    existsSync(release) ? SETTINGS_TOOLS(deps) : [];
