import { providerHas } from "@intentic/sandbox-contract/models/providers/provider-traits";
import type { AgentHarness, AgentProvider, ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { capabilitiesOf, effortWithoutThinking, endpointIdOf, fastAllowed, loopLabel, sendableThinking } from "@intentic/sandbox-contract/models/agent-catalog";
import { pinnedAccount } from "@intentic/sandbox-contract/models/model-pins";
import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import { type DirectOnlySetting, directOnlySettings } from "@intentic/sandbox-contract/schemas/endpoint-reasoning";
import { computed, type Ref } from "vue";
import { t } from "@intentic/ui/i18n";
import { alwaysThinks, clampEffort, effortLabelOf, effortsFor, ownsReasoning, reasoningOf, thinkingInForce } from "./effortScale";
import { providerModels } from "./providerCatalog";
import { offeredLoops, selectedLoop } from "./offeredLoops";

/* HOW THE MODEL ITSELF IS RUN — the tier it thinks at, whether it reasons first, whether the work is bought at the faster rate. */

// What a chip or a rung hands back. One field per press, and every one of them concrete: nothing in these
// pickers can express "unset", so nothing here has to be able to spell it.
export interface RunSettingsPatch {
    readonly effort?: string;
    readonly thinking?: boolean;
    readonly fast?: boolean;
}

/* THE STATE EVERY SELECTION OPENS AT. */
export const DEFAULT_EFFORT = `xhigh`;
// Claude reasons unless told not to, so ON is what a turn carrying no thinking field actually does.
export const DEFAULT_THINKING = true;

// Extended thinking is a Claude knob; nothing else publishes one to turn off.
const thinkingOfferedFor = (provider: AgentProvider): boolean => providerHas(provider, `thinkingToggle`);

const badgesFor = (provider: AgentProvider, modelId: string | undefined) =>
    (providerModels.value[provider] ?? []).find((option) => option.value === modelId)?.badges;

// Whether a pin names an effort: where the runtime takes one, but never for an agent that owns its reasoning settings.
const pinsEffort = (provider: AgentProvider, harness: AgentHarness): boolean =>
    capabilitiesOf(provider, harness).effort && !ownsReasoning(provider, harness);

// Defaults for a stored pin: only knobs the provider and harness would honor on a turn.
export const defaultPinRunSettings = (
    provider: AgentProvider,
    harness: AgentHarness,
): Partial<Pick<ModelPin, `effort` | `thinking` | `fast`>> => ({
    ...(pinsEffort(provider, harness) ? { effort: DEFAULT_EFFORT } : {}),
    ...(thinkingOfferedFor(provider) ? { thinking: DEFAULT_THINKING } : {}),
});

// Cross-provider re-point: carry only knobs the new provider can run.
export const carryPinKnobs = (
    from: ModelPin | undefined,
    provider: AgentProvider,
    harness: AgentHarness,
): Partial<ModelPin> => {
    if (from === undefined) {
        return {};
    }
    return {
        ...(pinsEffort(provider, harness) && from.effort !== undefined && from.effort !== `` ? { effort: from.effort } : {}),
        ...(thinkingOfferedFor(provider) && from.thinking !== undefined ? { thinking: from.thinking } : {}),
    };
};

// Drops stored knobs a runtime ignores so pins and summaries cannot lie about what will run. The account an entry names
// is no knob and is kept: which account pays is the entry's own say, as its model is, and as following its line is.
export const honoredPinKnobs = (pin: ModelPin): ModelPin => {
    const harness = pin.harness ?? `native`;
    const capabilities = capabilitiesOf(pin.provider, harness);
    const badges = badgesFor(pin.provider, pin.model);
    const account = pinnedAccount(pin);
    const honored: ModelPin = {
        provider: pin.provider,
        model: pin.model,
        ...(pin.latest === true ? { latest: true } : {}),
        ...(pin.harness !== undefined ? { harness: pin.harness } : {}),
        ...(pinsEffort(pin.provider, harness) && pin.effort !== undefined && pin.effort !== `` ? { effort: pin.effort } : {}),
        ...(thinkingOfferedFor(pin.provider) && pin.thinking !== undefined ? { thinking: thinkingInForce(pin.provider, pin.model, pin.effort, pin.thinking) } : {}),
        ...(pin.fast === true && fastAllowed(capabilities, pin.provider, badges) ? { fast: true } : {}),
    };
    return account === undefined ? honored : { ...honored, account };
};

// One-line summary beside a pin row; omits knobs the run would not read. Effort is always named where the model takes
// one: a pin storing none (a preset's, one written before pins carried knobs) runs at the model's own default, and a
// row saying nothing about it read as "no effort" rather than "whatever the model defaults to".
// A pin's loop, named only where it isn't the provider's default, as the composer pill names it.
const pinLoopWord = (pin: ModelPin): readonly string[] => {
    const offered = offeredLoops(pin.provider);
    const loop = selectedLoop(offered, pin.harness ?? `native`);
    return loop === offered[0] ? [] : [loopLabel(pin.provider, loop)];
};

export const pinKnobSummary = (pin: ModelPin): string | undefined => {
    const honored = honoredPinKnobs(pin);
    const takesEffort =
        capabilitiesOf(honored.provider, honored.harness ?? `native`).effort && effortsFor(honored.provider, honored.model, honored.harness).length > 0;
    const effort =
        effortLabelOf(honored.effort, honored.provider, honored.model, honored.harness) ??
        (takesEffort ? t(`chat.pickerRunSettings.defaultEffort`) : undefined);
    return (
        [
            ...(effort === undefined ? [] : [effort]),
            ...(honored.thinking === undefined
                ? []
                : [honored.thinking ? t(`chat.pickerRunSettings.thinking`) : t(`chat.pickerRunSettings.noThinking`)]),
            ...(honored.fast === true ? [t(`chat.pickerRunSettings.fast`)] : []),
            ...pinLoopWord(honored),
        ].join(` · `) || undefined
    );
};

// The words for each setting only a loop speaking straight to an endpoint carries (endpoint-reasoning.ts).
const DIRECT_ONLY_WORDS = {
    thinking: () => t(`chat.pickerRunSettings.directThinking`),
    budgetTokens: () => t(`chat.pickerRunSettings.directBudget`),
    templateArgs: () => t(`chat.pickerRunSettings.directTemplateArgs`),
} as const satisfies Record<DirectOnlySetting, () => string>;

/* WHAT AN ENDPOINT'S REASONING FIELD DECLARES THAT THIS LOOP DROPS: its thinking switch, token budget and template arguments
   reach the model only on OpenCode, which speaks to the endpoint directly; every other loop reaches it through a request
   with no place for them. Undefined on OpenCode, off an endpoint, and for a model whose profile declares none of them. */
const directOnlyHintFor = (provider: AgentProvider, model: string | undefined, runtime: AgentCapabilities["runtime"]): string | undefined => {
    const endpoint = endpointIdOf(provider);
    if (endpoint === undefined || runtime === `opencode`) {
        return undefined;
    }
    const settings = directOnlySettings(reasoningOf(provider, model));
    return settings.length === 0
        ? undefined
        : t(`chat.pickerRunSettings.directOnly`, { endpoint, settings: settings.map((setting) => DIRECT_ONLY_WORDS[setting]()).join(`, `) });
};

/* READING a selection whose fields may still be absent — one made by a route, an extension or an older build, none of which came through a picker. */
export const runSettingsOf = (settings: {
    readonly effort?: string | undefined;
    readonly thinking?: boolean | undefined;
    readonly fast?: boolean | undefined;
}): { effort: string; thinking: boolean; fast: boolean } => ({
    effort: settings.effort === undefined || settings.effort === `` ? DEFAULT_EFFORT : settings.effort,
    thinking: settings.thinking !== false,
    fast: settings.fast === true,
});

export const usePickerRunSettings = (
    provider: Ref<AgentProvider>,
    model: Ref<string | undefined>,
    harness: Ref<AgentHarness>,
    // The selection's own values, which a picker resolves through `runSettingsOf` rather than reading raw: what
    // it draws is always a state, never the absence of one.
    thinking: Ref<boolean | undefined>,
    effort: Ref<string | undefined>,
/* THE COMPONENT'S `effortRow` SWITCH, repeated here because `hasContent` would otherwise lie to the one caller that uses it. */
    effortRow = true,
) => {
    const capabilities = computed(() => capabilitiesOf(provider.value, harness.value));

    // A runtime that owns its own reasoning settings (ACP, OpenCode) publishes no scale and draws no row.
    const efforts = computed(() => (capabilities.value.effort ? effortsFor(provider.value, model.value, harness.value) : []));

    // What the endpoint's Reasoning field declares that this loop cannot carry; undefined where nothing is lost.
    const directOnlyHint = computed(() => directOnlyHintFor(provider.value, model.value, capabilities.value.runtime));

/* CLAMPED FOR DISPLAY, NEVER WRITTEN BACK (effortScale.ts's own rule). */
    const level = computed(() => clampEffort(runSettingsOf({ effort: effort.value }).effort, provider.value, model.value, harness.value));

    // Whether the selection reasons before it answers, as the switch draws it: at the top tier it does, whatever is stored.
    const thinkingOn = computed(() => thinkingInForce(provider.value, model.value, level.value, thinking.value) !== false);

    // Not on a model that thinks whatever it is told: the switch would change nothing.
    const thinkingOffered = computed(() => thinkingOfferedFor(provider.value) && !alwaysThinks(provider.value, model.value));

    // What a press of either changes: the top tier and thinking are one choice, made by the one pressed last.
    const effortPicked = (picked: string): RunSettingsPatch =>
        sendableThinking(picked, thinkingOn.value) === thinkingOn.value ? { effort: picked } : { effort: picked, thinking: true };
    const thinkingPicked = (on: boolean): RunSettingsPatch => {
        const left = on ? level.value : effortWithoutThinking(level.value);
        return left === level.value ? { thinking: on } : { thinking: on, effort: left };
    };

    // Fast speed exists only where the runtime, the route AND the model's own catalog row allow it, so the
    // control appears and disappears with the model instead of sitting greyed under an explanation nobody reads.
    const fastOffered = computed(() => fastAllowed(capabilities.value, provider.value, badgesFor(provider.value, model.value)));

    // Exactly what the component will draw, row for row — see `effortRow` above for why the switch is counted.
    const effortShown = computed(() => effortRow && efforts.value.length > 0);

    const hasContent = computed(() => effortShown.value || thinkingOffered.value || fastOffered.value || directOnlyHint.value !== undefined);

    return { efforts, level, thinkingOn, thinkingOffered, effortPicked, thinkingPicked, fastOffered, directOnlyHint, hasContent };
};
