//
// THE SHELL PICKER AS A FORM: every row STAGES, and the bar at the bottom is the only thing that answers.
//
// Three claims, and they are the whole redesign. A model row no longer settles the promise — it moves the
// selection, exactly as the account and tier rows always did, so the panel has one grammar instead of two. The
// commit bar carries the caller's own verb and hands back everything staged, so configuring a run and starting
// it are one press rather than a dismissal followed by a second click. And leaving the panel any other way is a
// plain cancel: the version that answered on dismissal meant a user who dragged the effort meter and changed
// their mind had armed the tier they were backing out of.
import "@intentic/testing/dom";
import { type App, computed, createApp, defineComponent, h, nextTick } from "vue";
import { IconStub } from "@intentic/ui/testing";
import * as uiOriginal from "@intentic/ui";

/* The model list itself is the app's own panel and has its own suite. */
jest.doMock(`../ModelPicker.vue`, () => ({
    default: defineComponent({
        setup:
            (_props, { emit, slots }) =>
            () =>
                h(`div`, [
                    h(
                        `button`,
                        {
                            onClick: () =>
                                emit(`pick`, { provider: `claude`, value: `claude-opus-4-6`, label: modelLabelFor(`claude`, `claude-opus-4-6`) }),
                        },
                        `Pick model`,
                    ),
                    h(
                        `button`,
                        { onClick: () => emit(`pick`, { provider: `codex`, value: `gpt-5.6`, label: modelLabelFor(`codex`, `gpt-5.6`) }) },
                        `Pick codex`,
                    ),
                    h(`button`, { onClick: () => emit(`submit`) }, `Keyboard submit`),
                    slots[`footer`]?.(),
                    slots[`commit`]?.(),
                ]),
    }),
}));
jest.doMock(`../../accounts/PickerAccounts.vue`, () => ({
    default: defineComponent({
        setup:
            (_props, { emit }) =>
            () =>
                h(`button`, { onClick: () => emit(`selectAccount`, `second-account`) }, `Switch account`),
    }),
}));
// The meter itself is tested elsewhere; this stub checks which rungs the panel hands it and what it emits.
jest.doMock(`../../composer/EffortMeter.vue`, () => ({
    default: defineComponent({
        props: { efforts: { type: Array, default: () => [] } },
        emits: [`pick`],
        setup:
            (props, { emit }) =>
            () =>
                h(
                    `span`,
                    (props.efforts as { label: string; value: string }[]).map((option) =>
                        h(`button`, { key: option.value, onClick: () => emit(`pick`, option.value) }, option.label),
                    ),
                ),
    }),
}));
// The kit's action button is PrimeVue's underneath and wants its plugin; the commit bar only needs it to carry a
// label, a disabled state and a click.
jest.doMock(`@intentic/ui`, () => ({
    ...uiOriginal,
    Button: defineComponent({
        props: { label: String, disabled: Boolean },
        setup:
            (props, { attrs }) =>
            () =>
                h(`button`, { disabled: props.disabled, onClick: attrs[`onClick`] }, props.label),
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

const { dismissModelPick, modelRequest, requestModelPick, settleModelPick } =
    await import("../../../../models/conversations/accounts/hostModelPicker");
const { modelLabelFor, providerModels, trialStatus } = await import("../../../../models/providers/providerCatalog");
const { DEFAULT_EFFORT, DEFAULT_THINKING, defaultPinRunSettings } = await import("../../../../models/providers/pickerRunSettings");
const { default: HostPickerBody } = await import("./HostPickerBody.vue");

/* WHAT A `chooseRun` ANSWER CARRIES BESIDES THE TIER THE TEST IS ABOUT. */
const SEEDED_KNOBS = defaultPinRunSettings(`claude`, `native`);

let app: App | undefined;
const mount = (): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp({ render: () => h(HostPickerBody) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(element);
    return element;
};

// A control by the word on it: the rungs the meter offered, the thinking stops, and the commit bar's own verb.
const button = (element: HTMLElement, label: string): HTMLButtonElement | undefined =>
    [...element.querySelectorAll<HTMLButtonElement>(`button`)].find((candidate) => (candidate.getAttribute(`aria-label`) ?? candidate.textContent) === label);
// A run setting's switch, named by the words of the label it sits in.
const switchName = (input: HTMLInputElement): string => input.closest(`label`)?.querySelector(`[data-switch-name]`)?.textContent?.trim() ?? ``;
const runSwitch = (element: HTMLElement, label: string): HTMLInputElement | undefined =>
    [...element.querySelectorAll<HTMLInputElement>(`input[role="switch"]`)].find((input) => switchName(input) === label);

afterEach(() => {
    settleModelPick(undefined);
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    providerModels.value = { ...providerModels.value, claude: [] };
});

/* THE ROW SELECTS, THE BAR ANSWERS. */
it(`selects a model row without settling, and answers when the bar is pressed`, async () => {
    const anchor = document.createElement(`button`);
    const settled = jest.fn();
    const result = requestModelPick({ anchor, provider: `claude`, model: `claude-haiku-4-5`, action: `Fix with agent` });
    void result.then(settled);
    const element = mount();

    button(element, `Pick model`)!.click();
    await nextTick();
    expect(settled).not.toHaveBeenCalled();
    // Selected, not answered: the panel is now standing on the row that was clicked.
    expect(modelRequest.value?.model).toBe(`claude-opus-4-6`);

    button(element, `Fix with agent`)!.click();
    await expect(result).resolves.toEqual({ provider: `claude`, model: `claude-opus-4-6`, label: modelLabelFor(`claude`, `claude-opus-4-6`) });
});

// ⌘/Ctrl-Enter is the same press, from the search field the panel opens focused in.
it(`answers on the keyboard's submit too`, async () => {
    const anchor = document.createElement(`button`);
    const result = requestModelPick({ anchor, provider: `claude`, model: `claude-opus-4-6`, action: `Run chore` });
    const element = mount();

    button(element, `Keyboard submit`)!.click();

    await expect(result).resolves.toEqual({ provider: `claude`, model: `claude-opus-4-6`, label: modelLabelFor(`claude`, `claude-opus-4-6`) });
});

it(`carries an account switch into the answer`, async () => {
    const anchor = document.createElement(`button`);
    const result = requestModelPick({
        anchor,
        provider: `claude`,
        model: `claude-opus-4-6`,
        account: `first-account`,
        harness: `claude-code`,
        action: `Fix with agent`,
    });
    const element = mount();

    button(element, `Switch account`)!.click();
    await nextTick();
    button(element, `Fix with agent`)!.click();

    await expect(result).resolves.toEqual({
        provider: `claude`,
        model: `claude-opus-4-6`,
        label: modelLabelFor(`claude`, `claude-opus-4-6`),
        account: `second-account`,
        harness: `claude-code`,
    });
});

/* AN ACCOUNT BELONGS TO THE PROVIDER IT WAS CHOSEN UNDER. */
it(`drops the account and harness when the selection moves to another provider`, async () => {
    const anchor = document.createElement(`button`);
    const result = requestModelPick({
        anchor,
        provider: `claude`,
        model: `claude-opus-4-6`,
        account: `first-account`,
        harness: `claude-code`,
        action: `Fix with agent`,
    });
    const element = mount();

    button(element, `Pick codex`)!.click();
    await nextTick();
    button(element, `Fix with agent`)!.click();

    await expect(result).resolves.toEqual({ provider: `codex`, model: `gpt-5.6`, label: modelLabelFor(`codex`, `gpt-5.6`) });
});

/* THE TIER IS A SETTING OF THE ANSWER, not the answer: choosing a rung leaves the panel open, and the press that ends it carries the rung. */
it(`carries the tier into the answer`, async () => {
    const anchor = document.createElement(`button`);
    const settled = jest.fn();
    const result = requestModelPick({ anchor, provider: `claude`, model: `claude-opus-4-6`, chooseRun: true, action: `Fix with agent` });
    void result.then(settled);
    const element = mount();

    button(element, `X-High`)!.click();
    await nextTick();
    expect(settled).not.toHaveBeenCalled();

    button(element, `Fix with agent`)!.click();
    await expect(result).resolves.toEqual({
        provider: `claude`,
        model: `claude-opus-4-6`,
        label: modelLabelFor(`claude`, `claude-opus-4-6`),
        effort: `xhigh`,
        ...SEEDED_KNOBS,
    });
});

/* THE PANEL OPENS ON A STATE, NEVER ON AN ABSENCE. */
it(`opens a run's settings on the defaults and answers with them untouched`, async () => {
    const anchor = document.createElement(`button`);
    const result = requestModelPick({ anchor, provider: `claude`, model: `claude-opus-4-6`, chooseRun: true, action: `Fix with agent` });
    const element = mount();

    expect(modelRequest.value).toMatchObject(defaultPinRunSettings(`claude`, `native`));

    button(element, `Fix with agent`)!.click();
    await expect(result).resolves.toEqual({
        provider: `claude`,
        model: `claude-opus-4-6`,
        label: modelLabelFor(`claude`, `claude-opus-4-6`),
        ...defaultPinRunSettings(`claude`, `native`),
    });
});

// The top rung is reachable because the seed leaves thinking ON: Claude refuses `max` only beside a thinking
// flag explicitly set to false, which is now the one way that can happen.
it(`offers the model's top tier to a run whose thinking the reader never switched off`, async () => {
    providerModels.value = {
        ...providerModels.value,
        claude: [{ label: modelLabelFor(`claude`, `claude-opus-4-6`), value: `claude-opus-4-6`, efforts: [`low`, `medium`, `high`, `xhigh`, `max`] }],
    };
    const anchor = document.createElement(`button`);
    const result = requestModelPick({ anchor, provider: `claude`, model: `claude-opus-4-6`, chooseRun: true, action: `Fix with agent` });
    const element = mount();

    button(element, `Max`)!.click();
    await nextTick();
    button(element, `Fix with agent`)!.click();

    await expect(result).resolves.toEqual({
        provider: `claude`,
        model: `claude-opus-4-6`,
        label: modelLabelFor(`claude`, `claude-opus-4-6`),
        ...SEEDED_KNOBS,
        effort: `max`,
    });
});

/* AND SWITCHING THINKING OFF TAKES IT AWAY AGAIN, on the way out as well as on the meter: Claude refuses `max` beside thinking explicitly disabled. */
it(`repairs a top-tier pick when thinking is switched off under it`, async () => {
    providerModels.value = {
        ...providerModels.value,
        claude: [{ label: modelLabelFor(`claude`, `claude-opus-4-6`), value: `claude-opus-4-6`, efforts: [`low`, `medium`, `high`, `xhigh`, `max`] }],
    };
    const anchor = document.createElement(`button`);
    const result = requestModelPick({
        anchor,
        provider: `claude`,
        model: `claude-opus-4-6`,
        effort: `max`,
        chooseRun: true,
        action: `Fix with agent`,
    });
    const element = mount();

    // The switch opens on (the seed leaves thinking on), so one press is what switches it off.
    runSwitch(element, `Extended thinking`)!.click();
    await nextTick();
    button(element, `Fix with agent`)!.click();

    await expect(result).resolves.toEqual({
        provider: `claude`,
        model: `claude-opus-4-6`,
        label: modelLabelFor(`claude`, `claude-opus-4-6`),
        effort: `high`,
        thinking: false,
    });
});

// Speed is a price, so it rides the answer like the tier does.
it(`carries fast speed into the answer`, async () => {
    providerModels.value = {
        ...providerModels.value,
        claude: [{ label: modelLabelFor(`claude`, `claude-opus-4-6`), value: `claude-opus-4-6`, badges: [`fast`] }],
    };
    const anchor = document.createElement(`button`);
    const result = requestModelPick({
        anchor,
        provider: `claude`,
        model: `claude-opus-4-6`,
        harness: `claude-code`,
        chooseRun: true,
        action: `Fix with agent`,
    });
    const element = mount();

    runSwitch(element, `Fast speed`)!.click();
    await nextTick();
    button(element, `Fix with agent`)!.click();

    await expect(result).resolves.toEqual({
        provider: `claude`,
        model: `claude-opus-4-6`,
        label: modelLabelFor(`claude`, `claude-opus-4-6`),
        harness: `claude-code`,
        ...defaultPinRunSettings(`claude`, `claude-code`),
        fast: true,
    });
});

/* An unanswered run setting remains unset. */
it(`answers with all three run settings even when the caller named none and the reader pressed nothing`, async () => {
    const anchor = document.createElement(`button`);
    const result = requestModelPick({ anchor, provider: `claude`, model: `claude-opus-4-6`, chooseRun: true, action: `Fix with agent` });
    const element = mount();

    button(element, `Fix with agent`)!.click();

    const answer = (await result)!;
    expect(Object.keys(answer)).toEqual(expect.arrayContaining([`effort`, `thinking`]));
    expect([answer.effort, answer.thinking]).toEqual([DEFAULT_EFFORT, DEFAULT_THINKING]);
    expect(answer.fast).toBeUndefined();
});

/* AND THERE IS NO WAY BACK TO "THE MODEL'S OWN DEFAULT" ON SCREEN EITHER, because the panel never offers that state in the first place. */
it(`offers no way to unset a run setting once the panel has shown one`, () => {
    const anchor = document.createElement(`button`);
    void requestModelPick({
        anchor,
        provider: `claude`,
        model: `claude-opus-4-6`,
        effort: `high`,
        chooseRun: true,
        action: `Fix with agent`,
    });
    const element = mount();

    // The settings are switches, and nothing else in the panel is pressable except the list and the bar.
    expect([...element.querySelectorAll<HTMLInputElement>(`input[role="switch"]`)].map(switchName)).toEqual([`Extended thinking`]);
    expect([...element.querySelectorAll(`button`)].map((candidate) => candidate.getAttribute(`aria-label`))).not.toContain(
        `Take this model's own default effort`,
    );
});

/* LEAVING IS A CANCEL, WHOLE, and this is the behaviour that flipped. */
it(`answers with nothing when the panel is dismissed after staging`, async () => {
    const anchor = document.createElement(`button`);
    const result = requestModelPick({ anchor, provider: `claude`, model: `claude-opus-4-6`, chooseRun: true, action: `Fix with agent` });
    const element = mount();

    button(element, `X-High`)!.click();
    await nextTick();
    dismissModelPick();

    await expect(result).resolves.toBeUndefined();
});

/* THE ROWS ARE THE RUN CALLERS', not the panel's. */
it(`offers no run settings to a caller that has not said it carries them`, () => {
    const anchor = document.createElement(`button`);
    void requestModelPick({ anchor, provider: `claude`, model: `claude-opus-4-6` });
    const element = mount();

    expect([...element.querySelectorAll(`button`)].map((candidate) => candidate.textContent)).toEqual([
        `Pick model`,
        `Pick codex`,
        `Keyboard submit`,
        `Switch account`,
        // The default verb, for a caller that is storing the answer rather than spending it.
        `Use this model`,
    ]);
});

/* NOTHING CHOSEN IS A REAL STATE the panel opens in — an automation rung added past the end of its ladder arrives with a blank pair. */
it(`refuses the press until a model has been chosen`, async () => {
    const anchor = document.createElement(`button`);
    const settled = jest.fn();
    const result = requestModelPick({ anchor, provider: ``, model: ``, action: `Use this model` });
    void result.then(settled);
    const element = mount();

    const commit = button(element, `Use this model`)!;
    expect(commit.disabled).toBe(true);
    commit.click();
    await nextTick();
    expect(settled).not.toHaveBeenCalled();

    button(element, `Pick model`)!.click();
    await nextTick();
    expect(button(element, `Use this model`)!.disabled).toBe(false);
});

/* OVER AN ATTEMPT, THE BAR IS ABOUT THE ATTEMPT. */
it(`names the attempt and ends in Continue or Start over, and the answer says which`, async () => {
    const anchor = document.createElement(`button`);
    const result = requestModelPick({
        anchor,
        provider: `claude`,
        model: `claude-opus-4-6`,
        action: `Fix with agent`,
        attempt: { summary: `Attempt 1 · Opus 4.6 · stopped · 3 files on its branch`, continuable: true },
    });
    const element = mount();

    expect(button(element, `Fix with agent`)).toBeUndefined();
    expect(element.textContent).toContain(`Attempt 1 · Opus 4.6 · stopped · 3 files on its branch`);
    button(element, `Start over`)!.click();
    await expect(result).resolves.toMatchObject({ provider: `claude`, model: `claude-opus-4-6`, resume: `start-over` });
});

it(`Continue is the keyboard's press over an attempt that can be continued`, async () => {
    const anchor = document.createElement(`button`);
    const result = requestModelPick({
        anchor,
        provider: `claude`,
        model: `claude-opus-4-6`,
        attempt: { summary: `Attempt 2 · Opus 4.6 · agent failed`, continuable: true },
    });
    const element = mount();

    button(element, `Keyboard submit`)!.click();
    await expect(result).resolves.toMatchObject({ resume: `continue` });
});

// An attempt still working or parked is steered from its own chat; from here the only decision is to start over.
it(`an attempt still in play offers Start over alone, and the keyboard means that`, async () => {
    const anchor = document.createElement(`button`);
    const result = requestModelPick({
        anchor,
        provider: `claude`,
        model: `claude-opus-4-6`,
        attempt: { summary: `Attempt 1 · Opus 4.6 · agent working`, continuable: false },
    });
    const element = mount();

    expect(button(element, `Continue`)).toBeUndefined();
    expect(button(element, `Start over`)?.textContent).toBe(`Start over`);
    button(element, `Keyboard submit`)!.click();
    await expect(result).resolves.toMatchObject({ resume: `start-over` });
});

// Without an attempt the bar is the caller's, and the answer carries no verb to misread.
it(`a bar with no attempt answers without a resume verb`, async () => {
    const anchor = document.createElement(`button`);
    const result = requestModelPick({ anchor, provider: `claude`, model: `claude-opus-4-6`, action: `Run chore` });
    const element = mount();
    button(element, `Run chore`)!.click();
    const answer = await result;
    expect(answer).toMatchObject({ provider: `claude`, model: `claude-opus-4-6` });
    expect(Object.keys(answer ?? {})).not.toContain(`resume`);
});

/* THE FREE TRIAL, STAGED WHILE IT TURNS MESSAGES AWAY: "Choose another model" after a busy trial's refusal offered the same
   trial back with nothing said (session replays, 2026-11). The bar says it is busy and leads with a model of one's own. */
describe(`the free trial staged while it is busy`, () => {
    const TRIAL = { available: true, allowance: 50, used: 2, remaining: 48 } as const;
    afterEach(() => {
        trialStatus.value = { available: false, allowance: 0, used: 0, remaining: 0, health: `unknown` };
    });

    it(`says the trial is busy and when it may answer, and offers Connect a model before the trial's own press`, async () => {
        const retryAt = Date.now() + 5 * 60_000;
        trialStatus.value = { ...TRIAL, health: `unavailable`, retryAt: new Date(retryAt).toISOString() };
        const anchor = document.createElement(`button`);
        const result = requestModelPick({ anchor, provider: `endpoint/free-trial`, model: `auto`, action: `Use this model` });
        const element = mount();
        await nextTick();

        expect(element.querySelector(`[role="status"]`)?.textContent).toMatch(
            /^The free trial is busy right now and may answer again \d\d:\d\d (today|tomorrow)\. A model of your own skips the wait\.$/u,
        );
        const presses = [...element.querySelectorAll<HTMLButtonElement>(`button`)].map((press) => press.textContent);
        expect(presses.slice(presses.indexOf(`Connect a model`))).toEqual([`Connect a model`, `Use this model`]);
        // Still the reader's to pick: the trial's own press answers as it always did.
        button(element, `Use this model`)!.click();
        await expect(result).resolves.toMatchObject({ provider: `endpoint/free-trial`, model: `auto` });
    });

    it(`says nothing of it while the trial answers, nor for another model`, async () => {
        trialStatus.value = { ...TRIAL, health: `healthy` };
        const anchor = document.createElement(`button`);
        void requestModelPick({ anchor, provider: `endpoint/free-trial`, model: `auto`, action: `Use this model` });
        const element = mount();
        await nextTick();
        expect(button(element, `Connect a model`)).toBeUndefined();

        trialStatus.value = { ...TRIAL, health: `unavailable` };
        button(element, `Pick model`)!.click();
        await nextTick();
        expect(button(element, `Connect a model`)).toBeUndefined();
    });
});
