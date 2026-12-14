import "@intentic/testing/dom";
import { coldStartAtRoot, lastRoute, recentRoute, rememberRoute, resumesLastPage } from "./recentRoute";

it(`restores a recent route after a cold root launch`, () => {
    expect(recentRoute(JSON.stringify({ path: `/agents/picked`, at: 1000 }), 1000 + 29 * 60_000)).toBe(`/agents/picked`);
});

it(`ignores stale, root, and external destinations`, () => {
    expect(recentRoute(JSON.stringify({ path: `/agents/picked`, at: 1000 }), 1000 + 30 * 60_000)).toBeUndefined();
    expect(recentRoute(JSON.stringify({ path: `/`, at: 1000 }), 1001)).toBeUndefined();
    expect(recentRoute(JSON.stringify({ path: `//elsewhere.example`, at: 1000 }), 1001)).toBeUndefined();
    expect(recentRoute(JSON.stringify({ path: `/\\elsewhere.example`, at: 1000 }), 1001)).toBeUndefined();
    expect(recentRoute(`not json`, 1001)).toBeUndefined();
});

it(`reads back the page it was last on, for the next launch`, () => {
    rememberRoute(`/agents/sunny-lantern?panel=changes`, 5000);
    expect(lastRoute(5000 + 60_000)).toBe(`/agents/sunny-lantern?panel=changes`);
    expect(lastRoute(5000 + 31 * 60_000)).toBeUndefined();
});

// The desktop app reopens on the sandbox and page it was left on however long ago that was, as an editor does.
it(`the desktop app goes back to its last page with no age limit`, () => {
    window.__INTENTIC_DESKTOP__ = { version: `1.0.0`, installId: `install`, update: null };
    try {
        expect(resumesLastPage()).toBe(true);
        rememberRoute(`/s/shop-1a2b/board`, 5000);
        expect(lastRoute(5000 + 9 * 24 * 60 * 60_000)).toBe(`/s/shop-1a2b/board`);
    } finally {
        delete window.__INTENTIC_DESKTOP__;
    }
});

// On Intentic OS the app is the whole screen and "/" its desktop, which a cold start keeps.
it(`the desktop app on Intentic OS's screen keeps its start`, () => {
    window.__INTENTIC_DESKTOP__ = { version: `1.0.0`, installId: `install`, update: null, osShell: true };
    try {
        expect(resumesLastPage()).toBe(false);
        rememberRoute(`/s/shop-1a2b/board`, 5000);
        expect(lastRoute(5000 + 31 * 60_000)).toBeUndefined();
    } finally {
        delete window.__INTENTIC_DESKTOP__;
    }
});

// "/" redirects to a home page before the guard runs, so the guard reads the start URL off `redirectedFrom`.
it(`knows a cold start at "/" by where it was redirected from`, () => {
    expect(coldStartAtRoot({ fullPath: `/agents`, redirectedFrom: { fullPath: `/` } }, true)).toBe(true);
    expect(coldStartAtRoot({ fullPath: `/` }, true)).toBe(true);
    expect(coldStartAtRoot({ fullPath: `/agents` }, true)).toBe(false);
    expect(coldStartAtRoot({ fullPath: `/agents`, redirectedFrom: { fullPath: `/` } }, false)).toBe(false);
});
