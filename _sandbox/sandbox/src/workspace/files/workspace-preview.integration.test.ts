import { join } from "node:path";
import { createApp } from "../../app.js";
import { clientFor, errorCode, proven } from "../../harness/route-client.testing.js";
import { services } from "../../harness/route-services.testing.js";
import { diskTree } from "../disk-tree.testing.js";
import { workspacePaths } from "../workspace.js";
import { fakeFiles } from "../workspace-slice.testing.js";
import { statWorkspaceFileSize } from "./workspace-files.js";
import { PREVIEW_SANDBOX } from "./workspace-preview.js";

// A previewed web page, driven over HTTP the way a frame loads it, against real files: the page and every file it names
// come back from addresses under the ticket, sandboxed into an opaque origin, and nothing the ticket should not reach is
// served at any spelling.

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>t</title>
<link rel="stylesheet" href="/assets/app.css"><script type="module" src="/assets/app.js"></script><script src="//cdn.example/x.js"></script></head>
<body><img srcset="/assets/a.png 1x, /assets/b.png 2x" src="pic.png"><a href="other.html">next</a><a href=/home>home</a></body></html>`;

const site = async () => {
    const root = await diskTree({
        ".git/config": "[core]\n",
        ".env": "TOKEN=secret\n",
        "notes.md": "# notes\n",
        "site/index.html": PAGE,
        "site/other.html": "<p>other</p>",
        "site/.secret": "hidden",
        "site/data.json": `{"a":1}`,
        "site/assets/app.css": "body{background:url(/assets/bg.png)}",
        "site/assets/app.js": `import "./dep.js";`,
        "site/clip.mp4": Buffer.alloc(1000, 2),
        "site/sub/index.html": `<img src="/site/assets/app.css">`,
        "site/leak": { link: join(await diskTree({ secret: "nope" }), "secret") },
        "docs/.vitepress/dist/index.html": "<p>built</p>",
        "docs/.vitepress/dist/app.js": "export {};",
        "docs/.vitepress/.cache/x": "hidden",
        "nested/.git/": "",
        "nested/code.txt": "another project",
        "nested/page.html": "<p>nested</p>",
    });
    const app = createApp(
        services({
            workspace: workspacePaths(root),
            files: fakeFiles({ size: statWorkspaceFileSize }),
            auth: { authorize: async () => proven("o@x.com", "owner"), authorizeOwner: async () => {} },
        }),
    );
    const minted = async (path: string, source?: string) => {
        const { page, root: served } = await clientFor(app).workspace.previewTicket(source === undefined ? { path } : { path, source });
        // The ticket's own prefix, read off the page address the mint answered with.
        return { page, served, prefix: page.split("/").slice(0, 4).join("/") };
    };
    return { app, minted };
};

test("the page comes back sandboxed into an opaque origin, framable, its root-absolute addresses under the ticket", async () => {
    const { app, minted } = await site();
    const { page, served, prefix } = await minted("site/index.html");
    expect(served).toBe("");
    expect(page).toBe(`${prefix}/site/index.html`);
    const response = await app.request(page);
    expect([response.status, response.headers.get("content-type")]).toEqual([200, "text/html"]);
    const policy = response.headers.get("content-security-policy") ?? "";
    expect(policy).toContain(PREVIEW_SANDBOX);
    expect(policy).not.toContain("allow-same-origin");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    // Framed from the editor's origin, and openable in a tab: neither header may stand in the way.
    expect([response.headers.get("x-frame-options"), response.headers.get("cross-origin-opener-policy")]).toEqual([null, null]);
    const html = await response.text();
    // The guide comes right after the declared charset, and the import map with it.
    expect(html.indexOf("intenticHtmlPreview")).toBeGreaterThan(html.indexOf(`<meta charset="utf-8">`));
    expect(html).toContain(`<script type="importmap">{"imports":{"/":"${prefix}/site/","${prefix}/":"${prefix}/"}}</script>`);
    for (const rewritten of [
        `href="${prefix}/site/assets/app.css"`,
        `src="${prefix}/site/assets/app.js"`,
        `srcset="${prefix}/site/assets/a.png 1x, ${prefix}/site/assets/b.png 2x"`,
        `<a href=${prefix}/site/home>`,
        // Relative addresses already carry the ticket, and a protocol-relative one is another site's.
        `src="pic.png"`,
        `href="other.html"`,
        `src="//cdn.example/x.js"`,
    ]) {
        expect(html).toContain(rewritten);
    }
    // Root-absolute means the folder those addresses exist under, here the repository rather than the page's own folder.
    const sub = await minted("site/sub/index.html");
    expect(await (await app.request(sub.page)).text()).toContain(`src="${sub.prefix}/site/assets/app.css"`);
});

test("the files beside it are served typed, stylesheets rewritten, media ranged, all revalidated", async () => {
    const { app, minted } = await site();
    const { prefix } = await minted("site/index.html");
    const css = await app.request(`${prefix}/site/assets/app.css`);
    expect([css.headers.get("content-type"), await css.text()]).toEqual(["text/css; charset=utf-8", `body{background:url(${prefix}/site/assets/bg.png)}`]);
    const script = await app.request(`${prefix}/site/assets/app.js`);
    expect([script.headers.get("content-type"), await script.text()]).toEqual(["text/javascript; charset=utf-8", `import "./dep.js";`]);
    // A folder is its index page, at an address ending in a slash.
    const folder = await app.request(`${prefix}/site/sub`);
    expect([folder.status, folder.headers.get("location")]).toEqual([301, `${prefix}/site/sub/`]);
    expect((await app.request(`${prefix}/site/sub/`)).status).toBe(200);
    const clip = await app.request(`${prefix}/site/clip.mp4`, { headers: { range: "bytes=10-19" } });
    expect([clip.status, clip.headers.get("content-range"), (await clip.arrayBuffer()).byteLength]).toEqual([206, "bytes 10-19/1000", 10]);
    const data = await app.request(`${prefix}/site/data.json`);
    expect(await data.json()).toEqual({ a: 1 });
    expect((await app.request(`${prefix}/site/data.json`, { headers: { "if-none-match": data.headers.get("etag") ?? "" } })).status).toBe(304);
});

test("nothing outside the page's repository, hidden, linked out or past the control plane is served at any spelling", async () => {
    const { app, minted } = await site();
    const { prefix } = await minted("site/index.html");
    expect((await app.request(`${prefix}/notes.md`)).status).toBe(200);
    for (const path of [".env", ".git/config", "site/.secret", "%2eenv", "site/%2e%2e/.env", "site%2F..%2F.env", "nested/code.txt", "nested/page.html", "site/leak"]) {
        expect([path, (await app.request(`${prefix}/${path}`)).status]).toEqual([path, 404]);
    }
    // Only the hidden folders on the way to the page itself are open.
    const built = await minted("docs/.vitepress/dist/index.html");
    expect((await app.request(`${built.prefix}/docs/.vitepress/dist/app.js`)).status).toBe(200);
    expect((await app.request(`${built.prefix}/docs/.vitepress/.cache/x`)).status).toBe(404);
    // A page in a repository of its own is served from that one alone.
    const nested = await minted("nested/page.html");
    expect([nested.served, nested.page]).toEqual(["nested", `${nested.prefix}/page.html`]);
    expect(await (await app.request(`${nested.prefix}/code.txt`)).text()).toBe("another project");
    expect((await app.request(`${nested.prefix}/%2e%2e%2fnotes.md`)).status).toBe(404);
});

test("unsaved text is served in place of the file, and the ticket is the only way in", async () => {
    const { app, minted } = await site();
    const { page, prefix } = await minted("site/other.html", "<p>edited</p>");
    expect(await (await app.request(page)).text()).toContain("<p>edited</p>");
    expect((await app.request("/workspace/preview/forged/site/index.html")).status).toBe(401);
    // A media ticket names one file, not a folder to serve: it buys no preview. And a preview ticket buys no download.
    const media = await clientFor(app).workspace.mediaTicket({ path: "notes.md" });
    expect((await app.request(`/workspace/preview/${media.ticket}/notes.md`)).status).toBe(401);
    expect((await app.request(`/workspace/download?ticket=${prefix.split("/")[3]}`)).status).toBe(401);
    expect(await errorCode(minted("missing.html"))).toBe("NOT_FOUND");
    expect(await errorCode(minted(".intentic/x.html"))).toEqual(expect.any(String));
});
