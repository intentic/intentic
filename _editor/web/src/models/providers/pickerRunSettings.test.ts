import { ref } from "vue";
import { carryPinKnobs, defaultPinRunSettings, honoredPinKnobs, pinKnobSummary, usePickerRunSettings } from "./pickerRunSettings";
import { providerModels } from "./providerCatalog";

// Google's models take only the levels their catalog row publishes (effortScale `published`), so the row these pins
// name publishes its scale; a row publishing none takes no effort, and its summary names none.
beforeEach(() => {
    providerModels.value = {
        ...providerModels.value,
        gemini: [
            { label: `Gemini 3 Flash Lite`, value: `gemini-3-flash-lite`, efforts: [`low`, `medium`, `high`, `xhigh`] },
            { label: `Gemini 3.8 Flash`, value: `gemini-3.8-flash` },
        ],
    };
});

test("defaultPinRunSettings offers effort and thinking only where the runtime honors them", () => {
    expect(defaultPinRunSettings(`claude`, `native`)).toEqual({ effort: `xhigh`, thinking: true });
    expect(defaultPinRunSettings(`codex`, `native`)).toEqual({ effort: `xhigh` });
    // OpenCode carries an effort tier as a model variant; only Claude takes a thinking switch.
    expect(defaultPinRunSettings(`gemini`, `native`)).toEqual({ effort: `xhigh` });
});

test("carryPinKnobs keeps effort across effort-capable providers, Google included, and drops what a loop cannot take", () => {
    expect(carryPinKnobs({ provider: `codex`, model: `gpt-5.6`, effort: `high` }, `claude`, `native`)).toEqual({ effort: `high` });
    expect(carryPinKnobs({ provider: `claude`, model: `claude-haiku-4-5`, effort: `high`, thinking: false }, `gemini`, `native`)).toEqual({ effort: `high` });
});

// An installed ACP agent's runtime forwards an effort a turn names (a spawn's), but the agent owns its reasoning settings
// and the picker draws it no scale: a pin naming one would set its depth where nobody can see or change it.
test("a pin on an installed ACP agent names no effort: none by default, none carried, none kept", () => {
    expect(defaultPinRunSettings(`qwen-code`, `native`)).toEqual({});
    expect(carryPinKnobs({ provider: `claude`, model: `claude-opus-5-5`, effort: `high` }, `qwen-code`, `native`)).toEqual({});
    expect(honoredPinKnobs({ provider: `qwen-code`, model: `qwen4-max`, effort: `xhigh` })).toEqual({ provider: `qwen-code`, model: `qwen4-max` });
    expect(pinKnobSummary({ provider: `qwen-code`, model: `qwen4-max`, effort: `xhigh` })).toBeUndefined();
});

test("honoredPinKnobs and pinKnobSummary omit the knob Google cannot run, and keep the one it can", () => {
    const pin = { provider: `gemini` as const, model: `gemini-3-flash-lite`, effort: `xhigh`, thinking: true };
    expect(honoredPinKnobs(pin)).toEqual({ provider: `gemini`, model: `gemini-3-flash-lite`, effort: `xhigh` });
    expect(pinKnobSummary(pin)).toBe(`X-High`);
});

// The account an entry names is no knob: whatever the runtime honours, which account pays stays the entry's say.
test("honoredPinKnobs keeps the account an entry names", () => {
    expect(honoredPinKnobs({ provider: `qwen-code`, model: `qwen4-max`, effort: `xhigh`, account: `work` })).toEqual({ provider: `qwen-code`, model: `qwen4-max`, account: `work` });
    expect(honoredPinKnobs({ provider: `codex`, model: `gpt-5.6`, account: `` })).toEqual({ provider: `codex`, model: `gpt-5.6` });
});

describe("a picker's controls for one model", () => {
    const controls = (model: string, effort: string, thinking: boolean) =>
        usePickerRunSettings(ref(`claude`), ref(model), ref(`native` as const), ref(thinking), ref(effort));

    beforeEach(() => {
        providerModels.value = {
            ...providerModels.value,
            claude: [{ label: `Opus 5.6`, value: `claude-opus-5-6`, alwaysThinks: true }, { label: `Opus 5`, value: `claude-opus-5` }],
        };
    });

    // The switch was drawn on Opus 5.6, which ignores it, and took Max off the meter of every new chat once off (2026-12-30).
    test("draws no thinking switch where the model cannot stop thinking, and the whole ladder either way", () => {
        const always = controls(`claude-opus-5-6`, `xhigh`, false);
        const either = controls(`claude-opus-5`, `xhigh`, false);
        expect([always.thinkingOffered.value, always.thinkingOn.value]).toEqual([false, true]);
        expect([either.thinkingOffered.value, either.thinkingOn.value]).toEqual([true, false]);
        expect(either.efforts.value.map((option) => option.value)).toContain(`max`);
        expect(always.efforts.value).toEqual(either.efforts.value);
    });

    test("answers a press on Max or on the switch with whatever else it moves", () => {
        const off = controls(`claude-opus-5`, `xhigh`, false);
        expect(off.effortPicked(`max`)).toEqual({ effort: `max`, thinking: true });
        expect(off.effortPicked(`low`)).toEqual({ effort: `low` });
        const max = controls(`claude-opus-5`, `max`, true);
        expect(max.effortPicked(`max`)).toEqual({ effort: `max` });
        expect(max.thinkingPicked(false)).toEqual({ thinking: false, effort: `high` });
        expect(off.thinkingPicked(true)).toEqual({ thinking: true });
    });
});
