import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { IntenticOsDisplayNameSchema } from "@intentic/sandbox-contract/schemas/intentic-os";
import {
    icOsGamesSetArgs,
    icOsGamesStatusArgs,
    IntenticOsComesFirstSchema,
    type IntenticOsGamesChange,
    IntenticOsGamesSchema,
} from "@intentic/sandbox-contract/schemas/intentic-os-games";
import { type McpTool, textResult } from "@intentic/sandbox-contract/peer-mcp-server";
import { z } from "zod";
import { deviceTool } from "../../device-tool.js";
import { assertScope } from "../../policy.js";
import { answerJson, answerOf, CHANGE_DEADLINE_MS, icOs, MANAGING, NO_SCREEN, type OsDeps, readOs, SEEING } from "./verb.js";

// WHAT A GAME IN FRONT GETS, on a machine with Intentic OS (2026-12-28), beside its other settings (settings.ts).

const gamesStatus = async (scopes: DeviceScopes, deps: OsDeps): Promise<string> =>
    answerJson(
        await readOs(
            scopes,
            deps,
            { args: icOsGamesStatusArgs(), failed: "ic could not say what a game gets on this device.", refusal: NO_SCREEN },
            IntenticOsGamesSchema,
        ),
    );

const gamesSet = async (change: IntenticOsGamesChange, scopes: DeviceScopes, deps: OsDeps): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const ofScreen = change.adaptiveSync !== undefined || change.tearing !== undefined;
    if (ofScreen !== (change.screen !== undefined)) {
        throw new Error("Nothing was changed: `adaptiveSync` and `tearing` are given together with the `screen` they are for.");
    }
    if (Object.values(change).every((value) => value === undefined)) {
        throw new Error("Nothing was changed: give at least one of the settings.");
    }
    const args = icOsGamesSetArgs(change);
    const run = await icOs(deps, { args, deadlineMs: CHANGE_DEADLINE_MS, failed: "What a game gets could not be changed.", refusal: NO_SCREEN });
    return answerJson(answerOf(run.output, IntenticOsGamesSchema, args.join(" ")));
};

export const gamesTools = (deps: OsDeps): McpTool<DeviceScopes>[] => [
    deviceTool({
        name: "os_games_status",
        description: `What a game in front gets on this device, as JSON from its \`ic os games status\`: whose window makes its sandbox come \`first\` for the processors, disk and memory (\`fullscreen\`, one that fills the screen; \`front\`, any in front; \`off\`), \`fullPower\` and \`nvidiaBoost\` while a game fills the screen, split-lock and GPU hang settings, HDMI and Bluetooth preferences, for each of the \`screens\` its \`adaptiveSync\` (variable refresh) and \`tearing\`, and the \`sandbox\` that comes first now. \`available\` false: this device or screen does not have it. The server edition has no screen and says so. Changes nothing. ${SEEING}`,
        input: z.object({}),
        run: async (_args, scopes) => textResult(await gamesStatus(scopes, deps)),
    }),
    deviceTool({
        name: "os_games_set",
        description: `Change what a game in front gets on this device through its \`ic os games set\`, now and at every start, and answer with os_games_status's JSON as it is after. Restart to apply the system-wide HDMI and Bluetooth settings. ${MANAGING}`,
        input: z.object({
            first: IntenticOsComesFirstSchema.optional().describe("Whose sandbox comes first; the others wait while there is not enough for all."),
            fullPower: z.boolean().optional().describe("The device's fastest profile for any full-screen game, louder and warmer; on mains only. A busy second graphics card in a laptop gets it without this."),
            nvidiaBoost: z.boolean().optional().describe("A laptop's NVIDIA card gets the power its processor leaves over."),
            relaxSplitLocks: z.boolean().optional().describe("Suspend the split-lock penalty during full-screen games. This may slow down other work."),
            stopHung: z.boolean().optional().describe("Close the process the graphics driver blames for a hang if it belongs to the full-screen sandbox."),
            hdmiAwake: z.boolean().optional().describe("Keep HDMI audio awake for the entire desktop session from the next sign-in. Uses more power."),
            fastBluetooth: z.boolean().optional().describe("Request short intervals for all Bluetooth LE devices. Can drain batteries faster."),
            disableErtm: z.boolean().optional().describe("Disable Bluetooth enhanced retransmission for controller compatibility. Affects all devices."),
            screen: IntenticOsDisplayNameSchema.optional().describe("The screen the next two are for, from os_games_status."),
            adaptiveSync: z.boolean().optional().describe("Variable refresh; some screens flicker with it."),
            tearing: z.boolean().optional().describe("Shows a picture at once, half over the one before: less delay, a torn picture."),
        }),
        run: async (change, scopes) => textResult(await gamesSet(change, scopes, deps)),
    }),
];
