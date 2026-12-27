import worker from "../../../worker";

const assets = jest.fn(async (input: RequestInfo | URL) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
    return new Response("body", {
        status: path.includes("gone") ? 404 : 200,
        headers: { "content-type": "application/octet-stream", "cache-control": "public, max-age=0, must-revalidate" },
    });
});
const env = { ASSETS: { fetch: Object.assign(assets, { preconnect: fetch.preconnect }) } };
const cacheOf = async (path: string) => (await worker.fetch(new Request(`https://intentic.dev${path}`), env)).headers.get("cache-control");

const ASK_EVERY_TIME = "public, max-age=0, must-revalidate";
const FOR_GOOD = "public, max-age=31536000, immutable";
const FOR_A_DAY = "public, max-age=86400, stale-while-revalidate=604800";

test("a file named by its content's hash is kept for good", async () => {
    for (const path of [
        "/_astro/hero-home.DtwS2GIS_LAdjh.webp",
        "/_astro/Nav.astro_astro_type_script_index_0_lang.DcLviSd0.js",
        "/demo/assets/start-WUhuSD1n.js",
        "/demo/assets/Adobe-Japan1-UCS2-BL-4M2vS.bcmap",
    ]) {
        expect(await cacheOf(path)).toBe(FOR_GOOD);
    }
});

test("a font or picture whose name outlives its bytes is kept for a day", async () => {
    for (const path of [
        "/fonts/public-sans-100-900-latin.woff2",
        "/assets/plate/sunset-wide.avif",
        "/demo/fonts/jetbrains-mono-100-800-latin.woff2",
        "/demo/assets/wallpaper/dusk-rest-1600.avif",
    ]) {
        expect(await cacheOf(path)).toBe(FOR_A_DAY);
    }
});

test("pages, install scripts and missing files are asked for every time", async () => {
    for (const path of ["/robots.txt", "/facts.md", "/demo/element-worker.js", "/_astro/gone.DcLviSd0.js", "/demo/assets/gone-WUhuSD1n.js"]) {
        expect((await cacheOf(path)) ?? "").not.toMatch(/immutable|max-age=86400/u);
    }
    expect(await cacheOf("/robots.txt")).toBe(ASK_EVERY_TIME);
});
