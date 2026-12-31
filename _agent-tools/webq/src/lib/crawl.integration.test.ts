import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crawl } from "./crawl.js";

const page = (links: string): string => `<html><body><p>${"words on a page ".repeat(30)}</p>${links}</body></html>`;

test("a page whose link echoes the query is fetched before the ones the sitemap named first", async () => {
    const home = mkdtempSync(join(tmpdir(), "webq-crawl-"));
    process.env["WEBQ_HOME"] = home;
    const server = createServer((req, res) => {
        const seeds = [1, 2, 3, 4, 5, 6].map((n) => `<url><loc>http://${req.headers.host}/p${n}</loc></url>`).join("");
        const isMap = req.url === "/sitemap.xml";
        res.writeHead(200, { "content-type": isMap ? "application/xml" : "text/html" });
        res.end(isMap ? `<urlset>${seeds}</urlset>` : page(req.url === "/" ? `<a href="/p2">retry policy</a>` : ""));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
        const { pages } = await crawl(`${base}/`, {
            query: "retry",
            maxPages: 3,
            maxDepth: 2,
            concurrency: 1,
            robots: false,
            sitemap: true,
            external: false,
            delayMs: 0,
            outDir: home,
            raw: false,
            browser: "never",
            maxAgeS: 0,
            timeoutMs: 5000,
        });
        expect(pages.map(({ url }) => new URL(url).pathname)).toEqual(["/", "/p2", "/p1"]);
    } finally {
        server.closeAllConnections();
        server.close();
        delete process.env["WEBQ_HOME"];
        rmSync(home, { recursive: true, force: true });
    }
});
