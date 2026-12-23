import type { PresetSetup } from "@intentic/sandbox-contract/models/model-roles";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { t } from "@intentic/ui/i18n";
import { modelLabelFor } from "../../../../models/providers/providerCatalog";
import { pinKnobSummary } from "./modelPinList";

// The settings page's words for a setup. A job's words are models/jobs/jobWords.ts, shared with the Usage tab, and
// named from here as well so the page's own components read every word from one module.
export { roleBlurb, roleLabel } from "../../../../models/jobs/jobWords";

const PRESET_NAMES = {
    low: () => t(`sandbox.agentModels.presets.low`),
    medium: () => t(`sandbox.agentModels.presets.medium`),
    high: () => t(`sandbox.agentModels.presets.high`),
} as const satisfies Record<PresetSetup, () => string>;

/** A setup's name as the page says it: the owner's words if they gave any, a preset's own otherwise. */
export const setupName = (setup: { readonly preset: PresetSetup | undefined; readonly name: string | undefined }): string =>
    setup.name ?? (setup.preset === undefined ? `` : PRESET_NAMES[setup.preset]());

/**
 * A setup's models in one line, wherever a setup is offered beside others: its first and how that one is run, and how
 * many come after, since the Jobs page is where they are all listed.
 */
export const setupLine = (pins: readonly ModelPin[]): string => {
    const [first] = pins;
    if (first === undefined) {
        return t(`sandbox.agentModels.noModelsYet`);
    }
    const knobs = pinKnobSummary(first);
    const named = knobs === undefined ? modelLabelFor(first.provider, first.model) : `${modelLabelFor(first.provider, first.model)} · ${knobs}`;
    return pins.length > 1 ? t(`sandbox.agentModels.thenMore`, { first: named, count: pins.length - 1 }, pins.length - 1) : named;
};
