import type { ModelRung } from "@intentic/extension-api";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import type { Automation } from "@intentic/sandbox-contract/schemas/automations";
import { t } from "../i18n.js";

// WHERE AN AUTOMATION'S NEW AGENTS RUN, in words: the rung of the model ladder its job is on (Sandbox ▸ Agent ▸ Jobs),
// named as that page names it, with the model it tries first and how many it falls back to. What a reader scans for is
// which model; the fallbacks are a count, and their names are the Jobs page's to show.

/** A list of models as one line: the first, and how many come after it ("Opus 5.5 +2"); undefined for none. */
export const modelsLine = (labels: readonly string[]): string | undefined => {
    const [first] = labels;
    if (first === undefined) {
        return undefined;
    }
    return labels.length === 1 ? first : t(`rungProperty.more`, { model: first, count: labels.length - 1 });
};

export type RunsOn =
    // On a rung: its name, and its models in a line (undefined while it has none, a preset with nothing connected).
    | { readonly kind: `rung`; readonly name: string; readonly models: string | undefined }
    // On a list of its own from before rungs, kept where the ladder had no room for it.
    | { readonly kind: `own`; readonly models: string }
    // On nothing: its fires fail until it is placed.
    | { readonly kind: `none` };

/**
 * Where it runs. `rungs` is the host's ladder (`api.models.rungs`), empty on a host without one, where a rung is named by
 * its id; `label` names one of its own models.
 */
export const runsOn = (automation: Pick<Automation, `setup` | `models`>, rungs: readonly ModelRung[], label: (pin: ModelPin) => string): RunsOn => {
    const { setup, models = [] } = automation;
    if (setup !== undefined) {
        const rung = rungs.find((candidate) => candidate.id === setup);
        return { kind: `rung`, name: rung?.name ?? setup, models: modelsLine((rung?.models ?? []).map((model) => model.label)) };
    }
    const own = modelsLine(models.map(label));
    return own === undefined ? { kind: `none` } : { kind: `own`, models: own };
};

/** The rungs as choices: each one's name, and its models in a line. */
export const rungChoices = (rungs: readonly ModelRung[]): { readonly value: string; readonly title: string; readonly note: string }[] =>
    rungs.map((rung) => ({ value: rung.id, title: rung.name, note: modelsLine(rung.models.map((model) => model.label)) ?? t(`rungProperty.noModels`) }));
