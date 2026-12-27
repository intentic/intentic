import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import {
    icOsBrightnessArgs,
    IntenticOsBrightnessLevelSchema,
    IntenticOsBrightnessSchema,
} from "@intentic/sandbox-contract/schemas/intentic-os-brightness";
import { type McpTool, textResult } from "@intentic/sandbox-contract/peer-mcp-server";
import { z } from "zod";
import { deviceTool } from "../../device-tool.js";
import { assertScope } from "../../policy.js";
import { answerJson, answerOf, CHANGE_DEADLINE_MS, icOs, MANAGING, NO_SCREEN, type OsDeps, readOs, SEEING } from "./verb.js";

// HOW BRIGHT A LAPTOP'S OWN SCREEN IS, on a machine with Intentic OS (2026-12-27), beside its other settings (settings.ts).

const brightnessStatus = async (scopes: DeviceScopes, deps: OsDeps): Promise<string> =>
    answerJson(
        await readOs(
            scopes,
            deps,
            { args: icOsBrightnessArgs(), failed: "ic could not say how bright this device's screen is.", refusal: NO_SCREEN },
            IntenticOsBrightnessSchema,
        ),
    );

const brightnessSet = async (percent: number, scopes: DeviceScopes, deps: OsDeps): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const args = icOsBrightnessArgs(percent);
    const run = await icOs(deps, { args, deadlineMs: CHANGE_DEADLINE_MS, failed: "The brightness could not be changed.", refusal: NO_SCREEN });
    return answerJson(answerOf(run.output, IntenticOsBrightnessSchema, args.join(" ")));
};

export const brightnessTools = (deps: OsDeps): McpTool<DeviceScopes>[] => [
    deviceTool({
        name: "os_brightness_status",
        description: `How bright this device's built-in screen is, as JSON from its \`ic os display brightness\`: the \`panel\`'s connector name and its \`percent\` (1-100), both null on a device without one; a screen on a cable is set with its own buttons. The server edition has no screen and says so. Changes nothing. ${SEEING}`,
        input: z.object({}),
        run: async (_args, scopes) => textResult(await brightnessStatus(scopes, deps)),
    }),
    deviceTool({
        name: "os_brightness_set",
        description: `Set how bright this device's built-in screen is, now and at every start, through its \`ic os display brightness\`, and answer with it as it is after (os_brightness_status's JSON). ${MANAGING}`,
        input: z.object({ percent: IntenticOsBrightnessLevelSchema.describe("1 the darkest that can still be read, 100 the brightest.") }),
        run: async ({ percent }, scopes) => textResult(await brightnessSet(percent, scopes, deps)),
    }),
];
