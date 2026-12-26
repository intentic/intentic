import { readdirSync } from "node:fs";
import { matchesGlob } from "node:path";

// Which test files a package holds. Its own walk, since a glob over the package asks every exclude pattern of every
// entry and goes into what it excludes: with the two dozen patterns a run hands it (build output, every directory git
// ignores), `globSync` took 0.5 to 1.5 s of each scoped run on a busy sandbox, where pruning by name takes about 10 ms
// (2026-12-26: 1,980 daemon files, the same list both ways).

const TEST_FILE = /\.(?:test|spec)\.(?:[cm]?ts|[cm]?js|tsx|jsx)$/u;

// The two shapes almost every exclude has: a directory of that name anywhere, and one directory by its path.
const ANYWHERE = /^\*\*\/([^/*?[\]{}!]+)\/\*\*$/u;
const AT_PATH = /^([^*?[\]{}!]+)\/\*\*$/u;

/** Every test file under `root`, relative to it and in forward slashes, but for those the exclude globs cover. */
export const discoverTests = (excludes: readonly string[], root = "."): string[] => {
    const names = new Set(excludes.flatMap((glob) => ANYWHERE.exec(glob)?.[1] ?? []));
    const paths = new Set(excludes.flatMap((glob) => AT_PATH.exec(glob)?.[1] ?? []));
    const others = excludes.filter((glob) => !ANYWHERE.test(glob) && !AT_PATH.test(glob));
    const found: string[] = [];
    const walk = (dir: string): void => {
        for (const entry of readdirSync(dir === "" ? root : `${root}/${dir}`, { withFileTypes: true })) {
            const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
            if (entry.isDirectory()) {
                if (!names.has(entry.name) && !paths.has(path)) {
                    walk(path);
                }
            } else if (TEST_FILE.test(entry.name) && !others.some((glob) => matchesGlob(path, glob))) {
                found.push(path);
            }
        }
    };
    walk("");
    return found;
};
