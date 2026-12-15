// Streaming readers for the records the ledger reads: line by line, never a whole file in memory, since two weeks of
// session logs is gigabytes and this sandbox froze under memory pressure the day the ledger was written.
import { createReadStream, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createGunzip, createZstdDecompress } from "node:zlib";

/** `value` when `error` says the file or folder is not there (or, with `codes`, another expected absence); any other
 *  failure (a permission, a disk error, a bug) is thrown on, never read as "absent". */
export const missingAs = (error, value, codes = ["ENOENT", "ENOTDIR"]) => {
    if (codes.includes(error?.code)) {
        return value;
    }
    throw error;
};

/** Every line of a `.jsonl`, `.jsonl.zst` or `.jsonl.gz` file, decompressed as it streams. */
export async function* linesOf(path) {
    const raw = createReadStream(path);
    const stream = path.endsWith(".zst") ? raw.pipe(createZstdDecompress()) : path.endsWith(".gz") ? raw.pipe(createGunzip()) : raw;
    // A decompressor's error does not reach the line reader by itself: without this, a truncated file hangs the loop.
    raw.on("error", (error) => stream.destroy(error));
    yield* createInterface({ input: stream, crlfDelay: Number.POSITIVE_INFINITY });
}

/** The parsed rows of a JSON-lines file; a line that is not JSON is skipped. `keep` sees the raw line first, so a reader
 *  can pass over the large rows it never needs without parsing them. */
export async function* rowsOf(path, keep = () => true) {
    for await (const line of linesOf(path)) {
        if (line === "" || !keep(line)) {
            continue;
        }
        let row;
        try {
            row = JSON.parse(line);
        } catch (error) {
            // A torn last line of a file still being written is skipped; any other failure is not.
            if (!(error instanceof SyntaxError)) {
                throw error;
            }
            continue;
        }
        yield row;
    }
}

/** Files under `root` whose name passes `test`, modified at or after `sinceMs`, oldest first. A missing root is none. */
export const filesUnder = (root, test, sinceMs = 0) => {
    const found = [];
    const walk = (dir) => {
        let entries;
        try {
            entries = readdirSync(dir, { withFileTypes: true });
        } catch (error) {
            entries = missingAs(error, []);
        }
        for (const entry of entries) {
            const path = join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(path);
            } else if (test(entry.name, path)) {
                const mtimeMs = statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;
                if (mtimeMs >= sinceMs) {
                    found.push({ path, mtimeMs });
                }
            }
        }
    };
    walk(root);
    return found.sort((a, b) => a.mtimeMs - b.mtimeMs).map(({ path }) => path);
};
