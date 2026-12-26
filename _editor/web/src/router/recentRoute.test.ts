import "@intentic/testing/dom";
import { createMemoryHistory, createRouter } from "vue-router";
import { LAST_ROUTE_KEY } from "../app/storage/browserStorage";
import { lastRoute, rememberRoute, resumeLastPageOnce } from "./recentRoute";

const MINUTE = 60_000;
it.each([
    [`/agents/picked?panel=changes`, 29 * MINUTE, `/agents/picked?panel=changes`],
    [`/agents/picked`, 30 * MINUTE, undefined],
    [`/`, 1, undefined],
    [`//elsewhere.example`, 1, undefined],
    [`/\\elsewhere.example`, 1, undefined],
])(`a phone that was last on %s opens %i ms later on %s`, (path, age, opened) => {
    rememberRoute(path, 1000);
    expect(lastRoute(1000 + age)).toBe(opened);
});

it(`reads corrupt storage as no last page`, () => {
    localStorage.setItem(LAST_ROUTE_KEY, `not json`);
    expect(lastRoute(1001)).toBeUndefined();
});

// The last page is a redirect of the same first navigation, still from START_LOCATION and still redirected from "/": a
// guard that asked again sent it there forever, which a production build of vue-router never stops (2026-12-15, the
// desktop app's blank window).
it(`sends the desktop app's cold start to its last page once, and lets it land`, async () => {
    window.__INTENTIC_DESKTOP__ = { version: `1.0.0`, installId: `install`, update: null };
    try {
        // Written long ago: the desktop app has no age limit, as an editor does not.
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
