import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { importsOf } from "../../../checks/lib/imports.mjs";
import { sourceOf } from "../../../checks/lib/repo.mjs";

// What a file loads, by reading its imports: which tests can reach a source at all, and how far a change was from the
// test it fixed. Types load nothing, and what is not in this repository is not followed.

const CODE = /\.(?:[cm]?[jt]sx?|vue)$/u;

const isFile = (path: string): boolean => existsSync(path) && statSync(path).isFile();

const resolved = (file: string, specifier: string): string | undefined => {
    const written = specifier.startsWith(".") ? join(dirname(file), specifier) : undefined;
    return [written, sourceOf(file, specifier), ...(written === undefined ? [] : [join(written, "index.ts")])].find(
        (path) => path !== undefined && isFile(path),
    );
};

export interface Imports {
    /** The files `file` loads itself, as absolute paths. */
    readonly of: (file: string) => readonly string[];
    /** The same for a text that is not on disk, as if it stood at `file`. */
    readonly from: (file: string, text: string) => readonly string[];
    /** Every file `from` loads, itself at 0 and each other at how many imports away it is, up to `depth` away. */
    readonly within: (from: string, depth?: number) => ReadonlyMap<string, number>;
}

const loadedBy = (file: string, text: string): readonly string[] =>
    importsOf(text).flatMap(({ specifier, typeOnly }) => (typeOnly ? [] : (resolved(file, specifier) ?? [])));

/** Reads each file's imports once. */
export const readImports = (): Imports => {
    const known = new Map<string, readonly string[]>();
    const of = (file: string): readonly string[] => {
        const before = known.get(file);
        if (before !== undefined) {
            return before;
        }
        const found = CODE.test(file) && isFile(file) ? loadedBy(file, readFileSync(file, "utf8")) : [];
        known.set(file, found);
        return found;
    };
    return {
        of,
        from: loadedBy,
        within: (from, depth = Number.POSITIVE_INFINITY) => {
            const distance = new Map([[from, 0]]);
            // A map hands out what is added to it while it is walked, nearest first.
            for (const [file, at] of distance) {
                for (const next of at < depth ? of(file) : []) {
                    if (!distance.has(next)) {
                        distance.set(next, at + 1);
                    }
                }
            }
            return distance;
        },
    };
};
