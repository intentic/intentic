import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

// esbuild needs Node's Uint8Array, which the DOM test environment replaces. Run the same transform as Vite.
export const bootScript = (page: string): string => {
    const script = `
        import { readFileSync } from "node:fs";
        import { appearance } from "./vite.appearance.ts";
        process.stdout.write(await appearance().transformIndexHtml.handler(readFileSync(process.argv[1], "utf8")));
    `;
    const html = execFileSync(`node`, [`--input-type=module`, `-e`, script, resolve(import.meta.dirname, page)], {
        cwd: resolve(import.meta.dirname, `..`),
        encoding: `utf8`,
    });
    const body = /<script data-appearance>([\s\S]*?)<\/script>/u.exec(html)?.[1];
    if (!body) {
        throw new Error(`Missing appearance script in ${page}`);
    }
    return body;
};
