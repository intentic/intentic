import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { ModelPinSchema } from "@intentic/sandbox-contract/schemas/agent";
import { isPresetSetup, roleSetupId, setupForPins, type SetupSettings, storedSetup } from "@intentic/sandbox-contract/models/model-setups";
import type { PresetSetup } from "@intentic/sandbox-contract/models/model-roles";
import { z } from "zod";

// WHAT ONE JOB RUNS ON, as it travels with the automation or the role whose job it is: the name of a setup every sandbox
// has, or the models of one its owner made, which the other sandbox calls by another name or does not have. An entry's
// account is left out: its id was minted by the sandbox it is connected to.

export const JobModelsSchema = z.union([z.object({ setup: z.string() }), z.object({ pins: z.array(ModelPinSchema).min(1), name: z.string() })]);
export type JobModels = z.infer<typeof JobModelsSchema>;

export const withoutAccounts = (pins: readonly ModelPin[]): ModelPin[] => pins.map(({ account: _account, ...pin }) => pin);

/** What a job runs on here; undefined for one on nothing. */
export const jobModelsOf = (settings: SetupSettings, job: string, suggested?: PresetSetup): JobModels | undefined => {
    const on = roleSetupId(settings, job, suggested);
    if (on === undefined) {
        return undefined;
    }
    if (isPresetSetup(on)) {
        return { setup: on };
    }
    const setup = storedSetup(settings, on);
    return setup?.pins === undefined || setup.pins.length === 0 ? undefined : { pins: withoutAccounts(setup.pins), name: setup.name ?? on };
};

/** The setup these are here, and the setups with it among them; undefined where there is no room for another. */
export const setupHere = (settings: Pick<SetupSettings, "modelSetups">, models: JobModels) =>
    "setup" in models ? { id: models.setup, modelSetups: settings.modelSetups } : setupForPins(settings, models.pins, models.name);

/** For a fingerprint: the name a setup was given here is not what the job runs on. */
export const jobModelsKey = (models: JobModels | undefined): unknown => (models === undefined || "setup" in models ? models : models.pins);
