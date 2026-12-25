import http from "node:http";
import { mkdtemp, readdir, readlink, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync, zstdDecompressSync } from "node:zlib";
import { waitFor } from "@intentic/testing/bun";
import { createPublicHandler } from "./public-serve.js";

// The outbox over real HTTP: the actual headers a stranger's browser gets, plus conditional requests (no stale cache)
// and ranges (a recording can seek).

const servers: http.Server[] = [];
afterAll(async () => {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
});

const servedRoot = async (files: Record<string, string>): Promise<{ port: number; root: string }> => {
    const root = await mkdtemp(join(tmpdir(), "outbox-http-"));
    for (const [name, content] of Object.entries(files)) {
        await writeFile(join(root, name), content);
    }
    const handler = createPublicHandler(root);
    const server = http.createServer((req, res) => void handler(req, res));
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { port: (server.address() as AddressInfo).port, root };
};

const serve = async (files: Record<string, string>): Promise<number> => (await servedRoot(files)).port;

interface Answer {
    readonly status: number;
    readonly headers: http.IncomingHttpHeaders;
    readonly bytes: Buffer;
    readonly body: string;
}
const request = (port: number, path: string, headers: Record<string, string> = {}, method = "GET"): Promise<Answer> =>
    new Promise((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port, path, method, headers }, (response) => {
            const chunks: Buffer[] = [];
            response.on("data", (chunk: Buffer) => chunks.push(chunk));
            response.on("end", () => {
                const bytes = Buffer.concat(chunks);
                resolve({ status: response.statusCode ?? 0, headers: response.headers, bytes, body: bytes.toString("utf8") });
            });
        });
        req.on("error", reject);
        req.end();
    });

test("a stranger's browser never sniffs a published file, never indexes it, and never runs a published SVG's scripts", async () => {
    const port = await serve({ "note.txt": "hello", "diagram.svg": `<svg xmlns="http://www.w3.org/2000/svg"/>`, "bundle.tar.zst": "binary" });
    const note = await request(port, "/note.txt");
    expect(note).toMatchObject({ status: 200, body: "hello", headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff", "x-robots-tag": "noindex" } });
    expect((await request(port, "/diagram.svg")).headers["content-security-policy"]).toContain("default-src 'none'");
    expect((await request(port, "/bundle.tar.zst")).headers["content-disposition"]).toBe("attachment");
});

test("a repeat visit is a 304 with no body", async () => {
    const port = await serve({ "note.txt": "hello" });
    const first = await request(port, "/note.txt");
    expect(await request(port, "/note.txt", { "if-none-match": String(first.headers.etag) })).toMatchObject({ status: 304, body: "" });
});

test.each([
    ["bytes=2-5", 206, "2345", "bytes 2-5/10"],
    ["bytes=7-", 206, "789", "bytes 7-9/10"],
    // The last three bytes, the one part of the grammar that reads backwards.
    ["bytes=-3", 206, "789", "bytes 7-9/10"],
    ["bytes=8-200", 206, "89", "bytes 8-9/10"],
    // Unsatisfiable or malformed: the whole file.
    ["bytes=99-200", 200, "0123456789", undefined],
    ["bytes=5-2", 200, "0123456789", undefined],
    ["lines=1-2", 200, "0123456789", undefined],
])("a range asked as %s is a %i of %s", async (range, status, body, contentRange) => {
    const answer = await request(await serve({ "clip.txt": "0123456789" }), "/clip.txt", { range });
    expect(answer).toMatchObject({ status, body });
    expect(answer.headers["content-range"]).toBe(contentRange);
    expect(answer.headers["content-length"]).toBe(String(body.length));
});

const page = `<!doctype html><title>Report</title>${"<p>quarterly figures, region by region</p>".repeat(400)}`;

test("a published page leaves in the coding the browser accepts, and decodes to the file", async () => {
    const port = await serve({ "index.html": page });
    for (const [asked, decode] of [
        ["zstd", zstdDecompressSync],
        ["gzip, deflate, br", brotliDecompressSync],
        ["gzip", gunzipSync],
    ] as const) {
        const response = await request(port, "/index.html", { "accept-encoding": asked });
        expect(response.headers["content-encoding"]).toBe(asked.split(", ").at(-1));
        expect(response.headers.vary).toBe("accept-encoding");
        expect(response.headers["content-length"]).toBeUndefined();
        expect(response.headers["accept-ranges"]).toBeUndefined();
        expect(response.bytes.length).toBeLessThan(page.length / 4);
        expect(decode(response.bytes).toString("utf8")).toBe(page);
    }
});

test("a range of a page, a picture, and a page too small to shrink leave as written", async () => {
    const port = await serve({ "index.html": page, "tiny.html": "<p>hi</p>", "photo.png": "x".repeat(4096) });
    const range = await request(port, "/index.html", { "accept-encoding": "zstd", range: "bytes=0-9" });
    expect(range.headers["content-encoding"]).toBeUndefined();
    expect(range.body).toBe(page.slice(0, 10));
    for (const path of ["/tiny.html", "/photo.png"]) {
        expect((await request(port, path, { "accept-encoding": "zstd" })).headers["content-encoding"]).toBeUndefined();
    }
    // HEAD says what GET would send, and sends nothing.
    expect(await request(port, "/tiny.html", {}, "HEAD")).toMatchObject({ status: 200, body: "", headers: { "content-length": "9" } });
    const head = await request(port, "/index.html", { "accept-encoding": "br" }, "HEAD");
    expect(head.headers["content-encoding"]).toBe("br");
    expect(head.headers["content-length"]).toBeUndefined();
});

test.each([
    ["bytes=2-4", 206, "234"],
    ["bytes=7-", 206, "789"],
    ["bytes=8-99", 206, "89"],
    // The last three, not the first.
    ["bytes=-3", 206, "789"],
    ["bytes=99-200", 200, "0123456789"],
    ["lines=1-2", 200, "0123456789"],
])("a player asking for %s gets %i and %s", async (range, status, body) => {
    const port = await serve({ "clip.txt": "0123456789" });
    expect(await request(port, "/clip.txt", { range })).toMatchObject({ status, body });
});

// `pipe` only wires the destination, leaving the read descriptor open on abort; on this no-auth, 512 MB route anyone
// can exhaust the file table by looping aborts. `pipeline` destroys both ends.
test("an aborted download does not leave the read descriptor open", async () => {
    const { port, root } = await servedRoot({ "big.bin": "x".repeat(16 * 1024 * 1024) });
    const published = join(root, "big.bin");
    // Counts fds for this file only; a process-wide count would be racy with the runner's other open files.
    const openHandles = async (): Promise<number> => {
        const fds = await readdir(`/proc/${process.pid}/fd`).catch(() => [] as string[]);
        const targets = await Promise.all(fds.map((fd) => readlink(`/proc/${process.pid}/fd/${fd}`).catch(() => "")));
        return targets.filter((target) => target === published).length;
    };
    for (let i = 0; i < 5; i++) {
        await new Promise<void>((done) => {
            const req = http.get({ host: "127.0.0.1", port, path: "/big.bin" }, (response) => {
                // Abort on the first frame, so the stream is live rather than already drained.
                response.once("data", () => {
                    req.destroy();
                    done();
                });
            });
            req.on("error", () => done());
        });
    }
    // With `pipe`, one abandoned read stayed per aborted request, closed by nothing.
    await waitFor(async () => expect(await openHandles()).toBe(0));
});

// Every miss looks identical from outside; nothing here lets the outbox be probed for what it holds.
test("a blocked file and a missing one are the same 404 page", async () => {
    const port = await serve({ ".env": "TOKEN=abc" });
    const blocked = await request(port, "/.env");
    const missing = await request(port, "/nothing-here.txt");
    expect(blocked.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(blocked.body).toBe(missing.body);
    expect(blocked.body).toContain("Intentic");
});
