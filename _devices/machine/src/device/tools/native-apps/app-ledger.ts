import { join } from "node:path";
import { readTextIfExists, writeFileAtomic } from "@intentic/base/fs";
import { parseJsonWith } from "@intentic/base/json";
import { DeviceAppIdSchema, DeviceAppPackageSchema } from "@intentic/sandbox-contract/schemas/device-apps";
import { AppListingIdSchema } from "@intentic/sandbox-contract/schemas/native-apps";
import { z } from "zod";
import { baseDir } from "../../../config.js";

/* WHAT THIS AGENT INSTALLED, AND FROM WHAT (2026-12-21): `~/.intentic/machine/apps.json`, the package and the catalog
   listing behind each app an install_app made, by the app's id. A Start menu shortcut does not say which winget package
   put it there, and the catalog listing is the sandbox's word, so both are remembered here at the end of the install
   that made the app, and forgotten when uninstall_app takes it out. An app installed any other way is listed without
   them, unless its own files say its package (a Flatpak, a Debian package, a cask). */

const RememberedSchema = z.object({ package: DeviceAppPackageSchema.optional(), listing: AppListingIdSchema.optional() });
export type Remembered = z.infer<typeof RememberedSchema>;
const LedgerSchema = z.object({ apps: z.record(DeviceAppIdSchema, RememberedSchema) });

export interface AppLedger {
    readonly read: () => Promise<ReadonlyMap<string, Remembered>>;
    readonly remember: (app: string, what: Remembered) => Promise<void>;
    readonly forget: (app: string) => Promise<void>;
}

export const fileLedger = (path: string = join(baseDir, "apps.json")): AppLedger => {
    const read = async (): Promise<Map<string, Remembered>> => {
        // allow(silent-catch): an unreadable ledger is one that remembers nothing; the next install writes it again
        const text = await readTextIfExists(path).catch(() => undefined);
        return new Map(Object.entries(text === undefined ? {} : (parseJsonWith(text, LedgerSchema)?.apps ?? {})));
    };
    const write = async (apps: ReadonlyMap<string, Remembered>): Promise<void> => {
        await writeFileAtomic(path, `${JSON.stringify({ apps: Object.fromEntries(apps) }, null, 2)}\n`, 0o600);
    };
    return {
        read,
        remember: async (app, what) => {
            const apps = await read();
            apps.set(app, what);
            await write(apps);
        },
        forget: async (app) => {
            const apps = await read();
            if (apps.delete(app)) {
                await write(apps);
            }
        },
    };
};

export const memoryLedger = (): AppLedger => {
    const apps = new Map<string, Remembered>();
    return {
        read: async () => new Map(apps),
        remember: async (app, what) => {
            apps.set(app, what);
        },
        forget: async (app) => {
            apps.delete(app);
        },
    };
};
