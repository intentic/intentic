import worker from "../../../worker";

// The asset layer as Cloudflare runs it for this site: `/demo/index.html` is answered with a 307 to its folder
// (html_handling's default), and a miss with the site's 404 page (not_found_handling: 404-page).
const SHELL = "<!doctype html><title>demo shell</title>";
const assets = jest.fn(async (input: RequestInfo | URL) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
    if (path === "/demo/") {
        return new Response(SHELL, { headers: { "content-type": "text/html" } });
    }
    if (path === "/demo/index.html") {
        return new Response(null, { status: 307, headers: { location: "/demo/" } });
    }
    if (path === "/demo/assets/index.js") {
        return new Response("export {}", { headers: { "content-type": "text/javascript" } });
    }
    return new Response("<!doctype html><title>404</title>", { status: 404, headers: { "content-type": "text/html" } });
});
const env = { ASSETS: { fetch: Object.assign(assets, { preconnect: fetch.preconnect }) } };
const request = (path: string, accept?: string) =>
    worker.fetch(new Request(`https://intentic.dev${path}`, { headers: accept === undefined ? {} : { accept } }), env);

test("retired Desk links lead to the homepage and keep campaign parameters", async () => {
    for (const path of ["/desk", "/desk/"]) {
        const response = await request(`${path}?utm_source=bookmark`);
        expect(response.status).toBe(301);
        expect(response.headers.get("location")).toBe("https://intentic.dev/?utm_source=bookmark");
    }
});

test("a navigation under /demo gets the demo's document at its own address, whatever it accepts", async () => {
    const github = jest.spyOn(globalThis, "fetch");
    try {
        // A browser sends text/html; an AI fetcher sends */* or nothing. All three can follow old demo links.
        for (const accept of ["text/html,application/xhtml+xml,*/*;q=0.8", "*/*", undefined]) {
            const response = await request("/demo/agents?mode=desk", accept);
            expect(response.status).toBe(200);
            expect(await response.text()).toBe(SHELL);
        }
        expect((await request("/demo/", "*/*")).status).toBe(200);
        expect(github).toHaveBeenCalledTimes(0);
    } finally {
        github.mockRestore();
    }
});

test("a file under /demo that is not there stays a 404", async () => {
    expect((await request("/demo/assets/index.js", "*/*")).status).toBe(200);
    for (const path of ["/demo/assets/index-gone.js", "/demo/assets/style-gone.css", "/demo/favicon.png"]) {
        expect((await request(path, "*/*")).status).toBe(404);
    }
});
