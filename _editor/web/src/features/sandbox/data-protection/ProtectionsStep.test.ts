// Who applies the public-office preset: the owner and Full access tick and apply, and anybody else who reaches the page
// reads the same ticks with nothing to press and one quiet line saying who applies them.
import "@intentic/testing/dom";
import type { ComplianceReport, Measure, PresetItem } from "@intentic/sandbox-contract/schemas/compliance";
import PrimeVue from "primevue/config";
import { computed, nextTick, ref } from "vue";
import * as vueRouterOriginal from "vue-router";
import { GUARDRAILS_MODEL } from "../../../models/sandbox/guardrails/useGuardrails";
import { guardrailsFake } from "../../../testing/guardrailsFake";
import { RouterLinkStub } from "../../../testing/routerLinkStub";
import { mounting } from "../../../testing/mounting";
import { provided } from "../../../testing/inSetup";

const draw = mounting();

const mayApply = ref(true);
jest.doMock(`../../../client/sandbox/access/useAccess`, () => ({
    useAccess: () => ({ known: ref(true), can: (route: string) => route === `compliance.applyPreset` && mayApply.value }),
}));

const measure = (id: Measure[`id`], status: Measure[`status`]): Measure => ({ id, category: `minimisation`, status, facts: {}, preset: true });
const item = (id: string, group: PresetItem[`group`]): PresetItem => ({
    id,
    group,
    current: 30,
    proposed: 7,
    changes: true,
    available: true,
    owner: false,
});
const report = ref<ComplianceReport | undefined>({ generatedAt: `2026-10-29T09:00:00Z`, flows: [], measures: [measure(`retention`, `off`)] });
const items = ref<readonly PresetItem[] | undefined>([item(`retention.cacheDays`, `retention`)]);
jest.doMock(`./useCompliance`, () => ({
    useComplianceReport: () => ({ report, isLoading: computed(() => false) }),
    usePreset: () => ({ items, error: ref(undefined), isLoading: computed(() => false), apply: { isPending: ref(false), mutateAsync: jest.fn() } }),
}));
// SAFETY: the stub renders the one prop the step passes (`to`), which is all a RouterLink is asked for here.
jest.doMock(`vue-router`, () => ({ ...vueRouterOriginal, RouterLink: RouterLinkStub as never }));

const { default: ProtectionsStep } = await import("./ProtectionsStep.vue");

const guardrails = guardrailsFake({ posture: `secure` });
const mount = async (): Promise<HTMLElement> => {
    const element = draw(ProtectionsStep, {}, { plugins: [(app) => app.use(PrimeVue)], provides: [provided(GUARDRAILS_MODEL, guardrails.model())] });
    await nextTick();
    return element;
};

const applyButton = (element: HTMLElement): HTMLButtonElement | undefined =>
    [...element.querySelectorAll<HTMLButtonElement>(`button`)].find((button) => button.textContent?.includes(`Apply 1 setting`));
const tick = (element: HTMLElement): HTMLInputElement | null => element.querySelector<HTMLInputElement>(`#preset-retention\\.cacheDays`);

beforeEach(() => {
    mayApply.value = true;
    guardrails.document.value = { ...guardrails.document.value, posture: `secure` };
});
it(`shows anybody else the same ticks with nothing to press, and says who applies them`, async () => {
    mayApply.value = false;
    const element = await mount();
    expect(applyButton(element)?.disabled).toBe(true);
    expect(tick(element)?.disabled).toBe(true);
    expect(element.textContent).toContain(`Only the owner or someone with Full access can apply these.`);
});

it(`recommends nothing under Comfort: the same preset is there unticked, with nothing to apply until a box is`, async () => {
    guardrails.document.value = { ...guardrails.document.value, posture: `comfort` };
    const element = await mount();
    expect(element.textContent).not.toContain(`Recommended`);
    expect(element.textContent).toContain(`Stricter settings`);
    expect(tick(element)?.checked).toBe(false);
    expect(applyButton(element)).toBeUndefined();
    tick(element)?.click();
    await nextTick();
    expect(applyButton(element)?.disabled).toBe(false);
});
