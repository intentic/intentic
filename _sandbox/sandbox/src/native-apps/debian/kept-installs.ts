import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { AppMarkSchema } from "@intentic/sandbox-contract/schemas/native-apps";
import { z } from "zod";
import { defineDocument } from "../../store/evolution/documents.js";
import { openDocument } from "../../store/open-document.js";

/* WHAT WAS INSTALLED FROM A FILE, KEPT (2026-12-27). An app installed by name is in this sandbox's environment, so every
 * container it is updated to has it. A .deb from a site, an AppImage or a folder copied from another sandbox has nothing to
 * be installed from again, so what it was installed from stays on the history volume, and a container that lacks the app
 * installs it from there (restore.ts):
 *
 *     /history/app-installs/<id>.deb | .AppImage | .tar.zst    one for each app
 *     /history/app-installs/installs.json                      which app each is
 *
 * An id is the package's name, or the name of the desktop entry of an app that is no package, so a newer file of the same
 * app takes the older one's place. */

const HowSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("deb"), package: z.string(), version: z.string() }),
    z.object({ kind: z.literal("appimage") }),
    // One folder with its desktop entry, which only a copy from another sandbox makes.
    z.object({ kind: z.literal("folder"), folder: z.string(), text: z.string() }),
]);

const KeptInstallSchema = z.object({
    name: z.string(),
    mark: AppMarkSchema,
    listing: z.string().exactOptional(),
    // Its key in the dock and its desktop entry's file; a package without a window has neither.
    key: z.string().exactOptional(),
    entry: z.string().exactOptional(),
    // The processor it is for, as Debian names it: a sandbox moved to another machine may have another.
    arch: z.string(),
    keptAt: z.string(),
    how: HowSchema,
});
export type KeptInstall = z.infer<typeof KeptInstallSchema>;
export type KeptHow = KeptInstall["how"];

const InstallsSchema = z.object({ installs: z.record(z.string(), KeptInstallSchema) });

export const appInstallsDocument = defineDocument({
    root: "history",
    path: "app-installs/installs.json",
    portability: "carry",
    schema: InstallsSchema,
});

const ENDINGS: Readonly<Record<KeptHow["kind"], string>> = { deb: ".deb", appimage: ".AppImage", folder: ".tar.zst" };

const ARRIVING = ".arriving-";

// In the container's own layer, so it goes with the container: an empty file for each kept app that was put into this one.
// One of them that is missing was taken out by hand, one that has none is still to come.
const PLACED_HERE = "/var/lib/intentic-app-installs";

export interface KeptInstalls {
    readonly list: () => Promise<ReadonlyMap<string, KeptInstall>>;
    /** The file an app is installed from again. */
    readonly fileOf: (id: string, how: KeptHow) => string;
    /** Keeps what `write` puts in the file it is given, in place of what was kept for this app. */
    readonly keep: (id: string, install: Omit<KeptInstall, "keptAt">, write: (file: string) => Promise<void>) => Promise<void>;
    readonly forget: (ids: readonly string[]) => Promise<void>;
    // The kept apps that were put into this container, and one more.
    readonly placedHere: () => Promise<ReadonlySet<string>>;
    readonly place: (id: string) => Promise<void>;
}

export const createKeptInstalls = (historyRoot: string, placedDir = PLACED_HERE): KeptInstalls => {
    const dir = join(historyRoot, "app-installs");
    const document = openDocument(appInstallsDocument, join(historyRoot, appInstallsDocument.path), { fallback: () => ({ installs: {} }) });
    const namesIn = async (folder: string): Promise<string[]> => (await readdir(folder).catch(undefinedIfMissing)) ?? [];
    const fileOf = (id: string, how: KeptHow): string => join(dir, `${id}${ENDINGS[how.kind]}`);

    const place = async (id: string): Promise<void> => {
        await mkdir(placedDir, { recursive: true });
        await writeFile(join(placedDir, id), "");
    };

    // Files no app is written down for: a keep cut short, or an app whose newer file is of another kind.
    const sweep = async (installs: Readonly<Record<string, KeptInstall>>): Promise<void> => {
        const known = new Set(["installs.json", ...Object.entries(installs).map(([id, { how }]) => `${id}${ENDINGS[how.kind]}`)]);
        for (const name of (await namesIn(dir)).filter(
            (each) => !known.has(each) && (each.startsWith(ARRIVING) || Object.values(ENDINGS).some((ending) => each.endsWith(ending))),
        )) {
            await rm(join(dir, name), { force: true });
        }
    };

    return {
        list: async () => new Map(Object.entries((await document.read()).installs)),
        fileOf,
        keep: async (id, install, write) => {
            if (historyRoot === "") {
                throw new Error("this sandbox has no volume that outlives it");
            }
            await mkdir(dir, { recursive: true });
            const arriving = join(dir, `${ARRIVING}${id}${ENDINGS[install.how.kind]}`);
            try {
                await write(arriving);
                await rename(arriving, fileOf(id, install.how));
            } finally {
                await rm(arriving, { force: true });
            }
            const { installs } = await document.update((held) => ({
                installs: { ...held.installs, [id]: { ...install, keptAt: new Date().toISOString() } },
            }));
            await place(id);
            await sweep(installs);
        },
        forget: async (ids) => {
            const { installs } = await document.read();
            if (!ids.some((id) => installs[id] !== undefined)) {
                return;
            }
            const left = await document.update((held) => ({
                installs: Object.fromEntries(Object.entries(held.installs).filter(([id]) => !ids.includes(id))),
            }));
            await sweep(left.installs);
        },
        placedHere: async () => new Set(await namesIn(placedDir)),
        place,
    };
};
