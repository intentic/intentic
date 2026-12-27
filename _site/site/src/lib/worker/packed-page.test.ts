import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import type worker from "../../../worker";

const PAGE =
    '<!doctype html><div data-live-notice hidden><span data-live-notice-message></span></div><a class="btn" href="https://app.intentic.dev/">Open</a>';
const PACKED = brotliCompressSync(PAGE);

const LIVE = {
    notice: { active: false, tone: "info", message: "", href: "", linkLabel: "" },
    switches: { download: { enabled: true, reason: "" }, workspace: { enabled: true, reason: "" } },
};

// The asset layer, with /docs/ packed and /unpacked/ a page the build left no packed copy of (a miss is the 404 page).
const assets = async (input: RequestInfo | URL) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
    if (path === "/docs/" || path === "/unpacked/") {
        return new Response(PAGE, { headers: { "content-type": "text/html", etag: '"built"', "content-length": String(PAGE.length) } });
    }
    if (path === "/docs/index.html.br") {
        return new Response(PACKED, { headers: { "content-type": "application/octet-stream" } });
    }
    return new Response("<!doctype html>404", { status: 404, headers: { "content-type": "text/html" } });
};
const env = { ASSETS: { fetch: Object.assign(assets, { preconnect: fetch.preconnect }) } };

// The live document is held by the Worker between requests, so each case takes a Worker of its own.
let copies = 0;
const ask = async (path: string, { live = LIVE as unknown, accept = "gzip, deflate, br, zstd", method = "GET" } = {}) => {
    const github = jest
        .spyOn(globalThis, "fetch")
        .mockImplementation(Object.assign(async () => Response.json(live), { preconnect: fetch.preconnect }));
    try {
        copies += 1;
        const fresh = ((await import(`../../../worker?copy=${copies}`)) as { default: typeof worker }).default;
        return await fresh.fetch(new Request(`https://intentic.dev${path}`, { method, headers: { "accept-encoding": accept } }), env);
    } finally {
        github.mockRestore();
    }
};

test("a page that stands as built goes out as the build packed it", async () => {
    const response = await ask("/docs/");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-encoding")).toBe("br");
    expect(response.headers.get("content-type")).toBe("text/html");
    expect(response.headers.get("vary")).toContain("accept-encoding");
    expect(response.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
    // The unpacked page's length and validator would be wrong for these bytes.
    expect(response.headers.get("content-length")).toBeNull();
    expect(response.headers.get("etag")).toBeNull();
    expect(brotliDecompressSync(Buffer.from(await response.arrayBuffer())).toString()).toBe(PAGE);
});

test("a notice or a switch thrown sends the rewritten page, never the packed one", async () => {
    const notice = { ...LIVE, notice: { ...LIVE.notice, active: true, message: "Sandboxes are slow to start" } };
    const shown = await ask("/docs/", { live: notice });
    expect(shown.headers.get("content-encoding")).toBeNull();
    expect(await shown.text()).toContain("Sandboxes are slow to start");

    const closed = await ask("/docs/", { live: { ...LIVE, switches: { ...LIVE.switches, workspace: { enabled: false, reason: "Maintenance" } } } });
    expect(closed.headers.get("content-encoding")).toBeNull();
    expect(await closed.text()).toContain('aria-disabled="true"');
});

test("a client that does not read Brotli, and a page with no packed copy, get the page itself", async () => {
    for (const [path, accept] of [
        ["/docs/", "gzip"],
        ["/docs/", "gzip, br;q=0"],
        ["/docs/", "identity"],
        ["/unpacked/", "br"],
    ] as const) {
        const response = await ask(path, { accept });
        expect(response.status).toBe(200);
        expect(response.headers.get("content-encoding")).toBeNull();
        expect(await response.text()).toContain("data-live-notice");
    }
    expect((await ask("/missing/", { accept: "br" })).status).toBe(404);
});
