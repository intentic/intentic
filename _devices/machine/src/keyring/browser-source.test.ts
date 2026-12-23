import { browserSource } from "./browser-source.js";

// The browser source as Passwords shows it: ready only once some browser says it saves sign-ins, every browser heard
// from listed with how it stands, and the manifest's set-up offered only while a browser found lacks it.

const hosts = { browsers: ["Brave", "Chrome"], ready: ["Brave", "Chrome"] };

test("a registered native host alone is not ready: nothing said it saves", () => {
    const state = browserSource({ on: true, desktop: true, hosts, statuses: [] });
    expect(state).toEqual({ source: "browser", on: true, ready: false, available: true, detail: "Brave, Chrome" });
    expect(state).not.toHaveProperty("browsers");
});

test("ready once one browser is capturing, with each browser heard from as it said", () => {
    const state = browserSource({
        on: true,
        desktop: true,
        hosts,
        statuses: [
            { name: "Brave", extension: "capturing", version: "1.466.0", seenAt: 20 },
            { name: "Chrome", extension: "needs-permission", seenAt: 10 },
        ],
    });
    expect(state.ready).toBe(true);
    expect(state.browsers).toEqual([
        { name: "Brave", extension: "capturing", version: "1.466.0", seenAt: 20 },
        { name: "Chrome", extension: "needs-permission", seenAt: 10 },
    ]);
});

test("a browser that needs permission, or was turned off, leaves the source not ready", () => {
    for (const extension of ["needs-permission", "off"] as const) {
        expect(browserSource({ on: true, desktop: true, hosts, statuses: [{ name: "Brave", extension, seenAt: 1 }] }).ready).toBe(false);
    }
});

test("setting up is offered only while a browser found lacks the native host", () => {
    const missing = browserSource({ on: false, desktop: true, hosts: { browsers: ["Brave", "Edge"], ready: ["Brave"] }, statuses: [] });
    expect(missing.asks).toBe("Lets the Intentic extension reach Passwords in each browser found.");
    expect(browserSource({ on: false, desktop: true, hosts, statuses: [] }).asks).toBeUndefined();
});

test("no browser run here is unavailable, and says why", () => {
    const state = browserSource({ on: true, desktop: true, hosts: { browsers: [], ready: [] }, statuses: [] });
    expect(state).toMatchObject({ ready: false, available: false, why: "No Chrome, Chromium, Brave or Edge has been run here." });
});

test("Intentic Browser alone is a place it remembers from, with no other browser on the computer", () => {
    const state = browserSource({
        on: true,
        desktop: true,
        hosts: { browsers: [], ready: [] },
        statuses: [{ name: "Intentic Browser", extension: "capturing", seenAt: 1 }],
    });
    expect(state).toEqual({
        source: "browser",
        on: true,
        ready: true,
        available: true,
        detail: "Intentic Browser",
        browsers: [{ name: "Intentic Browser", extension: "capturing", seenAt: 1 }],
    });
});
