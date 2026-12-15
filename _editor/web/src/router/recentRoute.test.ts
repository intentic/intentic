import "@intentic/testing/dom";
import { createMemoryHistory, createRouter } from "vue-router";
import { coldStartAtRoot, lastRoute, recentRoute, rememberRoute, resumeLastPageOnce, resumesLastPage } from "./recentRoute";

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

// The last page is a redirect of the same first navigation, still from START_LOCATION and still redirected from "/": a
// guard that asked again sent it there forever, which a production build of vue-router never stops (2026-12-15, the
// desktop app's blank window).
it(`sends the desktop app's cold start to its last page once, and lets it land`, async () => {
    window.__INTENTIC_DESKTOP__ = { version: `1.0.0`, installId: `install`, update: null };
    try {
        rememberRoute(`/s/shop-1a2b/board`, 5000);
        const page = { template: `<div />` };
        const router = createRouter({
            history: createMemoryHistory(),
            routes: [
                { path: `/`, redirect: `/home` },
                { path: `/home`, component: page },
                { path: `/s/:sandbox/board`, component: page },
            ],
        });
        const guard = resumeLastPageOnce();
        const answers: (string | true)[] = [];
        router.beforeEach((to, from) => {
            const answer = guard(to, from);
            answers.push(answer);
            return answer;
        });

        await router.push(`/`);

        expect(router.currentRoute.value.fullPath).toBe(`/s/shop-1a2b/board`);
        expect(answers).toEqual([`/s/shop-1a2b/board`, true]);
        // "/" pressed inside the running app is home.
        await router.push(`/`);
        expect(router.currentRoute.value.fullPath).toBe(`/home`);
    } finally {
        delete window.__INTENTIC_DESKTOP__;
    }
});
