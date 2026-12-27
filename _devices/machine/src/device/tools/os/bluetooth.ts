import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import {
    IC_OS_NO_BLUETOOTH_EXIT,
    icOsBluetoothConnectArgs,
    icOsBluetoothDisconnectArgs,
    icOsBluetoothForgetArgs,
    icOsBluetoothPairArgs,
    icOsBluetoothScanArgs,
    icOsBluetoothStatusArgs,
    icOsBluetoothSwitchArgs,
    IntenticOsBluetoothAddressSchema,
    type IntenticOsBluetoothPairing,
    IntenticOsBluetoothPairingSchema,
    IntenticOsBluetoothSchema,
} from "@intentic/sandbox-contract/schemas/intentic-os-bluetooth";
import { type McpTool, textResult } from "@intentic/sandbox-contract/peer-mcp-server";
import { z } from "zod";
import { deviceTool } from "../../device-tool.js";
import { assertScope } from "../../policy.js";
import { answerJson, CHANGE_DEADLINE_MS, icOs, MANAGING, NO_SCREEN, OS_DEPS, type OsDeps, readOs, said, SEEING, sentenceOf } from "./verb.js";

// BLUETOOTH on a machine with Intentic OS (2026-12-27), beside its other settings (settings.ts). Pairing is the one of these
// verbs that wants a person: a keyboard is paired by typing a code on it. So that call answers with the code while ic goes on
// pairing, and what became of it is in the status.

const SCAN_SECONDS = 8;
// Looking takes the seconds asked for, and BlueZ some more to start.
const scanDeadlineMs = (seconds: number): number => (seconds + 30) * 1_000;
// ic gives a person 90 seconds to type a code, and looks for the device for 20 before that.
const PAIR_DEADLINE_MS = 4 * 60_000;

const bluetoothStatus = async (scopes: DeviceScopes, deps: OsDeps = OS_DEPS): Promise<string> =>
    answerJson(
        await readOs(
            scopes,
            deps,
            { args: icOsBluetoothStatusArgs(), failed: "ic could not say how this device's Bluetooth is.", refusal: NO_SCREEN },
            IntenticOsBluetoothSchema,
        ),
    );

const NO_ADAPTER = {
    code: IC_OS_NO_BLUETOOTH_EXIT,
    says: (output: string) => `This device has no Bluetooth, or none its system has a driver for.\n\n${output}`,
};

const scan = async (seconds: number, scopes: DeviceScopes, deps: OsDeps): Promise<string> =>
    answerJson(
        await readOs(
            scopes,
            deps,
            {
                args: icOsBluetoothScanArgs(seconds),
                deadlineMs: scanDeadlineMs(seconds),
                failed: "This device could not look for Bluetooth devices.",
                refusal: NO_ADAPTER,
            },
            IntenticOsBluetoothSchema,
        ),
    );

const change = async (args: string[], failed: string, done: string, scopes: DeviceScopes, deps: OsDeps): Promise<string> => {
    assertScope(scopes, "sandboxes");
    return said(await icOs(deps, { args, deadlineMs: CHANGE_DEADLINE_MS, failed, refusal: NO_ADAPTER }), done);
};

const pairingLine = (line: string): IntenticOsBluetoothPairing | undefined => {
    if (!line.trimStart().startsWith("{")) {
        return undefined;
    }
    try {
        return IntenticOsBluetoothPairingSchema.safeParse(JSON.parse(line)).data;
    } catch {
        // a line that is not JSON is ic's prose
        return undefined;
    }
};

export const pair = async (address: string, scopes: DeviceScopes, deps: OsDeps = OS_DEPS): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const code = Promise.withResolvers<string>();
    // An empty standard input says that nobody is here to compare a code, which ic then refuses for this device.
    const run = icOs(deps, {
        args: icOsBluetoothPairArgs(address),
        deadlineMs: PAIR_DEADLINE_MS,
        input: "",
        failed: `${address} was not paired.`,
        refusal: NO_ADAPTER,
        onLine: (line) => {
            const step = pairingLine(line);
            if (step !== undefined && "ask" in step && step.ask === "type") {
                code.resolve(step.code);
            }
        },
    });
    const ended = run.then((done) => `${sentenceOf(done.output) || `${address} is paired.`}\n\nos_bluetooth_status says how it is now.`);
    // A failure after the code was answered with is in the status, and nobody waits for it here any more.
    ended.catch(() => undefined);
    return await Promise.race([
        ended,
        code.promise.then(
            (digits) =>
                `Pairing waits for the person at the device: ask them to type ${digits} on ${address}, then Enter, within a minute. Then call os_bluetooth_status: it is done once the device is \`paired\` and \`connected\`.`,
        ),
    ]);
};

const address = IntenticOsBluetoothAddressSchema.describe("The device's address, from os_bluetooth_status or os_bluetooth_scan.");

export const bluetoothTools = (deps: OsDeps): McpTool<DeviceScopes>[] => [
    deviceTool({
        name: "os_bluetooth_status",
        description: `This device's Bluetooth, as JSON from its \`ic os bluetooth status\`: whether it has an \`adapter\`, whether it is \`enabled\`, and its paired \`devices\`, each with its \`address\`, \`name\`, \`kind\` (keyboard, mouse, headphones, controller…), whether it is \`connected\` and its \`battery\` (0-100, null where it does not say). The server edition has none and says so. Changes nothing. ${SEEING}`,
        input: z.object({}),
        run: async (_args, scopes) => textResult(await bluetoothStatus(scopes, deps)),
    }),
    deviceTool({
        name: "os_bluetooth_scan",
        description: `Look for Bluetooth devices near this device that wait to be paired, through its \`ic os bluetooth scan\`: os_bluetooth_status's JSON with those beside the paired ones (\`paired\` false). The device has to be in its pairing mode, which most enter with a button held for some seconds. Phones, computers and televisions are left out. Pairs with nothing. ${SEEING}`,
        input: z.object({ seconds: z.number().int().min(1).max(60).optional().describe(`How long to look; ${SCAN_SECONDS} unless said.`) }),
        run: async ({ seconds }, scopes) => textResult(await scan(seconds ?? SCAN_SECONDS, scopes, deps)),
    }),
    deviceTool({
        name: "os_bluetooth_pair",
        description: `Pair this device with one near it and connect it, by its \`address\` from os_bluetooth_scan, through its \`ic os bluetooth pair\`; it comes back by itself from then on. Pair only what the owner asked for. A keyboard answers with a code, which the person has to type on it while pairing goes on. A device that shows a code to compare is refused here: ask the owner to pair it in System settings. ${MANAGING}`,
        input: z.object({ address }),
        run: async ({ address: which }, scopes) => textResult(await pair(which, scopes, deps)),
    }),
    deviceTool({
        name: "os_bluetooth_connect",
        description: `Connect a paired Bluetooth device that is on and near, through this device's \`ic os bluetooth connect\`. Headphones then play its sound (os_sound_outputs). ${MANAGING}`,
        input: z.object({ address }),
        run: async ({ address: which }, scopes) =>
            textResult(await change(icOsBluetoothConnectArgs(which), `${which} could not be connected.`, `${which} is connected.`, scopes, deps)),
    }),
    deviceTool({
        name: "os_bluetooth_disconnect",
        description: `Let a connected Bluetooth device go, through this device's \`ic os bluetooth disconnect\`; it stays paired. Not the keyboard or the mouse the person at the machine is using, unless they ask. ${MANAGING}`,
        input: z.object({ address }),
        run: async ({ address: which }, scopes) =>
            textResult(
                await change(icOsBluetoothDisconnectArgs(which), `${which} could not be disconnected.`, `${which} is disconnected.`, scopes, deps),
            ),
    }),
    deviceTool({
        name: "os_bluetooth_forget",
        description: `Undo the pairing with a Bluetooth device, through this device's \`ic os bluetooth forget\`: using it again takes pairing it again, by a person at the machine. Get the owner's yes in chat first. ${MANAGING}`,
        input: z.object({ address }),
        run: async ({ address: which }, scopes) =>
            textResult(await change(icOsBluetoothForgetArgs(which), `${which} could not be forgotten.`, `${which} is forgotten.`, scopes, deps)),
    }),
    deviceTool({
        name: "os_bluetooth_switch",
        description: `Turn this device's Bluetooth on or off, now and at every start, through its \`ic os bluetooth on|off\`. Off lets go of everything connected: a person whose only keyboard or mouse is Bluetooth is then without one, so get the owner's yes in chat first. ${MANAGING}`,
        input: z.object({ on: z.boolean().describe("true turns Bluetooth on, false turns it off.") }),
        run: async ({ on }, scopes) =>
            textResult(
                await change(
                    icOsBluetoothSwitchArgs(on),
                    `Bluetooth could not be turned ${on ? "on" : "off"}.`,
                    `Bluetooth is ${on ? "on" : "off"}.`,
                    scopes,
                    deps,
                ),
            ),
    }),
];
