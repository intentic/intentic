import { z } from "zod";

// PRINTERS on a machine with Intentic OS (2026-12-31), one of its own settings (intentic-os.ts): what `ic os printers`
// prints and is asked, held to the same golden (golden/intentic-os.json).

/** Exit code of the `ic os printers` verbs that need a printer, on a machine that has none added, or not the one named. */
export const IC_OS_NO_PRINTER_EXIT = 8;

/** Exit code of a verb that needs a printer or a scanner to let it in: it wants a name and a password, or refused the ones
 *  it was given. */
export const IC_OS_SIGN_IN_EXIT = 9;

/** What a printer is called by here: made of its name when it was added, and never another's. */
export const IntenticOsPrinterIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "a printer's id, like brother-hl-l2350dw");

// Where a printer is, as `look` answers it. A person may type a host or an address instead.
export const IntenticOsPrinterAddressSchema = z
    .string()
    .min(1)
    .max(1024)
    .regex(/^[^\s-][^\s]*$/, "a printer's address: one from `look`, or a host name or IP address");

const connection = z.enum(["usb", "network"]);

// What keeps it from printing, or soon will. `sign-in`: it wants a name and a password, and what was sent is kept until it
// has them. `other` is whatever it says beyond these.
export const IntenticOsPrinterProblemSchema = z.enum(["sign-in", "no-paper", "jam", "ink-low", "ink-out", "open", "other"]);
export type IntenticOsPrinterProblem = z.infer<typeof IntenticOsPrinterProblemSchema>;

// A size of paper it takes, in millimetres; `name` is what people call it ("A4", "Letter"), or its size.
export const IntenticOsPaperSchema = z.object({ id: z.string().min(1), name: z.string(), width: z.number().positive(), height: z.number().positive() });
export type IntenticOsPaper = z.infer<typeof IntenticOsPaperSchema>;

// Something sent to a printer that is not on paper yet. `at` is when, in milliseconds since 1970. `failed` is why it never
// will be: the file needs a password, or is damaged or of a kind nothing here reads. It holds up nobody else's pages, and
// is kept until it is cancelled, a day at most.
export const IntenticOsPrintJobSchema = z.object({
    id: z.number().int().positive(),
    name: z.string(),
    printing: z.boolean(),
    failed: z.enum(["password", "other"]).catch("other").nullable(),
    at: z.number().int().nonnegative(),
});
export type IntenticOsPrintJob = z.infer<typeof IntenticOsPrintJobSchema>;

export const IntenticOsPrinterSchema = z.object({
    id: IntenticOsPrinterIdSchema,
    name: z.string(),
    connection,
    // `away` is off, unplugged or out of reach: what is sent waits for it. `stopped` waits for a person, as `problems` says.
    state: z.enum(["ready", "printing", "stopped", "away"]),
    problems: z.array(IntenticOsPrinterProblemSchema.catch("other")),
    // Where a page goes when nobody names a printer.
    preferred: z.boolean(),
    color: z.boolean(),
    twoSided: z.boolean(),
    // Who it prints for, `user` null for anybody; null for one that cannot ask, such as one on a cable.
    signIn: z.object({ user: z.string().min(1).nullable() }).nullable(),
    // The paper it has by itself first; never empty.
    papers: z.array(IntenticOsPaperSchema),
    // Ink or toner, where it says: `color` as `#rrggbb`, `percent` null where it only says that there is some.
    supplies: z.array(z.object({ name: z.string(), color: z.string().nullable(), percent: z.number().int().min(0).max(100).nullable() })),
    jobs: z.array(IntenticOsPrintJobSchema),
});
export type IntenticOsPrinter = z.infer<typeof IntenticOsPrinterSchema>;

// `ic os printers status --json`: the printers added here, the preferred one first. One plugged in over USB is added by itself.
export const IntenticOsPrintersSchema = z.object({ printers: z.array(IntenticOsPrinterSchema) });
export type IntenticOsPrinters = z.infer<typeof IntenticOsPrintersSchema>;

// `ic os printers look --json`: what is on the network and plugged in; with `--follow` a line of it at every change, until
// its standard input ends. `works` says how it would print: it needs no driver, this system has one, or neither. `signIn` is
// true where it says that it wants a name and a password; some only say so once somebody prints.
export const IntenticOsNearbyPrinterSchema = z.object({
    address: IntenticOsPrinterAddressSchema,
    name: z.string(),
    connection,
    works: z.enum(["itself", "driver", "no"]),
    signIn: z.boolean(),
    added: z.boolean(),
});
export type IntenticOsNearbyPrinter = z.infer<typeof IntenticOsNearbyPrinterSchema>;
export const IntenticOsNearbyPrintersSchema = z.object({ printers: z.array(IntenticOsNearbyPrinterSchema) });
export type IntenticOsNearbyPrinters = z.infer<typeof IntenticOsNearbyPrintersSchema>;

// `ic os printers print --json`: what it became, for `cancel`.
export const IntenticOsPrintedSchema = z.object({ job: z.number().int().positive(), printer: IntenticOsPrinterIdSchema });
export type IntenticOsPrinted = z.infer<typeof IntenticOsPrintedSchema>;

/** The name a printer or scanner knows somebody by. The password goes beside it on stdin, never on a command line. */
export const IntenticOsDeviceUserSchema = z
    .string()
    .min(1)
    .max(120)
    // eslint-disable-next-line no-control-regex -- a name is one line
    .regex(/^[^:\u0000-\u001f\u007f]+$/, "a name to sign in with, without a colon");

/** How a file goes on paper; what is left out is the printer's own way. */
export const IntenticOsPrintOptionsSchema = z.object({
    printer: IntenticOsPrinterIdSchema.optional(),
    copies: z.number().int().min(1).max(999).optional(),
    pages: z
        .string()
        .regex(/^[1-9]\d{0,5}(-[1-9]\d{0,5})?(,[1-9]\d{0,5}(-[1-9]\d{0,5})?)*$/, "pages like 1-3,5")
        .optional(),
    color: z.boolean().optional(),
    // `long` turns the sheet like a book's page, `short` like a calendar's.
    sides: z.enum(["one", "long", "short"]).optional(),
    paper: z
        .string()
        .regex(/^[a-z][a-z0-9_.-]{0,126}$/, "a paper's id, from the printer's `papers`")
        .optional(),
    title: z.string().min(1).max(255).optional(),
});
export type IntenticOsPrintOptions = z.infer<typeof IntenticOsPrintOptionsSchema>;

const id = (of: string): string => IntenticOsPrinterIdSchema.parse(of);

export const icOsPrintersStatusArgs = (): string[] => ["os", "printers", "status", "--json"];
export const icOsPrintersLookArgs = (seconds: number): string[] => [
    "os",
    "printers",
    "look",
    "--seconds",
    String(z.number().int().min(1).max(60).parse(seconds)),
    "--json",
];
const signIn = (user: string | undefined): string[] => (user === undefined ? [] : [`--user=${IntenticOsDeviceUserSchema.parse(user)}`, "--password-stdin"]);
/** With a `user`, the password is the first line of its stdin. */
export const icOsPrintersAddArgs = (address: string, user?: string): string[] => [
    ...["os", "printers", "add", IntenticOsPrinterAddressSchema.parse(address)],
    ...signIn(user),
    "--json",
];
export const icOsPrintersSignInArgs = (of: string, user: string): string[] => ["os", "printers", "sign-in", id(of), ...signIn(user), "--json"];
export const icOsPrintersRemoveArgs = (of: string): string[] => ["os", "printers", "remove", id(of)];
export const icOsPrintersPreferArgs = (of: string): string[] => ["os", "printers", "prefer", id(of)];
export const icOsPrintersCancelArgs = (job: number): string[] => ["os", "printers", "cancel", String(z.number().int().positive().parse(job))];
/** `file` is a path on that machine: a PDF, a picture or plain text. */
export const icOsPrintersPrintArgs = (file: string, options: IntenticOsPrintOptions): string[] => {
    const { printer, copies, pages, color, sides, paper, title } = IntenticOsPrintOptionsSchema.parse(options);
    return [
        ...["os", "printers", "print", "--json"],
        ...(printer === undefined ? [] : ["--printer", printer]),
        ...(copies === undefined ? [] : ["--copies", String(copies)]),
        ...(pages === undefined ? [] : ["--pages", pages]),
        ...(color === undefined ? [] : ["--color", color ? "on" : "off"]),
        ...(sides === undefined ? [] : ["--sides", sides]),
        ...(paper === undefined ? [] : ["--paper", paper]),
        ...(title === undefined ? [] : [`--title=${title}`]),
        "--",
        z.string().min(1).parse(file),
    ];
};
