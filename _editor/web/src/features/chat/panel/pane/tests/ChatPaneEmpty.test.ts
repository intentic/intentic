// What an empty chat says: which AI plan to run on while nothing is connected, a first task while nothing ever ran, and one
// quiet line on any other sandbox.
import "@intentic/testing/dom";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { computed, nextTick, ref, shallowRef } from "vue";
import * as vueRouterOriginal from "vue-router";
import { provided } from "../../../../../testing/inSetup";
import { mounting } from "../../../../../testing/mounting";
import { RouterLinkStub } from "../../../../../testing/routerLinkStub";

jest.doMock(`vue-router`, () => ({ ...vueRouterOriginal, RouterLink: RouterLinkStub as never }));
const tier = ref<MemberTier>(`owner`);
const ownAccounts = ref(false);
jest.doMock(`../../../../../client/sandbox/access/useAccess`, () => ({
    useAccess: () => ({ tier: computed(() => tier.value), holds: (right: string) => right === `ownAccounts` && ownAccounts.value }),
}));

const track = jest.fn();
jest.doMock(`../../../../../app/analytics`, () => ({ track, replaySessionId: () => undefined, noteTurnCompleted: jest.fn() }));

const { endpointsLoaded } = await import("../../../../../models/providers/providerCatalog");
const { accountsLoaded, providerAccounts } = await import("../../../../../models/providers/providerAccounts");
const { buildIdeas, buildPrompt } = await import("../../../../../models/starters/buildIdeas");
const { holdStarters } = await import("../../../../../models/starters/starters");
const { queryClient } = await import("../../../../../lib/queryPersistence");
const { progress } = await import("../../../../tour/steps");
const { publishTour } = await import("../../../../tour/tourState");
const { default: ChatPaneEmpty } = await import("../ChatPaneEmpty.vue");
const { PLANS_OFFERED } = await import("../../../accounts/accountNudge");
const { activeSandboxId } = await import("../../../../../app/storage/activeSandbox");
const { adoptSandboxMode } = await import("../../../../../app/useAudience");

const plansOffered = ref(false);
const onCompose = jest.fn();
const mount = mounting();
const empty = () => {
    const element = mount(
        ChatPaneEmpty,
        { unset: false, providerName: `Claude`, onCompose },
        { provides: [provided(PLANS_OFFERED, plansOffered)], plugins: [(app) => app.use(VueQueryPlugin, { queryClient })] },
    );
    return {
        element,
        plans: () => [...element.querySelectorAll<HTMLAnchorElement>(`[data-first-plan]`)].map((plan) => plan.getAttribute(`href`)),
        task: () => element.querySelector<HTMLButtonElement>(`[data-first-tasks] button`),
    };
};
const connectClaude = (): void => {
    providerAccounts.value = { claude: [{ id: `acct`, label: `me@example.com`, connectedAt: 1 }] };
};
// The checklist's own reading of the sandbox: an agent has run here, none ever did, or nobody has heard yet.
const agentRan = (agent: boolean | undefined): void =>
    publishTour({
        moment: ref(undefined),
        progress: shallowRef(progress({ models: true, agent, land: false, work: false }, { hidden: false, skipped: [] })),
        run: () => {},
    });

beforeEach(() => {
    activeSandboxId.value = `sb-1`;
    accountsLoaded.value = true;
    endpointsLoaded.value = true;
    providerAccounts.value = {};
    agentRan(undefined);
    tier.value = `owner`;
    ownAccounts.value = false;
});

it(`asks which AI plan the reader has, each a press into its own sign-in, once both reads land and until one connects`, async () => {
    endpointsLoaded.value = false;
    const { plans } = empty();
    expect(plans()).toEqual([]);
    endpointsLoaded.value = true;
    await nextTick();
    expect(plans()[0]).toBe(`/s/sb-1/settings/models?provider=claude`);
    // The strip over the composer asks the same thing, so it is told to stand down for as long as these are up.
    expect(plansOffered.value).toBe(true);
    connectClaude();
    await nextTick();
    expect([plans(), plansOffered.value]).toEqual([[], false]);
});

// The free way was one small word beside one of four plans, and 10 of 19 recorded newcomers left without a press (2026-12-31).
it(`offers the ways in that cost nothing under a line of their own, and counts the choice shown and taken`, async () => {
    track.mockClear();
    const { element } = empty();
    await nextTick();
    const free = element.querySelector(`[role="group"][aria-labelledby]`);
    expect(free?.textContent).toContain(`No plan? Start free with`);
    const offered = [...(free?.querySelectorAll<HTMLAnchorElement>(`[data-first-plan]`) ?? [])];
    expect(offered.map((plan) => plan.dataset[`firstPlan`])).toEqual([`devin`, `gemini`]);
    offered[0]!.click();
    expect(track.mock.calls).toEqual([
        [`plan_choice_shown`, {}],
        [`plan_choice_taken`, { plan: `devin` }],
    ]);
});

it(`says what a plan is for to a reader of plain words`, async () => {
    adoptSandboxMode(`hands-off`);
    const { element } = empty();
    await nextTick();
    expect(element.textContent).toContain(`Choose an AI plan`);
    adoptSandboxMode(`hands-on`);
});

it(`asks only someone who may connect one: Full access, or a member given AI accounts of their own`, async () => {
    tier.value = `collaborator`;
    const { plans } = empty();
    expect(plans()).toEqual([]);
    ownAccounts.value = true;
    await nextTick();
    expect(plans()).not.toEqual([]);
});

it(`offers a first task where nothing ever ran, which fills the composer, unless the board beside it does`, async () => {
    connectClaude();
    agentRan(false);
    const release = holdStarters();
    const { task } = empty();
    expect(task()).toBeNull();
    release();
    await nextTick();
    task()!.click();
    expect(onCompose.mock.calls).toEqual([[buildPrompt(buildIdeas()[0]!.idea)]]);
    for (const ran of [true, undefined]) {
        agentRan(ran);
        expect(empty().task()).toBeNull();
    }
});
