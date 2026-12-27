import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import {
    icOsPointerSetArgs,
    icOsPointerStatusArgs,
    type IntenticOsPointerChange,
    type IntenticOsPointerDevice,
    IntenticOsPointerDeviceSchema,
    IntenticOsPointerStatusSchema,
} from "@intentic/sandbox-contract/schemas/intentic-os-pointer";
import { type McpTool, textResult } from "@intentic/sandbox-contract/peer-mcp-server";
import { z } from "zod";
import { deviceTool } from "../../device-tool.js";
import { assertScope } from "../../policy.js";
import { answerJson, answerOf, CHANGE_DEADLINE_MS, icOs, MANAGING, NO_SCREEN, OS_DEPS, type OsDeps, readOs, SEEING } from "./verb.js";

// THE TOUCHPAD AND THE MOUSE of a machine on Intentic OS (2026-12-22), beside its other settings (settings.ts): each
// device's own, since a person who wants one slower rarely wants both.

const pointerStatus = async (scopes: DeviceScopes, deps: OsDeps = OS_DEPS): Promise<string> =>
    answerJson(
        await readOs(
            scopes,
            deps,
            { args: icOsPointerStatusArgs(), failed: "ic could not say how this device's touchpad and mouse are set.", refusal: NO_SCREEN },
            IntenticOsPointerStatusSchema,
        ),
    );

// ic answers a change with both devices as they are after it, which is what the tool answers too.
const pointerSet = async (
    device: IntenticOsPointerDevice,
    { tap, naturalScroll, speed, acceleration }: { readonly [Field in keyof IntenticOsPointerChange]: IntenticOsPointerChange[Field] | undefined },
    scopes: DeviceScopes,
    deps: OsDeps = OS_DEPS,
): Promise<string> => {
    assertScope(scopes, "sandboxes");
    if (tap === undefined && naturalScroll === undefined && speed === undefined && acceleration === undefined) {
        throw new Error("Nothing was changed: give `tap`, `naturalScroll`, `speed` or `acceleration`.");
    }
    const args = icOsPointerSetArgs(device, {
        ...(tap === undefined ? {} : { tap }),
        ...(naturalScroll === undefined ? {} : { naturalScroll }),
        ...(speed === undefined ? {} : { speed }),
        ...(acceleration === undefined ? {} : { acceleration }),
    });
    const run = await icOs(deps, { args, deadlineMs: CHANGE_DEADLINE_MS, failed: `The ${device} could not be changed.`, refusal: NO_SCREEN });
    return answerJson(answerOf(run.output, IntenticOsPointerStatusSchema, args.join(" ")));
};

export const pointerTools = (deps: OsDeps): McpTool<DeviceScopes>[] => [
    deviceTool({
        name: "os_pointer_status",
        description: `How this device's \`touchpad\` and \`mouse\` move its pointer, as JSON from its \`ic os pointer status\`, each null while none is plugged in: \`speed\` (-100 to 100, 0 as the device came), \`naturalScroll\` (the page follows the fingers), on a touchpad \`tap\` (a tap clicks), and on a mouse \`acceleration\` (a quick move carries the pointer further than a slow one; off is the 1:1 movement of Windows with "Enhance pointer precision" off). The server edition has no screen and says so. Changes nothing. ${SEEING}`,
        input: z.object({}),
        run: async (_args, scopes) => textResult(await pointerStatus(scopes, deps)),
    }),
    deviceTool({
        name: "os_pointer_set",
        description: `Change this device's touchpad or mouse through its \`ic os pointer set\`, and answer with both as they are after (os_pointer_status's JSON). ${MANAGING}`,
        input: z.object({
            device: IntenticOsPointerDeviceSchema,
            tap: z.boolean().optional().describe("Whether a tap clicks. A touchpad only."),
            naturalScroll: z.boolean().optional().describe("Whether the page follows the fingers."),
            speed: z.number().int().min(-100).max(100).optional().describe("-100 slowest, 0 as the device came, 100 fastest."),
            acceleration: z.boolean().optional().describe("Whether a quick move carries the pointer further than a slow one. A mouse only."),
        }),
        run: async ({ device, tap, naturalScroll, speed, acceleration }, scopes) =>
            textResult(await pointerSet(device, { tap, naturalScroll, speed, acceleration }, scopes, deps)),
    }),
];
