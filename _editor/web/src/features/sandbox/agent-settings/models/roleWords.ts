import type { PresetSetup } from "@intentic/sandbox-contract/models/model-roles";
import { t } from "@intentic/ui/i18n";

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
