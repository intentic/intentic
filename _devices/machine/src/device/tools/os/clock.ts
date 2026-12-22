import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import {
    icOsClockStatusArgs,
    icOsTimeZoneSetArgs,
    IntenticOsClockStatusSchema,
    IntenticOsTimeZoneSchema,
} from "@intentic/sandbox-contract/schemas/intentic-os-clock";
import { type McpTool, textResult } from "@intentic/sandbox-contract/peer-mcp-server";
import { z } from "zod";
import { deviceTool } from "../../device-tool.js";
import { assertScope } from "../../policy.js";
import { OS_DEPS, type OsDeps, said } from "./os.js";
import { answerJson, CHANGE_DEADLINE_MS, icOs, MANAGING, readOs, SEEING } from "./verb.js";

// THE CLOCK of a machine on Intentic OS (2026-12-22), beside its other settings (settings.ts): the network sets it, and
// the time zone it is shown in is the owner's. No listing of the zones: a model knows them by name, and ic refuses one
// the system does not.

export const clockStatus = async (scopes: DeviceScopes, deps: OsDeps = OS_DEPS): Promise<string> =>
    answerJson(
        await readOs(scopes, deps, { args: icOsClockStatusArgs(), failed: "ic could not say this device's time zone." }, IntenticOsClockStatusSchema),
    );

export const timeZoneSet = async (zone: string, scopes: DeviceScopes, deps: OsDeps = OS_DEPS): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const run = await icOs(deps, {
        args: icOsTimeZoneSetArgs(zone),
        deadlineMs: CHANGE_DEADLINE_MS,
        failed: `This device's time zone could not be set to ${zone}.`,
    });
    return said(run, `The time zone is ${zone} now.`);
};

export const clockTools = (deps: OsDeps): McpTool<DeviceScopes>[] => [
    deviceTool({
        name: "os_clock_status",
        description: `The time zone this device shows its time in (\`timezone\`, by its tz database name) and whether the network sets its clock now (\`synced\`), as JSON from its \`ic os clock status\`. Changes nothing. ${SEEING}`,
        input: z.object({}),
        run: async (_args, scopes) => textResult(await clockStatus(scopes, deps)),
    }),
    deviceTool({
        name: "os_time_zone_set",
        description: `Set the time zone this device shows its time in, through its \`ic os clock set-timezone\`. ${MANAGING}`,
        input: z.object({ zone: IntenticOsTimeZoneSchema.describe("Its tz database name, like Europe/Warsaw.") }),
        run: async ({ zone }, scopes) => textResult(await timeZoneSet(zone, scopes, deps)),
    }),
];
