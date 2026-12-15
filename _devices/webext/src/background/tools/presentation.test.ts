import { installBrowser } from "../browser-testing.js";
import { refreshPresentation } from "./presentation.js";
import { store } from "../store.js";

// A paired sandbox's name and logo reach the popup from the sandbox's own copy (2026-12-15), read when its socket opens.

const LOGO = "data:image/svg+xml;utf8,%3Csvg%2F%3E";
const realFetch = globalThis.fetch;
let asked: { url: string; authorization: string | null }[];

const answering = (status: number, body: unknown): void => {
    // SAFETY: the stub answers the one call presentation.ts makes (a URL and init), which is all of fetch it uses.
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        asked.push({ url: String(input), authorization: new Headers(init?.headers).get("authorization") });
        return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
};

beforeEach(() => {
    installBrowser();
    asked = [];
});

afterEach(() => {
    globalThis.fetch = realFetch;
});

test("the logo is kept and a renamed sandbox takes its owner's new name, asked on its own token", async () => {
    const url = "https://sandbox-a.example.dev";
    await store.addSandbox({ url, token: "durable-a", name: "intentic" });
    answering(200, { name: "intentic studio", image: LOGO });
    await refreshPresentation(url);
    expect(asked).toEqual([{ url: `${url}/system/webext/presentation`, authorization: "Bearer durable-a" }]);
    expect(await store.logo(url)).toBe(LOGO);
    expect((await store.sandbox(url))?.name).toBe("intentic studio");
    // Asked once an hour at most while the worker lives.
    await refreshPresentation(url);
    expect(asked).toHaveLength(1);
});

test("a logo the owner cleared goes, and one that is not an image is never kept", async () => {
    const url = "https://sandbox-b.example.dev";
    await store.addSandbox({ url, token: "durable-b", name: "marketing" });
    await store.setLogo(url, LOGO);
    answering(200, { name: null, image: "https://elsewhere.example/logo.png" });
    await refreshPresentation(url);
    expect(await store.logo(url)).toBeUndefined();
    expect((await store.sandbox(url))?.name).toBe("marketing");
});

test("a sandbox too old to answer leaves what was kept", async () => {
    const url = "https://sandbox-c.example.dev";
    await store.addSandbox({ url, token: "durable-c", name: "video" });
    await store.setLogo(url, LOGO);
    answering(404, { message: "Not found" });
    await refreshPresentation(url);
    expect(await store.logo(url)).toBe(LOGO);
});

test("forgetting a sandbox forgets its logo", async () => {
    const url = "https://sandbox-d.example.dev";
    await store.addSandbox({ url, token: "durable-d" });
    await store.setLogo(url, LOGO);
    await store.forgetSandbox(url);
    expect(await store.logo(url)).toBeUndefined();
});
