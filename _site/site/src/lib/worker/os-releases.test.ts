import { osFeedTarget, serveOsRelease } from "./os-releases";

const FROM = "https://github.com/intentic/intentic/releases/download";

const ask = async (path: string, notes: Record<string, unknown> = {}, method = "GET") => {
    const fetcher: typeof fetch = Object.assign(
        async (input: RequestInfo | URL) => {
            const channel = /os-(?<name>stable|beta)\/release\.json$/u.exec(String(input))?.groups?.["name"] ?? "";
            return channel in notes ? Response.json(notes[channel]) : new Response("Not Found", { status: 404 });
        },
        { preconnect: fetch.preconnect },
    );
    const url = new URL(`https://intentic.dev${path}`);
    return await serveOsRelease(new Request(url, { method }), url, fetcher);
};

test("the files a machine asks for lead to their release", () => {
    expect(osFeedTarget("/os/system/beta.json")).toEqual({ url: `${FROM}/os-beta/release.json`, lasts: false });
    expect(osFeedTarget("/os/system/stable.slh.sig")).toEqual({ url: `${FROM}/os-stable/release.slh.sig`, lasts: false });
    expect(osFeedTarget("/os/system/2026.12.28.1405/root.img")).toEqual({ url: `${FROM}/os-2026.12.28.1405/root.img`, lasts: true });
    expect(osFeedTarget("/os/system/2027.1.1.1405/nvidia-580.img")).toEqual({ url: `${FROM}/os-2027.1.1.1405/nvidia-580.img`, lasts: true });
    for (const other of ["/os/", "/os/system/nightly.json", "/os/system/2026.12.28.1405/release.pem", "/os/system/../root.img"]) {
        expect(osFeedTarget(other)).toBeUndefined();
    }
});

test("arm64 has its own server feed, with no older NVIDIA driver or stick link", async () => {
    for (const kind of ["json", "sig", "slh.sig"]) {
        expect(osFeedTarget(`/os/system/arm64/beta.${kind}`)).toEqual({ url: `${FROM}/os-arm64-beta/release.${kind}`, lasts: false });
    }
    for (const file of ["kernel.efi", "root.img"]) {
        expect(osFeedTarget(`/os/system/arm64/2027.1.1.1405/${file}`)).toEqual({ url: `${FROM}/os-arm64-2027.1.1.1405/${file}`, lasts: true });
    }
    expect(osFeedTarget("/os/system/arm64/2027.1.1.1405/nvidia-580.img")).toBeUndefined();
    expect(osFeedTarget("/os/system/amd64/beta.json")).toBeUndefined();
    expect(await ask("/os/stick/arm64")).toBeUndefined();
});

test("a machine is sent on, and what a channel's newest is is never kept", async () => {
    const note = await ask("/os/system/beta.sig");
    expect([note?.status, note?.headers.get("location"), note?.headers.get("cache-control")]).toEqual([
        302,
        `${FROM}/os-beta/release.sig`,
        "no-store",
    ]);
    expect((await ask("/os/system/2026.12.28.1405/kernel.efi"))?.headers.get("cache-control")).toBe("public, max-age=86400");
    expect((await ask("/os/system/beta.json", {}, "POST"))?.status).toBe(405);
    expect(await ask("/os/")).toBeUndefined();
});

test("a person gets the newest stable stick, a beta while there is none, and is told when there is neither", async () => {
    const of = (version: string) => ({ release: { version } });
    const both = await ask("/os/stick", { stable: of("2027.1.2.3"), beta: of("2027.1.5.9") });
    expect(both?.headers.get("location")).toBe(`${FROM}/os-2027.1.2.3/Intentic-OS-2027.1.2.3.img`);
    const beta = await ask("/os/stick/", { beta: of("2027.1.5.9") });
    expect(beta?.headers.get("location")).toBe(`${FROM}/os-2027.1.5.9/Intentic-OS-2027.1.5.9.img`);
    expect((await ask("/os/stick"))?.status).toBe(503);
    expect((await ask("/os/stick", { stable: of("../../evil") }))?.status).toBe(503);
});
