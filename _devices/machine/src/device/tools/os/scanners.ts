import { isAbsolute } from "node:path";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import {
    icOsScannersLookArgs,
    icOsScannersScanArgs,
    icOsScannersShowArgs,
    IntenticOsNearbyScannersSchema,
    IntenticOsScannedSchema,
    IntenticOsScannerAddressSchema,
    IntenticOsScannerSchema,
    type IntenticOsScanOptions,
    IntenticOsScanOptionsSchema,
} from "@intentic/sandbox-contract/schemas/intentic-os-scanners";
import { type McpTool, textResult } from "@intentic/sandbox-contract/peer-mcp-server";
import { z } from "zod";
import { deviceTool } from "../../device-tool.js";
import { assertPath, assertScope } from "../../policy.js";
import { signInInput, signInNeeded, signInOf } from "./printers.js";
import { answerJson, answerOf, icOs, MANAGING, type OsDeps, readOs, SEEING } from "./verb.js";

// SCANNERS on a machine with Intentic OS (2027-01-01), beside its printers (printers.ts): the ones it can reach, and what
// lies on one made into a file of that machine.

const LOOK_SECONDS = 5;
// A driver for an older scanner takes its time to look at every cable.
const lookDeadlineMs = (seconds: number): number => (seconds + 40) * 1_000;
const SHOW_DEADLINE_MS = 90_000;
// A stack of fifty pages, both sides, on a slow one. ic stops the scanner when it is stopped itself.
const SCAN_DEADLINE_MS = 20 * 60_000;

const SIGN_IN = signInNeeded("when they scan in System settings ▸ Printers and scanners");

const scan = async (
    address: string | undefined,
    how: IntenticOsScanOptions,
    to: string,
    login: { readonly user?: string | undefined; readonly password?: string | undefined },
    scopes: DeviceScopes,
    deps: OsDeps,
): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const { user, input } = signInOf(login);
    const real = await assertPath(to, scopes, "save a scan as");
    const run = await icOs(deps, {
        args: icOsScannersScanArgs(address, how, real, user),
        deadlineMs: SCAN_DEADLINE_MS,
        input,
        failed: "Nothing was scanned.",
        refusal: SIGN_IN,
    });
    return answerJson(answerOf(run.output, IntenticOsScannedSchema, "os scanners scan"));
};

const ADDRESS = "The scanner's address, from os_scanners_look, or its host name or IP address; the only one there is unless said.";
const options = IntenticOsScanOptionsSchema.shape;

export const scannersTools = (deps: OsDeps): McpTool<DeviceScopes>[] => [
    deviceTool({
        name: "os_scanners_look",
        description: `Look for scanners on this device's network and plugged into it, through its \`ic os scanners look\`: each as JSON with its \`address\`, \`name\` and \`connection\` (usb or network). None has to be added anywhere. ${SEEING}`,
        input: z.object({ seconds: z.number().int().min(1).max(60).optional().describe(`How long to look; ${LOOK_SECONDS} unless said.`) }),
        run: async ({ seconds = LOOK_SECONDS }, scopes) =>
            textResult(
                answerJson(
                    await readOs(
                        scopes,
                        deps,
                        { args: icOsScannersLookArgs(seconds), deadlineMs: lookDeadlineMs(seconds), failed: "This device could not look for scanners." },
                        IntenticOsNearbyScannersSchema,
                    ),
                ),
            ),
    }),
    deviceTool({
        name: "os_scanners_show",
        description: `What one scanner can do, as JSON from this device's \`ic os scanners show\`: its \`sources\` (\`glass\`, \`feeder\`, \`both-sides\` of what is in the feeder), each with whether it scans in \`color\` and in \`gray\`, its resolutions (\`dpis\`) and the \`papers\` that fit it. Scans nothing. ${SEEING}`,
        input: z.object({ address: IntenticOsScannerAddressSchema.optional().describe(ADDRESS), ...signInInput }),
        run: async ({ address, ...login }, scopes) => {
            const { user, input } = signInOf(login);
            return textResult(
                answerJson(
                    await readOs(
                        scopes,
                        deps,
                        { args: icOsScannersShowArgs(address, user), deadlineMs: SHOW_DEADLINE_MS, input, failed: "The scanner did not answer.", refusal: SIGN_IN },
                        IntenticOsScannerSchema,
                    ),
                ),
            );
        },
    }),
    deviceTool({
        name: "os_scanners_scan",
        description: `Scan what lies on a scanner, or every page in its feeder, into a file on this device in one of the folders it allows, through its \`ic os scanners scan\`: a PDF with every page when \`to\` ends in .pdf, a picture of each page when it ends in .jpg. Answers once it is done, with the number of \`pages\`, the \`files\` (nothing that is there is written over, so one may be called \`Scan (2).pdf\`) and the \`problem\` that ended it early, null when there was none; the pages before it are kept. Somebody has to have put the paper there. ${MANAGING}`,
        input: z.object({
            address: IntenticOsScannerAddressSchema.optional().describe(ADDRESS),
            to: z
                .string()
                .refine(isAbsolute, "a file's whole path, from the root")
                .refine((file) => /\.(pdf|jpe?g)$/i.test(file), "a file name that ends in .pdf or .jpg")
                .describe("The file's whole path on this device, which ends in .pdf or .jpg."),
            source: options.source.describe("glass, feeder, or both-sides of what is in the feeder; otherwise the feeder when the scanner says that it has paper in it."),
            color: options.color.describe("false scans in grey."),
            dpi: options.dpi.describe("How fine, 300 unless said; the closest the scanner has is taken."),
            paper: options.paper.describe("A paper's id, from os_scanners_show; the first one there unless said."),
            ...signInInput,
        }),
        run: async ({ address, to, user, password, ...how }, scopes) => textResult(await scan(address, how, to, { user, password }, scopes, deps)),
    }),
];
