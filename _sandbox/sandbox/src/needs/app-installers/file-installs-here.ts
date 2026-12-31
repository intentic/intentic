import { join } from "node:path";
import { AppPlaceSchema } from "@intentic/sandbox-contract/schemas/native-apps";
import { z } from "zod";
import type { Services } from "../../composition.js";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { holdWork } from "../../seams/restart/work-holds.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { openDocument } from "../../store/open-document.js";
import { debField, fileWords } from "../../native-apps/debian/system.js";
import { createFileInstalls, type FileInstalls } from "../../native-apps/files/file-installs.js";
import { bringIntoWorkspace, findInstaller } from "../../native-apps/files/find-installer.js";
import { describeInstaller, type InstallerReaders } from "../../native-apps/files/installer-facts.js";
import type { NativeApps } from "../../native-apps/native-apps.js";
import { windowsSupportHere } from "./windows-support-here.js";

// Installs from a file over this sandbox itself (native-apps/files/file-installs.ts holds the logic): `file` and dpkg to read them, the PC's
// Downloads and the workspace to find them in, and the note of those a restart is to go on with.

const WaitingSchema = z.object({ installs: z.array(z.object({ path: z.string(), place: AppPlaceSchema, at: z.number() })) });

export const waitingInstallsDocument = defineDocument({
    root: "history",
    path: "app-installs/after-restart.json",
    portability: "carry",
    schema: WaitingSchema,
});

// Debian's names for the processors a sandbox runs on.
const DEBIAN_ARCH: Readonly<Record<string, string>> = { x64: "amd64", arm64: "arm64" };

const readers: InstallerReaders = {
    arch: DEBIAN_ARCH[process.arch] ?? process.arch,
    debField,
    // no `file` here, or one that does not know it, says nothing about it
    fileWords,
};

// one per composed Services, collected with it: the routes and the boot that goes on with what waited share it.
const made = new WeakMap<Services, FileInstalls>();

export const fileInstallsOf = (services: Services, apps: NativeApps): FileInstalls => {
    const known = made.get(services);
    if (known !== undefined) {
        return known;
    }
    const { root } = services.workspace;
    const waiting = openDocument(waitingInstallsDocument, join(services.config.historyRoot, waitingInstallsDocument.path), { fallback: () => ({ installs: [] }) });
    const installs = createFileInstalls({
        apps,
        find: (path) => findInstaller(services, path),
        describe: ({ file, name, from }) =>
            describeInstaller({ file, name, host: from?.kind === "web" ? from.host : undefined }, apps.listings(), readers),
        bringIn: (found) => bringIntoWorkspace(root, found),
        support: windowsSupportHere(services),
        waiting: {
            list: async () => (await waiting.read()).installs,
            change: async (next) => await waiting.update(({ installs: held }) => ({ installs: [...next(held)] })),
        },
        publish: () => publishRuntimeChange("apps"),
        hold: (label) => holdWork("Apps", label),
    });
    made.set(services, installs);
    return installs;
};
