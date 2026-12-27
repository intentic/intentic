// @ts-check
// Every page once more beside itself as `index.html.br`, for the Worker to send as it is (_site/site/src/lib/worker/packed-page.ts).
// Brotli's hardest setting is far too slow for an edge that compresses while a reader waits, and costs a build seconds.

import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { brotliCompress, constants } from "node:zlib";

const compress = promisify(brotliCompress);

/**
 * Packs every `index.html` under `root`, leaving out the folders in `skip`; returns how many.
 * @param {string} root
 * @param {{ skip?: readonly string[] }} [options]
 */
export async function packFolder(root, { skip = [] } = {}) {
    const files = await readdir(root, { recursive: true });
    const pages = files.filter((file) => /(?:^|[\\/])index\.html$/u.test(file) && !skip.some((folder) => file.startsWith(`${folder}/`)));
    await Promise.all(
        pages.map(async (page) => {
            const html = await readFile(join(root, page));
            const packed = await compress(html, {
                params: {
                    [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
                    [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
                    [constants.BROTLI_PARAM_SIZE_HINT]: html.length,
                },
            });
            await writeFile(join(root, `${page}.br`), packed);
        }),
    );
    return pages.length;
}

/**
 * Last in the list: an integration that edits pages after it would leave the packed copy behind.
 * @param {{ skip?: readonly string[] }} [options]
 * @returns {import("astro").AstroIntegration}
 */
export default function packPages(options) {
    return {
        name: "intentic-pack-pages",
        hooks: {
            "astro:build:done": async ({ dir, logger }) => {
                logger.info(`${await packFolder(fileURLToPath(dir), options)} pages packed.`);
            },
        },
    };
}
