import "@intentic/testing/dom";
import { computed, defineComponent, h, nextTick, type PropType } from "vue";
import { mounting } from "../../../../testing/mounting";

// The model list is the app's own panel and has its own suite; the meter's is EffortMeter's, and only its rungs matter here.
const ROWS = { "Pick model": { provider: `claude`, value: `claude-opus-4-6` }, "Pick codex": { provider: `codex`, value: `gpt-5.6` } };
jest.doMock(`../ModelPicker.vue`, () => ({
    default: defineComponent({
        emits: [`pick`, `submit`],
        setup:
            (_props, { emit, slots }) =>
            () =>
                h(`div`, [
                    ...Object.entries(ROWS).map(([label, entry]) => h(`button`, { onClick: () => emit(`pick`, entry) }, label)),
                    h(`button`, { onClick: () => emit(`submit`) }, `Keyboard submit`),
                    slots[`footer`]?.(),
                    slots[`commit`]?.(),
                ]),
    }),
}));
jest.doMock(`../../accounts/PickerAccounts.vue`, () => ({
    default: defineComponent({
        emits: [`selectAccount`],
        setup:
            (_props, { emit }) =>
            () =>
                h(`button`, { onClick: () => emit(`selectAccount`, `second-account`) }, `Switch account`),
    }),
}));
jest.doMock(`../../composer/EffortMeter.vue`, () => ({
    default: defineComponent({
        props: { efforts: { type: Array as PropType<{ label: string; value: string }[]>, required: true } },
        emits: [`pick`],
        setup:
            (props, { emit }) =>
            () =>
                h(`span`, props.efforts.map(({ label, value }) => h(`button`, { onClick: () => emit(`pick`, value) }, label))),
    }),
}));
// The account rows' composable, as the status line reads it too: nothing refused.
jest.doMock(`../../accounts/pickerAccounts`, () => ({
    usePickerAccounts: () => ({
        hasContent: computed(() => true),
        unplacedRefusal: computed(() => undefined),
        routedRows: computed(() => []),
        onKey: computed(() => false),
        choosable: computed(() => false),
    }),
}));

const { dismissModelPick, requestModelPick, settleModelPick } = await import("../../../../models/conversations/accounts/hostModelPicker");
const { modelLabelFor, providerModels } = await import("../../../../models/providers/providerCatalog");
const { defaultPinRunSettings } = await import("../../../../models/providers/pickerRunSettings");
const { default: HostPickerBody } = await import("./HostPickerBody.vue");

const mount = mounting();
const OPUS = { provider: `claude`, model: `claude-opus-4-6` };
const OPUS_ANSWER = { ...OPUS, label: modelLabelFor(`claude`, `claude-opus-4-6`) };
const catalogs = (extra: object): void => {
    providerModels.value = { ...providerModels.value, claude: [{ label: OPUS_ANSWER.label, value: OPUS.model, ...extra }] };
};

/** The panel open on a request, with what it answered: nothing until it is settled. */
const panel = (request: Partial<Parameters<typeof requestModelPick>[0]> = {}) => {
    const answers: unknown[] = [];
    const answer = requestModelPick({ anchor: document.createElement(`button`), ...OPUS, action: `Run`, ...request });
    void answer.then((choice) => answers.push(choice));
    const element = mount(HostPickerBody);
    const button = (label: string): HTMLButtonElement | undefined => [...element.querySelectorAll(`button`)].find((candidate) => candidate.textContent?.trim() === label);
    // A run setting's switch is named by the words of the label it sits in.
    const toggle = (label: string): HTMLInputElement | undefined =>
        [...element.querySelectorAll(`label`)].find((candidate) => candidate.textContent?.trim() === label)?.querySelector(`input`) ?? undefined;
    const press = async (...labels: string[]): Promise<void> => {
        for (const label of labels) {
            (button(label) ?? toggle(label))!.click();
            await nextTick();
        }
    };
    return { element, answer, answers, button, press };
};

afterEach(() => {
    settleModelPick(undefined);
    providerModels.value = { ...providerModels.value, claude: [] };
});

it(`answers only once its bar is pressed, and with nothing when it is left instead`, async () => {
    const run = panel({ model: `claude-haiku-4-5` });
    await run.press(`Pick model`);
    expect(run.answers).toEqual([]);
    await run.press(`Run`);
    expect(run.answers).toEqual([OPUS_ANSWER]);

    const left = panel({ chooseRun: true });
    await left.press(`X-High`);
    dismissModelPick();
    await expect(left.answer).resolves.toBeUndefined();
});

it(`refuses the press until a model has been chosen`, async () => {
    const { answers, button, press } = panel({ provider: ``, model: `` });
    expect(button(`Run`)!.disabled).toBe(true);
    await press(`Run`);
    expect(answers).toEqual([]);
    await press(`Pick model`, `Run`);
    expect(answers).toEqual([OPUS_ANSWER]);
});

// An account belongs to the provider it was chosen under.
it.each([
    [`Switch account`, { ...OPUS_ANSWER, account: `second-account`, harness: `claude-code` as const }],
    [`Pick codex`, { provider: `codex`, model: `gpt-5.6`, label: modelLabelFor(`codex`, `gpt-5.6`) }],
])(`keeps the account and harness only under the provider they were picked for: %s`, async (row, expected) => {
    const { answer, press } = panel({ account: `first-account`, harness: `claude-code` });
    await press(row, `Run`);
    await expect(answer).resolves.toEqual(expected);
});

const TOPS = { efforts: [`low`, `medium`, `high`, `xhigh`, `max`] };
const SEEDED = defaultPinRunSettings(`claude`, `native`);
it.each([
    [`the defaults it opened on, untouched`, {}, {}, [], SEEDED],
    [`the tier pressed`, {}, {}, [`High`], { ...SEEDED, effort: `high` }],
    // Claude refuses its top tier only beside thinking switched off.
    [`the model's top tier while thinking is on`, TOPS, {}, [`Max`], { ...SEEDED, effort: `max` }],
    [`a top tier repaired once thinking is switched off under it`, TOPS, { effort: `max` }, [`Extended thinking`], { effort: `high`, thinking: false }],
    [`fast speed`, { badges: [`fast`] }, {}, [`Fast speed`], { ...SEEDED, fast: true }],
])(`answers a run with %s`, async (_name, catalog, request, presses, settings) => {
    catalogs(catalog);
    const { answer, press } = panel({ chooseRun: true, ...request });
    await press(...presses, `Run`);
    await expect(answer).resolves.toEqual({ ...OPUS_ANSWER, ...settings });
});

it(`offers no run settings to a caller that would drop them`, () => {
    const { element, button } = panel();
    expect(button(`X-High`)).toBeUndefined();
    expect(element.querySelector(`input[role="switch"]`)).toBeNull();
});

// An attempt still working or parked is steered from its own chat: from here the only decision is to start over.
it.each([
    [`an attempt that ended`, true, `Keyboard submit`, `continue` as const],
    [`an attempt that ended`, true, `Start over`, `start-over` as const],
    [`an attempt still in play`, false, `Keyboard submit`, `start-over` as const],
])(`over %s (continuable: %s), %s answers %s`, async (_name, continuable, pressed, resume) => {
    const { answer, button, press } = panel({ attempt: { summary: `Attempt 1`, continuable } });
    expect(button(`Continue`) !== undefined).toBe(continuable);
    await press(pressed);
    await expect(answer).resolves.toEqual({ ...OPUS_ANSWER, resume });
});
