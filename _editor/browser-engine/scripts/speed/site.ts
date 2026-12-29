// WHERE THE PAGES COME FROM: this computer, so that no network is in any figure.
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join } from "node:path";

const KINDS: Readonly<Record<string, string>> = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
};

export interface Site {
    readonly port: number;
    close(): void;
}

/** Serves the files of `folder`, all read before the first is asked for: the disk has no part in any figure either. */
export const serve = async (folder: string): Promise<Site> => {
    const files = new Map<string, Buffer>();
    for (const one of readdirSync(folder, { recursive: true, withFileTypes: true })) {
        if (one.isFile()) {
            const path = join(one.parentPath, one.name);
            files.set(path.slice(folder.length), readFileSync(path));
        }
    }
    const server = createServer((request, response) => {
        const asked = decodeURIComponent(new URL(request.url ?? "/", "http://site").pathname);
        const path = asked.endsWith("/") ? `${asked}index.html` : asked;
        const file = files.get(path);
        response.writeHead(file === undefined ? 404 : 200, { "content-type": KINDS[extname(path)] ?? "application/octet-stream" });
        response.end(file);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return {
        port: (server.address() as AddressInfo).port,
        close: () => {
            server.close();
            server.closeAllConnections();
        },
    };
};
