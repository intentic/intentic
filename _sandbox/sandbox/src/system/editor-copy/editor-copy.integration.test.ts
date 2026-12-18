import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { editorCopyReady, resolveCopyFile, serveEditorCopy, toEditorCopy } from "./editor-copy.js";

// The copy's folder as the image bakes it: the page, its hashed assets, and a secret beside the folder that no path
// may reach.
const base = mkdtempSync(join(tmpdir(), "editor-copy-"));
const dir = join(base, "copy");
mkdirSync(join(dir, "assets"), { recursive: true });
writeFileSync(join(dir, "copy.html"), "<!doctype html><title>copy</title>");
writeFileSync(join(dir, "assets", "index-abc123.js"), "console.log(1)");
writeFileSync(join(dir, ".hidden"), "no");
writeFileSync(join(base, "secret.txt"), "outside");
symlinkSync(join(base, "secret.txt"), join(dir, "leak.txt"));

const app = (folder: string): Hono => {
    const hono = new Hono();
    hono.get("/editor", toEditorCopy);
    hono.get("/editor/*", (c) => serveEditorCopy(folder, c));
    return hono;
};

describe("resolveCopyFile", () => {
    it("answers the page for the folder itself and for any route the page draws", async () => {
        expect((await resolveCopyFile(dir, "/editor/"))?.rel).toBe("copy.html");
        expect((await resolveCopyFile(dir, "/editor/sandbox/files"))?.rel).toBe("copy.html");
    });

    it("answers a file the copy holds, and nothing for a missing asset", async () => {
        expect((await resolveCopyFile(dir, "/editor/assets/index-abc123.js"))?.rel).toBe("assets/index-abc123.js");
        expect(await resolveCopyFile(dir, "/editor/assets/index-gone.js")).toBeUndefined();
    });

    it("never leaves the folder: no hidden segment, no climbing, no link out", async () => {
        expect(await resolveCopyFile(dir, "/editor/.hidden")).toBeUndefined();
        expect(await resolveCopyFile(dir, "/editor/../secret.txt")).toBeUndefined();
        expect(await resolveCopyFile(dir, "/editor/%2e%2e/secret.txt")).toBeUndefined();
        expect(await resolveCopyFile(dir, "/editor/leak.txt")).toBeUndefined();
        expect(await resolveCopyFile(dir, "/editor/%E0%A4%A")).toBeUndefined();
    });

    it("answers nothing when the image carries no copy", async () => {
        expect(await resolveCopyFile(join(base, "absent"), "/editor/")).toBeUndefined();
        expect(await editorCopyReady(join(base, "absent"))).toBe(false);
        expect(await editorCopyReady("")).toBe(false);
        expect(await editorCopyReady(dir)).toBe(true);
    });
});

describe("serveEditorCopy", () => {
    it("serves the page revalidated, unframable, and its assets immutable", async () => {
        const page = await app(dir).request("/editor/");
        expect(page.status).toBe(200);
        expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
        expect(page.headers.get("cache-control")).toBe("no-cache");
        expect(page.headers.get("x-content-type-options")).toBe("nosniff");
        expect(page.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
        expect(await page.text()).toContain("<title>copy</title>");

        const asset = await app(dir).request("/editor/assets/index-abc123.js");
        expect(asset.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
        expect(asset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    });

    it("answers a repeat load from its etag", async () => {
        const first = await app(dir).request("/editor/");
        const again = await app(dir).request("/editor/", { headers: { "if-none-match": first.headers.get("etag") ?? "" } });
        expect(again.status).toBe(304);
    });

    it("sends /editor to /editor/, and 404s without a copy", async () => {
        const bare = await app(dir).request("/editor");
        expect(bare.status).toBe(302);
        expect(bare.headers.get("location")).toBe("/editor/");
        expect((await app(join(base, "absent")).request("/editor/")).status).toBe(404);
        expect((await app(dir).request("/editor/leak.txt")).status).toBe(404);
    });
});
