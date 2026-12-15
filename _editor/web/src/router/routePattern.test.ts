import { createMemoryHistory, createRouter, type RouteRecordRaw } from "vue-router";
import { productRouteWords, routePatternOf } from "./routePattern";

// The shapes the app's own table uses (`router/index.ts`): a shell with children, params with a regex, an optional param,
// a path-spanning param, and a catch-all.
const view = { render: () => null };
const routes: RouteRecordRaw[] = [
    {
        path: `/`,
        component: view,
        children: [
            { path: `workspace/:path(.*)*`, component: view },
            { path: `agents/:id`, component: view },
            { path: `ext/:ext/:key?`, component: view },
            { path: `settings/:tab?`, component: view },
        ],
    },
    { path: `/invite/:token`, component: view },
    { path: `/floating/:panel(chat|terminal|preview)`, component: view },
    { path: `/:pathMatch(.*)*`, redirect: `/` },
];

const routerAt = (base?: string) => createRouter({ history: createMemoryHistory(base), routes });

describe(`routePatternOf`, () => {
    it(`names the params instead of holding their values`, () => {
        const router = routerAt();
        expect(routePatternOf(router, `/workspace/web/src/checkout.ts`)).toBe(`/workspace/:path*`);
        expect(routePatternOf(router, `/workspace`)).toBe(`/workspace/:path*`);
        expect(routePatternOf(router, `/agents/cnv_checkout_stripe`)).toBe(`/agents/:id`);
        expect(routePatternOf(router, `/ext/pipelines/acme-shop`)).toBe(`/ext/:ext/:key?`);
        expect(routePatternOf(router, `/invite/tok_secret`)).toBe(`/invite/:token`);
    });

    it(`drops the regex a param carries, and leaves a route without params as it is`, () => {
        const router = routerAt();
        expect(routePatternOf(router, `/floating/chat`)).toBe(`/floating/:panel`);
        expect(routePatternOf(router, `/`)).toBe(`/`);
    });

    it(`keeps a param's value only where the product's own words name it`, () => {
        const router = routerAt();
        const words = { ext: (value: string) => value === `approvals`, tab: (value: string) => value === `guardrails`, id: () => true };
        expect(routePatternOf(router, `/ext/approvals`, words)).toBe(`/ext/approvals/:key?`);
        expect(routePatternOf(router, `/ext/approvals/acme-shop`, words)).toBe(`/ext/approvals/:key?`);
        expect(routePatternOf(router, `/ext/client-portal`, words)).toBe(`/ext/:ext/:key?`);
        expect(routePatternOf(router, `/settings/guardrails`, words)).toBe(`/settings/guardrails`);
        expect(routePatternOf(router, `/settings/acme`, words)).toBe(`/settings/:tab?`);
        expect(routePatternOf(router, `/settings`, words)).toBe(`/settings/:tab?`);
        // A repeated param is never one word, whatever the words say.
        expect(routePatternOf(router, `/workspace/approvals`, { path: () => true })).toBe(`/workspace/:path*`);
        expect(routePatternOf(router, `/agents/cnv_1`, words)).toBe(`/agents/cnv_1`);
    });

    // The catch-all matches whatever else is asked, so an unknown path is reported as the catch-all's own name.
    it(`answers the catch-all for a path no route names`, () => {
        expect(routePatternOf(routerAt(), `/nowhere/at/all`)).toBe(`/:pathMatch*`);
    });

    it(`cuts the router's base off before matching, and leaves a path that only starts like it`, () => {
        const router = routerAt(`/demo`);
        expect(routePatternOf(router, `/demo/workspace/web/src/a.ts`)).toBe(`/workspace/:path*`);
        expect(routePatternOf(router, `/demo`)).toBe(`/`);
        expect(routePatternOf(router, `/demonstration/agents/x`)).toBe(`/:pathMatch*`);
    });
});

// The words analytics may keep are the product's own and nothing an owner named: a first-party view, a built-in section.
describe(`productRouteWords`, () => {
    const words = productRouteWords();
    const ext = (value: string) => words[`ext`]?.(value);
    const tab = (value: string) => words[`tab`]?.(value);

    it(`knows the views compiled in, the core's, and the first-party ones that ship from their own repositories`, () => {
        expect(ext(`approvals`)).toBe(true);
        expect(ext(`pipelines`)).toBe(true);
        expect(ext(`run`)).toBe(true);
        expect(ext(`maintenance`)).toBe(true);
    });

    it(`keeps any other view a pattern`, () => {
        expect(ext(`saldeo`)).toBe(false);
        expect(ext(`acme-client-portal`)).toBe(false);
    });

    it(`knows the sandbox's settings sections and the account's, and nothing else`, () => {
        expect(tab(`guardrails`)).toBe(true);
        expect(tab(`profile`)).toBe(true);
        expect(tab(`acme`)).toBe(false);
    });

    it(`names only the params it has words for`, () => {
        expect(Object.keys(words).toSorted()).toEqual([`ext`, `tab`]);
    });
});
