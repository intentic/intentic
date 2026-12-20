import type { PickedModel } from "./api.js";

/*
 * A RUNG OF THE MODEL LADDER (`api.models.rungs()`, 2.86.0): a named list of models tried in order, which the jobs on
 * Sandbox ▸ Agent ▸ Jobs are placed on. The host answers every rung in that page's order, the presets cheapest first and
 * then the owner's own, reactive in a computed and empty until the sandbox's settings are read. Read only: a job moves on
 * that page, or, for an automation's job, through the automation's own save (`setup`). Absent on a host older than 2.86.0.
 */
export interface ModelRung {
    // `low`, `medium`, `high`, or one the owner made (`setup-1`): what an automation's `setup` names.
    readonly id: string;
    // What the reader calls it: a preset's own name ("Medium") or the one the owner gave it.
    readonly name: string;
    // Set on the three every sandbox has.
    readonly preset?: "low" | "medium" | "high" | undefined;
    // In try order. A preset nobody edited is worked out from what is connected, so it fills as catalogs are read.
    readonly models: readonly PickedModel[];
}
