import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { packFolder } from "./index.mjs";

test("every page gets a packed copy of itself beside it, and nothing else does", async () => {
    const root = await mkdtemp(join(tmpdir(), "pack-pages-"));
    try {
        const pages = {
            "index.html": "<h1>Home</h1>",
            "docs/index.html": "<h1>Docs — ż</h1>",
            "demo/index.html": "<h1>Demo</h1>",
            "404.html": "<h1>Lost</h1>",
        };
        for (const [file, html] of Object.entries(pages)) {
            await mkdir(join(root, file, ".."), { recursive: true });
            await writeFile(join(root, file), html);
        }
        expect(await packFolder(root, { skip: ["demo"] })).toBe(2);
        for (const file of ["index.html", "docs/index.html"] as const) {
            expect(brotliDecompressSync(await readFile(join(root, `${file}.br`))).toString()).toBe(pages[file]);
        }
        for (const file of ["demo/index.html.br", "404.html.br"]) {
            await expect(stat(join(root, file))).rejects.toThrow();
        }
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
