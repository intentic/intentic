import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { gunzipSync } from "node:zlib";
import { download } from "@intentic/base/download";
import { extract } from "tar-stream";
import { drain, extractAll } from "../../../store/tar-extract.js";

export const ICONS_PATH = "main/dep11/icons-64x64.tar.gz";
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// No tar member is written to disk. Index the small PNGs by their exact DEP-11 names, ignoring links and paths.
export const pngsOf = async (gzip: Buffer): Promise<ReadonlyMap<string, Buffer>> => {
    const icons = new Map<string, Buffer>();
    const tar = gunzipSync(gzip, { maxOutputLength: 32 * 1024 * 1024 });
    await extractAll(Readable.from(tar), extract(), async (header, stream) => {
        if (header.type !== "file" || !/^[^/\\]+\.png$/.test(header.name) || (header.size ?? 0) > 64 * 1024) {
            return drain(stream);
        }
        const bytes = await buffer(stream);
        if (bytes.subarray(0, PNG.length).equals(PNG)) {
            icons.set(header.name, bytes);
        }
    });
    return icons;
};

// Share one transfer across searches. A missing, slow or untrusted icon archive leaves the letter in place.
// Even a complete file kept from a previous daemon is checked by download before any of it is unpacked.
export const iconReader = (base: string, cache: string, expect: { sha256: string; size: number } | undefined) => {
    let pending: Promise<ReadonlyMap<string, Buffer>> | undefined;
    const read = async (): Promise<ReadonlyMap<string, Buffer>> => {
        if (expect === undefined) {
            return new Map();
        }
        const file = join(cache, `${expect.sha256}.tar.gz`);
        await download(`${base}/${ICONS_PATH}`, file, { expect, resume: true, signal: AbortSignal.timeout(8_000) });
        return pngsOf(await readFile(file));
    };
    return () => (pending ??= read().catch(() => new Map<string, Buffer>()));
};
