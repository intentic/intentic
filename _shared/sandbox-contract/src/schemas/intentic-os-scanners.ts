import { z } from "zod";
import { IntenticOsDeviceUserSchema, IntenticOsPaperSchema } from "./intentic-os-printers.js";

// SCANNERS on a machine with Intentic OS (2027-01-01), beside its printers (intentic-os-printers.ts): what `ic os scanners`
// prints and is asked, held to the same golden (golden/intentic-os.json). A scanner is not added anywhere: the ones that
// are there are found when somebody looks. One that wants a name and a password ends a verb with IC_OS_SIGN_IN_EXIT.

// Where a scanner is, as `look` answers it. A person may type a host or an address instead.
export const IntenticOsScannerAddressSchema = z
    .string()
    .min(1)
    .max(1024)
    .regex(/^[^\s-][^\s]*$/, "a scanner's address: one from `look`, or a host name or IP address");

// `ic os scanners look --json`: what is plugged in and on the network; with `--follow` a line of it at every change, until
// its standard input ends.
export const IntenticOsNearbyScannerSchema = z.object({ address: IntenticOsScannerAddressSchema, name: z.string(), connection: z.enum(["usb", "network"]) });
export type IntenticOsNearbyScanner = z.infer<typeof IntenticOsNearbyScannerSchema>;
export const IntenticOsNearbyScannersSchema = z.object({ scanners: z.array(IntenticOsNearbyScannerSchema) });
export type IntenticOsNearbyScanners = z.infer<typeof IntenticOsNearbyScannersSchema>;

// Where it takes paper from: its glass, its feeder, or its feeder with both sides read.
export const IntenticOsScanSourceSchema = z.enum(["glass", "feeder", "both-sides"]);
export type IntenticOsScanSource = z.infer<typeof IntenticOsScanSourceSchema>;

// `ic os scanners show <address> --json`: what it can do. `source` is where it takes paper from when nobody says, which is
// its feeder while there is paper in it. `dpis` rise and `papers` start with what people there write on;
// neither is empty, and nor is `sources`.
export const IntenticOsScannerSchema = z.object({
    address: IntenticOsScannerAddressSchema,
    name: z.string(),
    source: IntenticOsScanSourceSchema,
    sources: z
        .array(
            z.object({
                id: IntenticOsScanSourceSchema,
                color: z.boolean(),
                gray: z.boolean(),
                dpis: z.array(z.number().int().positive()).min(1),
                papers: z.array(IntenticOsPaperSchema).min(1),
            }),
        )
        .min(1),
});
export type IntenticOsScanner = z.infer<typeof IntenticOsScannerSchema>;

// Why there are no pages, or no more of them. What came before paper got stuck is kept all the same.
export const IntenticOsScanProblemSchema = z.enum(["no-paper", "jam", "open", "busy", "away", "stopped", "sign-in", "other"]);
export type IntenticOsScanProblem = z.infer<typeof IntenticOsScanProblemSchema>;

// A page as it came: a JPEG, `width` by `height` dots.
export const IntenticOsScannedPageSchema = z.object({
    file: z.string().min(1),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    dpi: z.number().int().positive(),
});
export type IntenticOsScannedPage = z.infer<typeof IntenticOsScannedPageSchema>;

// A line of `ic os scanners scan --json`: with `--into` one for each page as soon as it is there, and one at the end, also
// where nothing came of it (the exit code is then not 0).
export const IntenticOsScannedSchema = z.union([
    z.object({ page: IntenticOsScannedPageSchema }),
    z.object({
        done: z.object({ pages: z.number().int().nonnegative(), files: z.array(z.string().min(1)), problem: IntenticOsScanProblemSchema.catch("other").nullable() }),
    }),
]);
export type IntenticOsScanned = z.infer<typeof IntenticOsScannedSchema>;

/** How paper becomes a file; what is left out is the scanner's own way, in colour at 300 dpi. */
export const IntenticOsScanOptionsSchema = z.object({
    source: IntenticOsScanSourceSchema.optional(),
    color: z.boolean().optional(),
    // The closest it has is taken.
    dpi: z.number().int().min(50).max(1200).optional(),
    paper: z
        .string()
        .regex(/^[a-z][a-z0-9_.-]{0,126}$/, "a paper's id, from the scanner's `papers`")
        .optional(),
});
export type IntenticOsScanOptions = z.infer<typeof IntenticOsScanOptionsSchema>;

const signIn = (user: string | undefined): string[] => (user === undefined ? [] : [`--user=${IntenticOsDeviceUserSchema.parse(user)}`, "--password-stdin"]);
const at = (address: string | undefined): string[] => (address === undefined ? [] : [IntenticOsScannerAddressSchema.parse(address)]);

export const icOsScannersLookArgs = (seconds: number): string[] => [
    "os",
    "scanners",
    "look",
    "--seconds",
    String(z.number().int().min(1).max(60).parse(seconds)),
    "--json",
];
/** Without an address it is the only scanner there is. With a `user`, the password is the first line of its stdin. */
export const icOsScannersShowArgs = (address?: string, user?: string): string[] => [
    ...["os", "scanners", "show", ...at(address)],
    ...signIn(user),
    "--json",
];
/** `to` is a path on that machine that ends in .pdf or .jpg. What is there already is never written over. */
export const icOsScannersScanArgs = (address: string | undefined, options: IntenticOsScanOptions, to: string, user?: string): string[] => {
    const { source, color, dpi, paper } = IntenticOsScanOptionsSchema.parse(options);
    return [
        ...["os", "scanners", "scan", ...at(address), "--json"],
        ...(source === undefined ? [] : ["--source", source]),
        ...(color === undefined ? [] : ["--color", color ? "on" : "off"]),
        ...(dpi === undefined ? [] : ["--dpi", String(dpi)]),
        ...(paper === undefined ? [] : ["--paper", paper]),
        `--to=${z
            .string()
            .regex(/\.(pdf|jpe?g)$/i, "a file name that ends in .pdf or .jpg")
            .parse(to)}`,
        ...signIn(user),
    ];
};
