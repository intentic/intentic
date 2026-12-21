// What an empty chat says: which AI plan to run on while nothing is connected, a first task while nothing ever ran, and one
// quiet line on any other sandbox.
import "@intentic/testing/dom";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { type App, computed, createApp, h, nextTick, ref, shallowRef } from "vue";
import * as vueRouterOriginal from "vue-router";
import { RouterLinkStub } from "../../../../../testing/routerLinkStub";

jest.doMock(`vue-router`, () => ({
    ...vueRouterOriginal,
    RouterLink: RouterLinkStub as never,
}));
const tier = ref<MemberTier>(`owner`);
const ownAccounts = ref(false);
// allow(editor-module-mock): the reader's tier is the platform's list and the daemon's answer, read once per page with no seam to hand it; what this suite is about is what each tier is asked
jest.doMock(`../../../../../client/sandbox/access/useAccess`, () => ({
    useAccess: () => ({ tier: computed(() => tier.value), holds: (right: string) => right === `ownAccounts` && ownAccounts.value }),
}));

const { endpointProviders, endpointsLoaded } = await import("../../../../../models/providers/providerCatalog");
const { accountsLoaded, providerAccounts } = await import("../../../../../models/providers/providerAccounts");
const { buildIdeas, buildPrompt } = await import("../../../../../models/starters/buildIdeas");
const { holdStarters } = await import("../../../../../models/starters/starters");
const { queryClient } = await import("../../../../../lib/queryPersistence");
const { progress } = await import("../../../../tour/steps");
const { publishTour } = await import("../../../../tour/tourState");
const { default: ChatPaneEmpty } = await import("../ChatPaneEmpty.vue");
const { PLANS_OFFERED } = await import("../../../accounts/accountNudge");
const { activeSandboxId } = await import("../../../../../app/storage/activeSandbox");
const noAccounts = providerAccounts.value;

const plansOffered = ref(false);
const composed: string[] = [];
let app: App | undefined;
const mount = (): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp({ render: () => h(ChatPaneEmpty, { unset: false, providerName: `Claude`, onCompose: (prompt: string) => composed.push(prompt) }) });
    app.provide(PLANS_OFFERED, plansOffered);
    app.use(VueQueryPlugin, { queryClient });
    app.mount(element);
    return element;
};
const plans = (element: HTMLElement): HTMLElement | null => element.querySelector(`[data-first-plans]`);
const tasks = (element: HTMLElement): HTMLElement | null => element.querySelector(`[data-first-tasks]`);
const connectClaude = (): void => {
    providerAccounts.value = { ...noAccounts, claude: [{ id: `acct`, label: `me@example.com` }] } as never;
};
// The checklist's own reading of the sandbox: an agent has run here, none ever did, or nobody has heard yet.
const agentRan = (agent: boolean | undefined): void => {
    const read = progress({ models: true, agent, land: false, work: false }, { hidden: false, skipped: [] });
    publishTour({ moment: ref(undefined), progress: shallowRef(read), run: () => {} });
};

beforeEach(() => {
    // The sandbox a link is made in while no route names one (lib/routes/links.ts `here`).
    activeSandboxId.value = `sb-1`;
    accountsLoaded.value = true;
    endpointsLoaded.value = true;
    endpointProviders.value = [];
    providerAccounts.value = noAccounts;
    agentRan(undefined);
    tier.value = `owner`;
    ownAccounts.value = false;
    composed.length = 0;
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

it(`asks which AI plan the reader has while nothing is connected, each a press into its own sign-in`, async () => {
    const element = mount();
    const offered = [...element.querySelectorAll<HTMLAnchorElement>(`[data-first-plan]`)];

    expect(offered.map((plan) => plan.dataset[`firstPlan`])).toEqual([`claude`, `codex`, `gemini`, `grok`]);
    expect(offered[0]?.getAttribute(`href`)).toBe(`/s/sb-1/settings/models?provider=claude`);
    expect(element.querySelector(`[data-first-plan-other]`)?.getAttribute(`href`)).toBe(`/s/sb-1/settings/models`);
    // The strip over the composer asks the same thing, so it is told to stand down for as long as these are up.
    expect(plansOffered.value).toBe(true);

    connectClaude();
    await nextTick();
    expect(plans(element)).toBeNull();
    expect(plansOffered.value).toBe(false);
});

it(`asks nothing until both reads have landed`, async () => {
    endpointsLoaded.value = false;
    const element = mount();
    expect(plans(element)).toBeNull();

    endpointsLoaded.value = true;
    await nextTick();
    expect(plans(element)).not.toBeNull();
});

it(`asks only someone who may connect one: Full access, or a member given AI accounts of their own`, async () => {
    tier.value = `collaborator`;
    const element = mount();
    expect(plans(element)).toBeNull();

    ownAccounts.value = true;
    await nextTick();
    expect(plans(element)).not.toBeNull();
});

it(`offers a first task once something can run and nothing ever has, which fills the composer`, () => {
    connectClaude();
    agentRan(false);
    const element = mount();

    element.querySelector<HTMLButtonElement>(`[data-first-tasks] button`)?.click();
    expect(composed).toEqual([buildPrompt(buildIdeas()[0]!.idea)]);
});

it(`leaves the tasks to the board's first slot while one is beside the chat`, async () => {
    connectClaude();
    agentRan(false);
    const release = holdStarters();
    const element = mount();
    expect(tasks(element)).toBeNull();

    release();
    await nextTick();
    expect(tasks(element)).not.toBeNull();
});

it(`says one quiet line on a sandbox that has run something, or whose history is still being read`, () => {
    connectClaude();
    for (const ran of [true, undefined]) {
        agentRan(ran);
        const element = mount();
        expect(element.textContent?.trim()).toBe(`Start a conversation with Claude.`);
        app?.unmount();
        element.remove();
    }
});
