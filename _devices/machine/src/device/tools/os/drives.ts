import { plural, sizeLabel } from "@intentic/base/format";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import {
    IC_OS_DRIVE_NO_ROOM_EXIT,
    icOsDriveEjectArgs,
    icOsDriveFilesArgs,
    icOsDriveImportArgs,
    icOsDrivesListArgs,
    IntenticOsBlockDeviceSchema,
    IntenticOsDriveFilesSchema,
    IntenticOsDriveImportSchema,
    IntenticOsDrivePathSchema,
    IntenticOsDrivesSchema,
    IntenticOsImportPathSchema,
    IntenticOsSandboxSlugSchema,
} from "@intentic/sandbox-contract/schemas/intentic-os";
import { type McpTool, textResult } from "@intentic/sandbox-contract/peer-mcp-server";
import { z } from "zod";
import { deviceTool } from "../../device-tool.js";
import { assertScope } from "../../policy.js";
import type { IcRun } from "../ic-run.js";
import { holdIcFlow } from "../sandboxes.js";
import { answerOf, OS_DEPS, type OsDeps, said } from "./os.js";
import { answerJson, icOs, MANAGING, readOs, type Refusal, SEEING, sentenceOf } from "./verb.js";

// THE DRIVES A PERSON PLUGS INTO THIS MACHINE, on Intentic OS: the USB sticks and disks and memory cards `ic os drives`
// lists, what is on one folder by folder, a copy of all of it or of one folder or file into a sandbox, and Eject. Part of
// the settings tools (settings.ts), and called the same way (verb.ts): a read takes either seeing switch, a change
// "Manage sandboxes on this device".

// Ejecting first writes out whatever the drive still has pending, which on a slow stick takes minutes.
const EJECT_DEADLINE_MS = 5 * 60_000;
// One folder of a drive: the first look opens it, which udisks may take a minute and a half over on an untidy filesystem.
const FILES_DEADLINE_MS = 2 * 60_000;
// An import has none: a big drive takes many minutes, and like an OS update it is left to finish.

const noRoom = (device: string, sandbox: string): Refusal => ({
    code: IC_OS_DRIVE_NO_ROOM_EXIT,
    says: (output) =>
        `There is not enough room in the sandbox "${sandbox}" for what is on ${device}, so nothing was copied. ${sentenceOf(output)}`.trim(),
});

export const drivesList = async (scopes: DeviceScopes, deps: OsDeps = OS_DEPS): Promise<string> =>
    answerJson(
        await readOs(
            scopes,
            deps,
            { args: icOsDrivesListArgs(), failed: "ic could not list the drives plugged into this device." },
            IntenticOsDrivesSchema,
        ),
    );

// One folder of a drive, its top unless `path` names one inside it. ic opens the drive read-only the first time.
export const driveFiles = async (device: string, path: string | undefined, scopes: DeviceScopes, deps: OsDeps = OS_DEPS): Promise<string> =>
    answerJson(
        await readOs(
            scopes,
            deps,
            { args: icOsDriveFilesArgs(device, path), deadlineMs: FILES_DEADLINE_MS, failed: `ic could not read ${path === undefined ? device : `${path} on ${device}`}.` },
            IntenticOsDriveFilesSchema,
        ),
    );

export interface DriveImportAsk {
    readonly device: string;
    readonly sandbox: string;
    // A folder inside the sandbox's /work; ic's own `/work/Imports/<label>-<date>` when unset.
    readonly path?: string | undefined;
    // Only this folder or file on the drive, from its top; everything on it when unset.
    readonly from?: string | undefined;
}

// A copy that can take many minutes: no deadline, and the sandbox it lands in is marked in flight for its whole length,
// as any ic flow on a sandbox is, so no background round starts an update under it. ic prints a progress line every few
// seconds and the result last; only the result is read.
export const driveImport = async ({ device, sandbox, path, from }: DriveImportAsk, scopes: DeviceScopes, deps: OsDeps = OS_DEPS): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const args = icOsDriveImportArgs(device, sandbox, path, from);
    const release = holdIcFlow(sandbox, { moves: false });
    let run: IcRun;
    try {
        run = await icOs(deps, {
            args,
            deadlineMs: undefined,
            failed: `Nothing more was copied from ${device} into "${sandbox}".`,
            refusal: noRoom(device, sandbox),
        });
    } finally {
        release();
    }
    const copied = answerOf(run.output, IntenticOsDriveImportSchema, args.join(" "));
    return `Copied ${plural(copied.files, "file")} (${sizeLabel(copied.bytes)}) from ${copied.device} into the sandbox "${copied.sandbox}", at ${copied.path}.\n\nThe drive is still plugged in: os_drive_eject before it is pulled out.`;
};

export const driveEject = async (device: string, scopes: DeviceScopes, deps: OsDeps = OS_DEPS): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const run = await icOs(deps, {
        args: icOsDriveEjectArgs(device),
        deadlineMs: EJECT_DEADLINE_MS,
        failed: `${device} could not be ejected. Do not pull it out yet.`,
    });
    return `${said(run, `Ejected ${device}.`)}\n\nIt can be pulled out now.`;
};

// USB drives and memory cards.
export const driveTools = (deps: OsDeps): McpTool<DeviceScopes>[] => [
    deviceTool({
        name: "os_drives_list",
        description: `The removable drives plugged into this device (USB sticks and disks, memory cards), as JSON from its \`ic os drives list\`: each filesystem's \`device\` (what os_drive_files, os_drive_import and os_drive_eject take), \`label\`, \`size\` in bytes, \`filesystem\`, where it is open (\`mountedAt\`, null while it is not), \`readOnly\`, \`model\` and \`kind\`. The machine's own disks are never listed. Changes nothing. ${SEEING}`,
        input: z.object({}),
        run: async (_args, scopes) => textResult(await drivesList(scopes, deps)),
    }),
    deviceTool({
        name: "os_drive_files",
        description: `What is in one folder of a removable drive, as JSON from this device's \`ic os drives files\`: its top, or \`path\` inside it. Each entry's \`name\`, \`kind\` (folder, file, link or other; a link is never followed), \`size\` in bytes for a file, \`modified\` in ms since the epoch, and \`hidden\` (dot files, and what Windows and macOS keep on a stick); folders first, at most 5,000, \`truncated\` when there were more. The first look opens the drive read-only, and it stays open until os_drive_eject; nothing on it is changed. ${SEEING}`,
        input: z.object({
            device: IntenticOsBlockDeviceSchema.describe("The drive's device, from os_drives_list, like /dev/sdb1."),
            path: IntenticOsDrivePathSchema.optional().describe("A folder on the drive, from its top, like DCIM/100CANON. Leave it out for the top."),
        }),
        run: async ({ device, path }, scopes) => textResult(await driveFiles(device, path, scopes, deps)),
    }),
    deviceTool({
        name: "os_drive_import",
        description: `Copy everything on a removable drive into a sandbox on this device, or only the one folder or file \`from\` names on it (see os_drive_files), through its \`ic os drives import\`: it lands in that sandbox's /work/Imports/<label>-<date> (a part keeps its name inside that folder), or in \`path\` inside its /work, and nothing on the drive is changed. A big drive takes many minutes, and the call returns when the copy is done, with how many files and bytes it copied and where. When it would not fit nothing is copied, and it says so. The sandbox is usually the one asking ("copy the stick into my sandbox"); confirm with the owner in chat before copying into any other. ${MANAGING}`,
        input: z.object({
            device: IntenticOsBlockDeviceSchema.describe("The drive's device, from os_drives_list, like /dev/sdb1."),
            sandbox: IntenticOsSandboxSlugSchema.describe("The slug of the sandbox to copy into, from list_sandboxes."),
            path: IntenticOsImportPathSchema.optional().describe(
                "A folder inside the sandbox's /work, like Photos/2026. Leave it out for /work/Imports/<label>-<date>.",
            ),
            from: IntenticOsDrivePathSchema.optional().describe(
                "Only this folder or file on the drive, from its top, like DCIM/100CANON (os_drive_files lists them). Leave it out for everything on it.",
            ),
        }),
        run: async ({ device, sandbox, path, from }, scopes) => textResult(await driveImport({ device, sandbox, path, from }, scopes, deps)),
    }),
    deviceTool({
        name: "os_drive_eject",
        description: `Eject a removable drive so it can be pulled out safely, through this device's \`ic os drives eject\`: whatever is still being written to it is finished first, then it is closed. Confirm with the owner in chat first unless they asked for it: a program or a copy still reading from it loses it. ${MANAGING}`,
        input: z.object({ device: IntenticOsBlockDeviceSchema.describe("The drive's device, from os_drives_list, like /dev/sdb1.") }),
        run: async ({ device }, scopes) => textResult(await driveEject(device, scopes, deps)),
    }),
];
