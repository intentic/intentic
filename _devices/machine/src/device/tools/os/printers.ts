import { isAbsolute } from "node:path";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import {
    IC_OS_NO_PRINTER_EXIT,
    IC_OS_SIGN_IN_EXIT,
    icOsPrintersAddArgs,
    icOsPrintersCancelArgs,
    icOsPrintersLookArgs,
    icOsPrintersPreferArgs,
    icOsPrintersPrintArgs,
    icOsPrintersRemoveArgs,
    icOsPrintersSignInArgs,
    icOsPrintersStatusArgs,
    IntenticOsDeviceUserSchema,
    IntenticOsNearbyPrintersSchema,
    IntenticOsPrintedSchema,
    IntenticOsPrinterAddressSchema,
    IntenticOsPrinterIdSchema,
    IntenticOsPrintersSchema,
    type IntenticOsPrintOptions,
    IntenticOsPrintOptionsSchema,
} from "@intentic/sandbox-contract/schemas/intentic-os-printers";
import { type McpTool, textResult } from "@intentic/sandbox-contract/peer-mcp-server";
import { z } from "zod";
import { deviceTool } from "../../device-tool.js";
import { assertPath, assertScope } from "../../policy.js";
import { answerJson, answerOf, CHANGE_DEADLINE_MS, icOs, MANAGING, type OsDeps, readOs, type Refusal, said, SEEING } from "./verb.js";

// PRINTERS on a machine with Intentic OS (2026-12-31), beside its other settings (settings.ts): the ones added there, what
// else it can reach, and a file of that machine put on paper.

const LOOK_SECONDS = 5;
// Looking takes the seconds asked for, and asking each printer what it is some more.
const lookDeadlineMs = (seconds: number): number => (seconds + 30) * 1_000;
// Adding one asks it what it can do and may go through every driver there is; printing takes a long file in first.
const LONG_DEADLINE_MS = 2 * 60_000;

const NO_PRINTER: Refusal = {
    code: IC_OS_NO_PRINTER_EXIT,
    says: (output) => `This device has no such printer added. os_printers_status lists the ones it has.\n\n${output}`,
};

// A name and a password a printer or a scanner asks for. The password goes the way a Wi-Fi password does (settings.ts): to
// ic's stdin and nowhere else, and never by way of the chat.
const DevicePasswordSchema = z
    .string()
    .min(1)
    .max(512)
    .refine((password) => !/[\r\n]/.test(password), "a password is one line");
export const signInInput = {
    user: IntenticOsDeviceUserSchema.optional().describe("The name it knows somebody by; only with `password`."),
    password: DevicePasswordSchema.optional().describe("Only for one that asks for a name and a password; never ask the owner to type it into chat."),
};
/** The name and password as a run takes them: both or neither. */
export const signInOf = ({ user, password }: { readonly user?: string | undefined; readonly password?: string | undefined }): { readonly user?: string; readonly input?: string } => {
    if ((user === undefined) !== (password === undefined)) {
        throw new Error("Pass `user` and `password` together, or neither.");
    }
    return user === undefined || password === undefined ? {} : { user, input: password };
};
export const signInNeeded = (where: string): Refusal => ({
    code: IC_OS_SIGN_IN_EXIT,
    says: (output) =>
        `It wants a name and a password it was not given, or refused the ones it got. Do not ask the owner to paste them into chat, where they would stay in the transcript: ask them to sign in ${where} on this machine's own screen, or to give you both some way that leaves no copy in the conversation, and pass them as \`user\` and \`password\`.\n\n${output}`,
});
const SIGN_IN = signInNeeded("in System settings ▸ Printers and scanners");

const change = async (args: string[], failed: string, done: string, scopes: DeviceScopes, deps: OsDeps): Promise<string> => {
    assertScope(scopes, "sandboxes");
    return said(await icOs(deps, { args, deadlineMs: CHANGE_DEADLINE_MS, failed, refusal: NO_PRINTER }), done);
};

// A change that answers with JSON.
const changeJson = async <T extends object>(
    args: string[],
    failed: string,
    schema: z.ZodType<T>,
    scopes: DeviceScopes,
    deps: OsDeps,
    input?: string,
): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const run = await icOs(deps, { args, deadlineMs: LONG_DEADLINE_MS, input, failed, refusal: [NO_PRINTER, SIGN_IN] });
    return answerJson(answerOf(run.output, schema, args.slice(0, 3).join(" ")));
};

const print = async (file: string, how: IntenticOsPrintOptions, scopes: DeviceScopes, deps: OsDeps): Promise<string> => {
    assertScope(scopes, "sandboxes");
    // A page is as good as a read: the folders this device allows hold here too.
    const real = await assertPath(file, scopes, "print");
    return await changeJson(icOsPrintersPrintArgs(real, how), `${file} was not printed.`, IntenticOsPrintedSchema, scopes, deps);
};

const id = IntenticOsPrinterIdSchema.describe("The printer's id, from os_printers_status.");
const options = IntenticOsPrintOptionsSchema.shape;

export const printersTools = (deps: OsDeps): McpTool<DeviceScopes>[] => [
    deviceTool({
        name: "os_printers_status",
        description: `The printers added on this device, the preferred one first, as JSON from its \`ic os printers status\`: each with its \`id\`, \`name\`, \`connection\` (usb or network), \`state\` (ready, printing, stopped until a person sees to it, or away: off, unplugged or out of reach, and what is sent waits), its \`problems\` (sign-in: it wants a name and a password, and what was sent waits for them; no-paper, jam, ink-low, ink-out, open, other), whether it is \`preferred\`, prints in \`color\` and on both sides (\`twoSided\`), who it prints for (\`signIn\`, its \`user\` null for anybody), its \`papers\` with sizes in millimetres, its ink or toner (\`supplies\`, \`percent\` null where it does not say) and the \`jobs\` not on paper yet. A job whose \`failed\` is not null never will be, as its file needs a \`password\` or, for \`other\`, is damaged or of a kind this device cannot read; it is listed until it is cancelled, a day at most. Changes nothing. ${SEEING}`,
        input: z.object({}),
        run: async (_args, scopes) =>
            textResult(
                answerJson(
                    await readOs(
                        scopes,
                        deps,
                        { args: icOsPrintersStatusArgs(), failed: "ic could not say which printers this device has." },
                        IntenticOsPrintersSchema,
                    ),
                ),
            ),
    }),
    deviceTool({
        name: "os_printers_look",
        description: `Look for printers on this device's network and plugged into it, through its \`ic os printers look\`: each as JSON with its \`address\`, \`name\`, \`connection\`, whether it is \`added\` already, and how it \`works\` (\`itself\`: needs no driver, \`driver\`: this device has one for it, \`no\`: it has none, so it cannot print there), and whether it says that it wants a name and a password (\`signIn\`). Adds none. ${SEEING}`,
        input: z.object({ seconds: z.number().int().min(1).max(60).optional().describe(`How long to look; ${LOOK_SECONDS} unless said.`) }),
        run: async ({ seconds = LOOK_SECONDS }, scopes) =>
            textResult(
                answerJson(
                    await readOs(
                        scopes,
                        deps,
                        { args: icOsPrintersLookArgs(seconds), deadlineMs: lookDeadlineMs(seconds), failed: "This device could not look for printers." },
                        IntenticOsNearbyPrintersSchema,
                    ),
                ),
            ),
    }),
    deviceTool({
        name: "os_printers_add",
        description: `Add a printer to this device by its \`address\`, through its \`ic os printers add\`; answers with os_printers_status's JSON after. One plugged in over USB is added by itself. One that wants a name and a password is refused without them, saying so: ask the owner to add it in System settings on this machine's own screen, or pass \`user\` and \`password\` only when you have them some way that leaves no copy in the conversation. ${MANAGING}`,
        input: z.object({
            address: IntenticOsPrinterAddressSchema.describe("The printer's address, from os_printers_look, or its host name or IP address."),
            ...signInInput,
        }),
        run: async ({ address, ...login }, scopes) => {
            const { user, input } = signInOf(login);
            return textResult(await changeJson(icOsPrintersAddArgs(address, user), `${address} was not added.`, IntenticOsPrintersSchema, scopes, deps, input));
        },
    }),
    deviceTool({
        name: "os_printers_sign_in",
        description: `Give an added printer another name and password, through this device's \`ic os printers sign-in\`; what was held for want of them is printed then. Answers with os_printers_status's JSON after. ${MANAGING}`,
        input: z.object({ id, user: IntenticOsDeviceUserSchema.describe("The name the printer knows somebody by."), password: DevicePasswordSchema.describe("The password for it; never ask the owner to type it into chat.") }),
        run: async ({ id: which, user, password }, scopes) =>
            textResult(await changeJson(icOsPrintersSignInArgs(which, user), `${which} was not signed in to.`, IntenticOsPrintersSchema, scopes, deps, password)),
    }),
    deviceTool({
        name: "os_printers_remove",
        description: `Remove a printer from this device, and what waits on it, through its \`ic os printers remove\`. One plugged in over USB is refused: it would be added again at once. ${MANAGING}`,
        input: z.object({ id }),
        run: async ({ id: which }, scopes) =>
            textResult(await change(icOsPrintersRemoveArgs(which), `${which} was not removed.`, `${which} is removed.`, scopes, deps)),
    }),
    deviceTool({
        name: "os_printers_prefer",
        description: `Make a printer the one this device prints on when none is named, through its \`ic os printers prefer\`. ${MANAGING}`,
        input: z.object({ id }),
        run: async ({ id: which }, scopes) =>
            textResult(await change(icOsPrintersPreferArgs(which), `${which} is not the preferred printer.`, `${which} is the preferred printer.`, scopes, deps)),
    }),
    deviceTool({
        name: "os_printers_cancel",
        description: `Cancel something sent to a printer that is not on paper yet, through this device's \`ic os printers cancel\`. ${MANAGING}`,
        input: z.object({ job: z.number().int().positive().describe("The job's id, from os_printers_print or a printer's `jobs`.") }),
        run: async ({ job }, scopes) =>
            textResult(await change(icOsPrintersCancelArgs(job), `Job ${job} was not cancelled.`, `Job ${job} is cancelled.`, scopes, deps)),
    }),
    deviceTool({
        name: "os_printers_print",
        description: `Print a file that is on this device, in one of the folders it allows: a PDF, a picture or plain text, through its \`ic os printers print\`. Answers with the \`job\` and its \`printer\` once the printer's queue has the file, which is not on paper yet: os_printers_status lists it under \`jobs\` until it is, and says there if it \`failed\`. What is left out is the printer's own way. ${MANAGING}`,
        input: z.object({
            file: z.string().min(1).refine(isAbsolute, "a file's whole path, from the root").describe("The file's whole path on this device."),
            printer: options.printer.describe("The printer's id; the preferred one unless said."),
            copies: options.copies.describe("How many copies."),
            pages: options.pages.describe("Which pages, like 1-3,5; all unless said."),
            color: options.color.describe("false prints in black and white."),
            sides: options.sides.describe("one, or both sides turned at the long edge (a book) or the short one (a calendar)."),
            paper: options.paper.describe("A paper's id, from the printer's `papers`."),
            title: options.title.describe("What the job is called; the file's name unless said."),
        }),
        run: async ({ file, ...how }, scopes) => textResult(await print(file, how, scopes, deps)),
    }),
];
