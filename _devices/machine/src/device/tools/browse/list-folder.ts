import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { mapPool } from "@intentic/base/async";
import { errnoCode } from "@intentic/base/errors";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { type ComputerEntry, FOLDER_LISTED_MAX, type FolderListing, type ListFolder } from "@intentic/sandbox-contract/schemas/computer-files";
import { compareListed } from "@intentic/sandbox-contract/schemas/workspace/name-order";
import { assertPath, fenceOf, rootsOf, rootsText, ScopeError } from "../../policy.js";
import { entryAt, folderName, rootOver, wayDown } from "./entries.js";
import { placesIn } from "./places.js";

// A FOLDER AS A PERSON BROWSES IT (schemas/computer-files.ts), under the rules the file tools read by: no switch, the
// allowed folders, never a protected place.

const LOOKS_AT_ONCE = 32;

const REFUSED: Readonly<Record<string, string>> = {
    ENOENT: "is not there any more",
    ENOTDIR: "is not a folder",
    EACCES: "is closed to the account this device's agent runs as",
    EPERM: "is closed to the account this device's agent runs as",
};

const readFolder = async (path: string): Promise<Dirent[]> => {
    try {
        return await readdir(path, { withFileTypes: true });
    } catch (error) {
        const why = REFUSED[errnoCode(error) ?? ""];
        throw why === undefined ? error : new Error(`"${path}" ${why}.`, { cause: error });
    }
};

export const listFolder = async ({ path }: ListFolder, scopes: DeviceScopes): Promise<FolderListing> => {
    const fence = await fenceOf(scopes);
    const places = await placesIn(fence);
    const asked = path ?? places[0]?.path;
    if (asked === undefined) {
        throw new ScopeError(
            `None of the folders this device allows is here: ${rootsText(rootsOf(scopes))}. "Folders it may touch" on this device's capability card names them.`,
        );
    }
    const real = await assertPath(asked, scopes, "open");
    const names = (await readFolder(real)).map((entry) => ({ name: entry.name, dir: entry.isDirectory() })).toSorted(compareListed);
    const entries: ComputerEntry[] = [];
    await mapPool(names.slice(0, FOLDER_LISTED_MAX), LOOKS_AT_ONCE, async ({ name }) => {
        const entry = await entryAt(join(real, name), fence);
        if (entry !== undefined) {
            entries.push(entry);
        }
    });
    return {
        places,
        path: real,
        trail: wayDown(rootOver(real, fence) ?? real, real).map((at) => ({ name: folderName(at), path: at })),
        // Again, now that a link to a folder is known to be one.
        entries: entries
            .map((entry) => ({ entry, name: entry.name, dir: entry.kind === "folder" }))
            .toSorted(compareListed)
            .map(({ entry }) => entry),
        total: names.length,
    };
};
