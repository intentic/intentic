import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { packageRoot } from "@intentic/constants/node";

const SOURCE_ROOT = join(packageRoot(import.meta.url), "src");

// Every module the daemon ships, by its path under src/ with its text, for the suites that hold a table to what the source
// builds: tests, their helpers and generated trees aside.
export const shippedSources = async (): Promise<{ readonly module: string; readonly text: string }[]> => {
    const files = (await readdir(SOURCE_ROOT, { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile() && /(?<!\.test|\.testing)\.ts$/u.test(entry.name))
        .map((entry) => join(entry.parentPath, entry.name))
        .filter((file) => !file.includes(`${sep}generated${sep}`));
    return Promise.all(files.map(async (file) => ({ module: relative(SOURCE_ROOT, file).split(sep).join("/"), text: await readFile(file, "utf8") })));
};

// Whether a state-file table's entry claims a path, a directory's by its prefix.
export const covers = (path: string, entry: string): boolean => path.startsWith(entry) || `${path}/` === entry;
