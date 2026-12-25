import { browserSource } from "./browser-source.js";

// The browser source as Passwords shows it: ready only once some browser says it saves sign-ins, every browser heard
// from listed with how it stands, and the manifest's set-up offered only while a browser found lacks it.

const hosts = { browsers: ["Brave", "Chrome"], ready: ["Brave", "Chrome"] };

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

test("a registered native host alone, or a browser that needs permission or was turned off, is not ready", () => {
    expect(browserSource({ on: true, desktop: true, hosts, statuses: [] })).toEqual({ source: "browser", on: true, ready: false, available: true, detail: "Brave, Chrome" });
    for (const extension of ["needs-permission", "off"] as const) {
        expect(browserSource({ on: true, desktop: true, hosts, statuses: [{ name: "Brave", extension, seenAt: 1 }] }).ready).toBe(false);
    }
});
