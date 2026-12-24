// jsdom: mounts the card and reads what it says to each reader.
import "@intentic/testing/dom";
import type { HostedHoursMeter, HostedPlanState, SandboxSummary } from "@intentic/api-contract";
import { FREE_TIER, hostedTier } from "@intentic/constants";
import { nextTick, ref } from "vue";
import * as vueRouterOriginal from "vue-router";
import { hostedLane, hostedMachine, hostedPlanState, spentHours } from "../../../testing/hostedPlan";
import { RouterLinkStub } from "../../../testing/routerLinkStub";
import { mounting } from "../../../testing/mounting";

const draw = mounting();

// Pins the one answer this card owes on a sandbox's Usage tab: whether its awake time costs hours. A sandbox on its
// owner's own computer is told it never does, whatever the account's hosted hours say; a hosted one's owner sees its plan
// (SandboxPlanCard.vue): the hours that plan gives it and when they come back; a guest is told whose hours they are; and a
// platform that hosts nothing gets no card at all.

const active = ref<Partial<SandboxSummary> | undefined>(undefined);
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ active }) }));
const hostedPlan = ref<HostedPlanState | undefined>(undefined);
const planOffered = ref(true);
jest.doMock(`../../../models/hosted-plan/useHostedPlan`, () => ({
    useHostedPlan: () => ({ state: hostedPlan, offered: planOffered, changePlan: jest.fn() }),
}));
// The change dialog is its own surface (Stripe, the platform's writes); here only the card that opens it is read.
jest.doMock(`../../settings/hosted-plan/PlanDialog.vue`, () => ({ default: { name: `PlanDialog`, render: () => null } }));
// SAFETY: the card's one link passes a string `to`, which the stub renders as the anchor RouterLink would; vue-router's
// own type describes the whole component API, which no stub can claim to be.
jest.doMock(`vue-router`, () => ({ ...vueRouterOriginal, RouterLink: RouterLinkStub as never }));

const { default: SandboxHoursCard } = await import("./SandboxHoursCard.vue");

const STANDARD = hostedTier(`standard`);

// An account holding one hosted machine, `box`, that spends `hours`; a comped account's free hours count against no
// limit either.
const holding = (hours: HostedHoursMeter, tier: string = FREE_TIER.id, comped = false): HostedPlanState =>
    hostedPlanState(hostedLane([hostedMachine(`box`, hours, tier)], comped ? spentHours(0, null) : spentHours(0)), comped);

const HOSTED = { region: `arn`, warm: true };

const mount = (): HTMLElement => {
    return draw(SandboxHoursCard);
};

afterEach(() => {
    active.value = undefined;
    hostedPlan.value = undefined;
    planOffered.value = true;
});

it(`tells a sandbox on its owner's computer that it is never metered, whatever the account's hosted hours say`, async () => {
    active.value = { id: `local`, tier: `owner`, hosted: null };
    hostedPlan.value = holding(spentHours(2_280));
    const root = mount();
    await nextTick();
    expect(root.textContent).toContain(`Runs on your own computer`);
    expect(root.textContent).toContain(`never metered`);
    expect(root.textContent).not.toContain(`left this month`);
});

it(`tells a guest whose hours a hosted sandbox spends, and shows them none of the owner's figures`, async () => {
    active.value = { id: `theirs`, tier: `maintainer`, hosted: HOSTED };
    hostedPlan.value = holding(spentHours(1_680));
    const root = mount();
    await nextTick();
    expect(root.textContent).toContain(`counted on the owner's account`);
    expect(root.textContent).not.toContain(`left this month`);
});

// `offered` false with a plan state in hand is the Android app, which may not sell a plan nor lead to one.
it(`says a sandbox's plan and hours where none can be bought, with no press and no way to Billing`, async () => {
    active.value = { id: `box`, tier: `owner`, hosted: HOSTED };
    planOffered.value = false;
    // Free nearly spent and out of memory: where a browser puts the next plan up, bright, with its price.
    const pinched = holding(spentHours(2_280));
    hostedPlan.value = { ...pinched, hosted: hostedLane([{ ...hostedMachine(`box`, spentHours(2_280)), oomsThisWeek: 2 }]) };
    const root = mount();
    await nextTick();
    expect(root.textContent).toContain(`2h of 40h left this month`);
    expect(root.textContent).toContain(`Ran out of memory 2 times this week`);
    expect(root.textContent).not.toContain(STANDARD.name);
    expect(root.querySelectorAll(`a, button`)).toHaveLength(0);
});
