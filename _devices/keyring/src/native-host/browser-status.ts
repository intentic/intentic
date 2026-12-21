import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readJsonIfExists, writeFileAtomic } from "@intentic/base/fs";
import { z } from "zod";
import { keyringPaths } from "../address.js";

// WHAT EACH BROWSER LAST SAID ABOUT SAVING SIGN-INS: the Intentic extension's hello carries whether it is capturing
// (schemas/keyring-native.ts), and the native host the browser started keeps it here, in `~/.intentic/keyring/browsers.json`,
// one row per browser by its own name. intentic-machine's `keyring app sources` reads it, so Passwords can say which
// browser saves and which needs a click. Names, versions and times only: never a value, a site or a user name.
//
// Each browser starts a host of its own, so two may write at once: each write replaces the file whole (a reader sees
// the old one or the new one), and a writer that finds its own row missing after its write (another browser's write
// landed on top, from the file as it was before) writes again.

const BROWSER_STATUS_FILE = "browsers.json";

/** How the extension in one browser stands: saving, present but lacking all-sites access or the switch, or turned off by the person. */
export const BrowserExtensionStateSchema = z.enum(["capturing", "needs-permission", "off"]);
export type BrowserExtensionState = z.infer<typeof BrowserExtensionStateSchema>;

export const BrowserStatusSchema = z
    .object({
        name: z.string().min(1).max(100),
        extension: BrowserExtensionStateSchema,
        version: z.string().min(1).max(40).optional(),
        seenAt: z.number().int(),
    })
    .strict();
export type BrowserStatus = z.infer<typeof BrowserStatusSchema>;

const BROWSERS_MAX = 32;
const BrowserStatusFileSchema = z.object({ browsers: z.array(BrowserStatusSchema).max(BROWSERS_MAX) });

/** Where the file is: beside the keyring's pid file and pipe, in the person's own `~/.intentic/keyring`. */
export const browserStatusPath = (dir: string = keyringPaths().dir): string => join(dir, BROWSER_STATUS_FILE);

/** What a hello's fields say, or nothing for a hello that carried no status. Pure. */
export const extensionStateOf = (hello: { readonly capturing?: boolean | undefined; readonly off?: boolean | undefined }): BrowserExtensionState | undefined => {
    if (hello.capturing === undefined) {
        return undefined;
    }
    if (hello.capturing) {
        return "capturing";
    }
    return hello.off === true ? "off" : "needs-permission";
};

/** Every browser heard from, by name; none when the file is missing or unreadable. */
export const readBrowserStatuses = async (path: string = browserStatusPath()): Promise<BrowserStatus[]> =>
    (await readJsonIfExists(path, BrowserStatusFileSchema))?.browsers ?? [];

const WRITE_ATTEMPTS = 3;

/** One browser's row, put in place of the one it had. */
export const recordBrowserStatus = async (status: BrowserStatus, path: string = browserStatusPath()): Promise<void> => {
    const row = BrowserStatusSchema.parse(status);
    // The keyring's own folder is the person's alone; a host that runs before the keyring ever did makes it so too.
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    for (let attempt = 1; attempt <= WRITE_ATTEMPTS; attempt++) {
        const others = (await readBrowserStatuses(path)).filter((each) => each.name !== row.name);
        const browsers = [...others, row].toSorted((a, b) => a.name.localeCompare(b.name)).slice(-BROWSERS_MAX);
        // 0600 where the mode counts: the folder is the person's own (0700) already.
        await writeFileAtomic(path, `${JSON.stringify({ browsers }, null, 2)}\n`, 0o600);
        const kept = (await readBrowserStatuses(path)).find((each) => each.name === row.name);
        if (kept?.seenAt === row.seenAt && kept.extension === row.extension) {
            return;
        }
    }
};
