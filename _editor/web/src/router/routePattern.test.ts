import { createMemoryHistory, createRouter, type RouteRecordRaw } from "vue-router";
import { commandWord, tileWord } from "../app/analyticsEvents/productWords";
import { productRouteWords, productWords, routePatternOf } from "./routePattern";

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
        expect(routePatternOf(router, `/agents/cnv_checkout_stripe`)).toBe(`/agents/:id`);
        expect(routePatternOf(router, `/ext/pipelines/acme-shop`)).toBe(`/ext/:ext/:key?`);
        expect(routePatternOf(router, `/invite/tok_secret`)).toBe(`/invite/:token`);
        expect(routePatternOf(router, `/floating/chat`)).toBe(`/floating/:panel`);
        // The catch-all matches whatever else is asked.
        expect(routePatternOf(router, `/nowhere/at/all`)).toBe(`/:pathMatch*`);
    });

    it(`keeps a param's value only where the product's own words name it`, () => {
        const router = routerAt();
        const words = { ext: (value: string) => value === `automations`, tab: (value: string) => value === `guardrails`, id: () => true };
        expect(routePatternOf(router, `/ext/automations`, words)).toBe(`/ext/automations/:key?`);
        expect(routePatternOf(router, `/ext/automations/acme-shop`, words)).toBe(`/ext/automations/:key?`);
        expect(routePatternOf(router, `/ext/client-portal`, words)).toBe(`/ext/:ext/:key?`);
        expect(routePatternOf(router, `/settings/guardrails`, words)).toBe(`/settings/guardrails`);
        expect(routePatternOf(router, `/settings/acme`, words)).toBe(`/settings/:tab?`);
        expect(routePatternOf(router, `/settings`, words)).toBe(`/settings/:tab?`);
        // A repeated param is never one word, whatever the words say.
        expect(routePatternOf(router, `/workspace/approvals`, { path: () => true })).toBe(`/workspace/:path*`);
        expect(routePatternOf(router, `/agents/cnv_1`, words)).toBe(`/agents/cnv_1`);
    });

    it(`cuts the router's base off before matching, and leaves a path that only starts like it`, () => {
        const router = routerAt(`/demo`);
        expect(routePatternOf(router, `/demo/workspace/web/src/a.ts`)).toBe(`/workspace/:path*`);
        expect(routePatternOf(router, `/demo`)).toBe(`/`);
        expect(routePatternOf(router, `/demonstration/agents/x`)).toBe(`/:pathMatch*`);
    });
});

// The words analytics may keep are the product's own and nothing an owner named: a first-party view, a built-in section,
// a rail tile, a command.
it(`knows the product's own words, and keeps an owner's out`, () => {
    const route = productRouteWords();
    expect([`automations`, `run`, `documentation`, `saldeo`].map((value) => route[`ext`]?.(value))).toEqual([true, true, true, false]);
    // `logs` is a page an extension of ours adds to the sandbox's settings.
    expect([`guardrails`, `profile`, `logs`, `acme`].map((value) => route[`tab`]?.(value))).toEqual([true, true, true, false]);

    const words = productWords();
    expect([`agents`, `documentation`, `saldeo`].map((id) => tileWord(id, words))).toEqual([`agents`, `documentation`, `extension`]);
    expect(commandWord(`builtin`, `terminal.toggle`, words)).toBe(`terminal.toggle`);
    expect(commandWord(`intentic.documentation`, `documentation.generate`, words)).toBe(`documentation.generate`);
    expect(commandWord(`intentic.example`, `example.reload`, words)).toBe(`extension`);
    expect(commandWord(`builtin`, `view.sandbox.acme`, words)).toBe(`view.sandbox`);
    expect(commandWord(`builtin`, `view.acme-client-portal`, words)).toBe(`view.extension`);
    expect(commandWord(`builtin`, `project.focus.acme-shop`, words)).toBe(`project.focus`);
});
