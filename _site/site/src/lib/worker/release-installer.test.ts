import { parseReleaseInstallerPath, serveReleaseInstaller } from "./release-installer";

test("parses only immutable Windows installer paths whose tag and file versions match", () => {
    expect(parseReleaseInstallerPath("/releases/v1.474.0/Intentic-1.474.0-x64-setup.exe")).toEqual({
        version: "1.474.0",
        fileName: "Intentic-1.474.0-x64-setup.exe",
        upstreamUrl: "https://github.com/intentic/intentic/releases/download/v1.474.0/Intentic-1.474.0-x64-setup.exe",
    });
    expect(parseReleaseInstallerPath("/releases/v1.476.0/Intentic-1.476.0-x64-store-setup.exe")).toEqual({
        version: "1.476.0",
        fileName: "Intentic-1.476.0-x64-store-setup.exe",
        upstreamUrl: "https://github.com/intentic/intentic/releases/download/v1.476.0/Intentic-1.476.0-x64-store-setup.exe",
    });
    expect(parseReleaseInstallerPath("/releases/v2.0.0-rc.1/Intentic-2.0.0-rc.1-x64-setup.exe")?.version).toBe("2.0.0-rc.1");
    expect(parseReleaseInstallerPath("/releases/v1.474.0/Intentic-1.473.0-x64-setup.exe")).toBeUndefined();
    expect(parseReleaseInstallerPath("/releases/v1.474.0/SHA256SUMS")).toBeUndefined();
    expect(parseReleaseInstallerPath("/desktop/windows")).toBeUndefined();
});

test("streams GET, HEAD and Range requests directly with no redirect", async () => {
    const calls: Array<{ url: string; method?: string; range: string | null; redirect?: RequestRedirect }> = [];
    const fetcher: typeof fetch = Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => {
            const headers = new Headers(init?.headers);
            calls.push({ url: String(input), method: init?.method, range: headers.get("range"), redirect: init?.redirect });
            if (headers.get("range") === "bytes=0-3") {
                return new Response("MZ90", {
                    status: 206,
                    headers: {
                        "content-length": "4",
                        "content-range": "bytes 0-3/72895520",
                        "accept-ranges": "bytes",
                        etag: '"abc"',
                    },
                });
            }
            return new Response(init?.method === "HEAD" ? null : "installer-bytes", {
                status: 200,
                headers: {
                    "content-length": "15",
                    "accept-ranges": "bytes",
                    etag: '"abc"',
                    "last-modified": "Fri, 25 Dec 2026 01:44:33 GMT",
                },
            });
        },
        { preconnect: fetch.preconnect },
    );

    const url = new URL("https://intentic.dev/releases/v1.474.0/Intentic-1.474.0-x64-setup.exe");

    const full = await serveReleaseInstaller(new Request(url, { method: "GET" }), url, fetcher);
    expect(full?.status).toBe(200);
    expect(full?.headers.get("location")).toBeNull();
    expect(full?.headers.get("content-length")).toBe("15");
    expect(full?.headers.get("content-type")).toBe("application/octet-stream");
    expect(full?.headers.get("content-disposition")).toBe('attachment; filename="Intentic-1.474.0-x64-setup.exe"');
    expect(full?.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(await full?.text()).toBe("installer-bytes");

    const head = await serveReleaseInstaller(new Request(url, { method: "HEAD" }), url, fetcher);
    expect(head?.status).toBe(200);
    expect(head?.headers.get("content-length")).toBe("15");
    expect(await head?.text()).toBe("");

    const partial = await serveReleaseInstaller(new Request(url, { headers: { range: "bytes=0-3" } }), url, fetcher);
    expect(partial?.status).toBe(206);
    expect(partial?.headers.get("content-range")).toBe("bytes 0-3/72895520");
    expect(await partial?.text()).toBe("MZ90");

    expect(calls.every((call) => call.redirect === "follow")).toBe(true);
});

test("returns 405 for non-GET/HEAD, 404 for missing releases, and 502 for upstream failures", async () => {
    const url = new URL("https://intentic.dev/releases/v1.474.0/Intentic-1.474.0-x64-setup.exe");

    const refused = await serveReleaseInstaller(new Request(url, { method: "POST" }), url);
    expect(refused?.status).toBe(405);
    expect(refused?.headers.get("allow")).toBe("GET, HEAD");

    const stub = (status: number): typeof fetch => Object.assign(async () => new Response("status", { status }), { preconnect: fetch.preconnect });

    const missing = await serveReleaseInstaller(new Request(url), url, stub(404));
    expect(missing?.status).toBe(404);

    const broken = await serveReleaseInstaller(new Request(url), url, stub(503));
    expect(broken?.status).toBe(502);
});
