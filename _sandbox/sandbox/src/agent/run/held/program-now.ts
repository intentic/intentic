import { realpath, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readJsonIfExists } from "@intentic/base/fs";
import { z } from "zod";

const PackageSchema = z.object({ name: z.string(), version: z.string() });

// A package's program lies this deep in it at most (Pi's: dist/bundle/cli.js).
const DEEP = 4;

/**
 * Which program lies at `path`, told apart from another version of it at the same place: the package it is of and that
 * one's version, or the file itself where it is of none. Undefined where there is none.
 */
export const programNow = async (path: string | undefined): Promise<string | undefined> => {
    // a program that is not there fails the turn where it is started, in its own words.
    const file = path === undefined ? undefined : await realpath(path).catch(() => undefined);
    if (file === undefined) {
        return undefined;
    }
    let dir = dirname(file);
    for (let up = 0; up < DEEP && dir !== dirname(dir); up += 1, dir = dirname(dir)) {
        // a package.json that names no package is one inside it.
        const from = await readJsonIfExists(join(dir, "package.json"), PackageSchema).catch(() => undefined);
        if (from !== undefined) {
            return `${from.name}@${from.version}`;
        }
    }
    const { size, mtimeMs } = await stat(file);
    return `${file} ${String(size)} ${String(mtimeMs)}`;
};
