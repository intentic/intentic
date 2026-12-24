import "@intentic/testing/dom";
import { IconStub } from "@intentic/ui/testing";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { type App, createApp, h, nextTick } from "vue";
import * as vueRouterOriginal from "vue-router";
import { HOSTED_PLAN } from "../../../lib/queryKeys";
import { queryClient } from "../../../lib/queryPersistence";
import { hostedLane, hostedPlanState } from "../../../testing/hostedPlan";
import { inSetup } from "../../../testing/inSetup";
import { RouterLinkStub } from "../../../testing/routerLinkStub";

// SETUP IN THE ANDROID APP, WHICH MAY NOT SELL A PLAN (nativeApp.ts `sellsPlans`). The page is the app's from its first
// read, as the app's WebView loads it, so the flag is set before anything here is imported.
sessionStorage.setItem(`intentic.embed`, `native`);
// SAFETY: the note's links pass a string `to`, which the stub renders as the anchor RouterLink would.
jest.doMock(`vue-router`, () => ({ ...vueRouterOriginal, RouterLink: RouterLinkStub as never, useRoute: () => ({ fullPath: `/start`, query: {} }) }));

const { default: SetupNeedsGoogle } = await import("../SetupNeedsGoogle.vue");
const { hostedWaitView } = await import("../hostedWait");
const { useHostedPlan } = await import("../../../models/hosted-plan/useHostedPlan");

let app: App | undefined;
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});
afterAll(() => {
    queryClient.clear();
    sessionStorage.clear();
});

// `offered` is what every door to a plan is drawn from: Billing's row in settings, the palette, search, each upgrade.
it(`offers no plan where the platform sells one, and still reads what the account is on`, () => {
    queryClient.setQueryData(HOSTED_PLAN.every, hostedPlanState(hostedLane()));
    const { result, stop } = inSetup(() => useHostedPlan(), { plugins: [(plain) => plain.use(VueQueryPlugin, { queryClient })] });
    expect(result.state.value?.enabled).toBe(true);
    expect(result.offered.value).toBe(false);
    stop();
});

it(`offers Google or the reader's own computer for the free machine, and nothing to buy`, async () => {
    const root = document.createElement(`div`);
    document.body.append(root);
    app = createApp({ render: () => h(SetupNeedsGoogle, { chooseMine: async () => undefined }) });
    app.component(`Icon`, IconStub);
    app.mount(root);
    await nextTick();
    expect(Array.from(root.querySelectorAll(`button`), (button) => button.textContent?.trim())).toEqual([`Link your Google account`, `Run it on your own computer`]);
    expect(root.querySelectorAll(`a`)).toHaveLength(0);
    expect(root.textContent).not.toContain(`buy`);
});

it(`says spent hours come back, without naming a bigger plan`, () => {
    const spent = hostedWaitView({
        machine: `stopped`,
        boot: null,
        refusal: null,
        announced: false,
        warm: undefined,
        waitedMs: 0,
        downForMs: 60_000,
        waking: false,
        wakeRefusal: `hours`,
    });
    expect(spent.failure?.remedy).toBe(`They come back on the 1st. On a computer of your own nothing is metered. Nothing on the machine is lost.`);
});
