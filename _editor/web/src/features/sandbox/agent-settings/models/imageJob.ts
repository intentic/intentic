import { drawsNatively } from "@intentic/sandbox-contract/models/agent-catalog";
import { DRAWING_PROVIDERS } from "@intentic/sandbox-contract/models/providers/provider-traits";
import type { NativeProvider } from "@intentic/sandbox-contract/models/provider-specs";
import type { AgentProvider, ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { t } from "@intentic/ui/i18n";
import { modelLabelFor, providerDisplayLabel } from "../../../../models/providers/providerCatalog";
import { shortModelLabel } from "../../../../models/providers/shortModelLabel";
import type { JobNote } from "./jobState";

/* WHAT DRAWS THE IMAGES JOB'S PICTURES on a given setup, as the daemon picks it (agent/run/images/image-backends.ts):
   only a model that draws with a tool of its own serves it, so a setup's other models are stepped over; a setup naming
   none that draws falls back to the first connected provider that does, on its default model; nothing connected that
   draws is no picture at all. The page says which, since a mixed setup otherwise reads as if all of it drew. */

export type ImageDrawer =
    /** The setup's first model that draws, and how many of its models are stepped over. */
    | { readonly kind: `pin`; readonly pin: ModelPin; readonly skipped: number }
    /** None of the setup's models draw: a connected provider's default model draws instead. */
    | { readonly kind: `fallback`; readonly provider: NativeProvider }
    /** Nothing connected draws. */
    | { readonly kind: `none` };

/** What draws on a setup holding `pins`, where `ready` says whether a provider is connected. */
export const imageDrawer = (pins: readonly ModelPin[], ready: (provider: AgentProvider) => boolean): ImageDrawer => {
    const drawing = pins.filter((pin) => drawsNatively(pin.provider, pin.harness ?? `native`) && ready(pin.provider));
    const [first] = drawing;
    if (first !== undefined) {
        return { kind: `pin`, pin: first, skipped: pins.length - drawing.length };
    }
    const fallback = DRAWING_PROVIDERS.find(ready);
    return fallback === undefined ? { kind: `none` } : { kind: `fallback`, provider: fallback };
};

/* THE PAGE'S WORDS FOR IT. */

// The Images job's id, as the contract's table names it (models/model-roles.ts).
export const IMAGE_ROLE = `image`;

const modelName = (pin: ModelPin): string => shortModelLabel(modelLabelFor(pin.provider, pin.model));

/**
 * What the Images chip says beside its name: which model draws where the setup holds others that cannot, a warning where
 * none of its models draws or nothing connected does. A job on no setup draws on the fallback, said in its panel.
 */
export const imageChipNote = (drawer: ImageDrawer, onSetup: boolean): JobNote | undefined => {
    switch (drawer.kind) {
        case `pin`:
            return drawer.skipped > 0 ? { text: t(`sandbox.agentModels.image.by`, { model: modelName(drawer.pin) }), dim: false } : undefined;
        case `fallback`:
            return onSetup ? { text: t(`sandbox.agentModels.image.noneHere`), dim: false, warn: true } : undefined;
        case `none`:
            return { text: t(`sandbox.agentModels.image.nothing`), dim: false, warn: true };
    }
};

/** What draws, for one choice in the job's panel: on a setup, or on none (`onSetup` false). */
export const imageChoiceDetail = (drawer: ImageDrawer, onSetup: boolean): string => {
    switch (drawer.kind) {
        case `pin`:
            return t(`sandbox.agentModels.image.drawnBy`, { model: modelName(drawer.pin) });
        case `fallback`:
            return onSetup
                ? t(`sandbox.agentModels.image.fallback`, { provider: providerDisplayLabel(drawer.provider) })
                : t(`sandbox.agentModels.image.default`, { provider: providerDisplayLabel(drawer.provider) });
        case `none`:
            return t(`sandbox.agentModels.image.nothing`);
    }
};

/** The panel's one line where the job's own setup cannot draw; undefined where it can. */
export const imageWarning = (drawer: ImageDrawer, onSetup: boolean): string | undefined => {
    if (drawer.kind === `none`) {
        return t(`sandbox.agentModels.image.nothingLine`);
    }
    return drawer.kind === `fallback` && onSetup ? t(`sandbox.agentModels.image.fallbackLine`, { provider: providerDisplayLabel(drawer.provider) }) : undefined;
};
