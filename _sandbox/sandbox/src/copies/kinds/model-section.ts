import {
    isPresetSetup,
    MODEL_SETUPS_MAX,
    type ModelSetup,
    ModelSetupSchema,
    placedJobs,
    roleSetupId,
    samePins,
    storedSetup,
} from "@intentic/sandbox-contract/models/model-setups";
import type { ModelRoleEntry } from "@intentic/sandbox-contract/models/model-roles";
import { AUTOMATION_JOB_PREFIX } from "@intentic/sandbox-contract/schemas/automations";
import { ROLE_JOB_PREFIX } from "@intentic/sandbox-contract/schemas/roles";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import { z } from "zod";
import { present } from "../../opt.js";
import { withoutAccounts } from "./job-models.js";

/* THE MODELS EACH JOB RUNS ON, as one section of the settings (settings-kind.ts). The jobs in it are the sandbox's own and
   its extensions'; an automation's and a role's travel with the automation and the role (job-models.ts), so here a copy
   leaves this sandbox's own where they are, on the models they had. */

type Models = Pick<SandboxSettings, "modelSetups" | "roleSetups">;

export const ModelSectionSchema = z.object({
    setups: z.array(ModelSetupSchema),
    // Only the jobs that are not on what every sandbox suggests for them, `null` for one on no models at all.
    placed: z.record(z.string(), z.string().nullable()),
});
export type ModelSection = z.infer<typeof ModelSectionSchema>;

const travelsWithItsOwner = (job: string): boolean => job.startsWith(AUTOMATION_JOB_PREFIX) || job.startsWith(ROLE_JOB_PREFIX);

export const modelSectionOf = (settings: Models, known: readonly ModelRoleEntry[]): ModelSection => {
    const jobs = new Map(known.map((job) => [job.id, job.setup] as const));
    const named = [...new Set([...jobs.keys(), ...Object.keys(settings.roleSetups ?? {})])].toSorted();
    const placed: Record<string, string | null> = {};
    const [shared, owned] = [new Set<string>(), new Set<string>()];
    for (const job of named) {
        const suggested = jobs.get(job);
        const on = roleSetupId(settings, job, suggested);
        if (travelsWithItsOwner(job)) {
            owned.add(on ?? "");
            continue;
        }
        shared.add(on ?? "");
        if (on !== suggested) {
            placed[job] = on ?? null;
        }
    }
    // One that only an automation or a role runs on goes with it.
    const travels = (setup: ModelSetup): boolean => isPresetSetup(setup.id) || shared.has(setup.id) || !owned.has(setup.id);
    return { setups: settings.modelSetups.filter(travels), placed };
};

export const withoutPinnedAccounts = (section: ModelSection): ModelSection => ({
    ...section,
    setups: section.setups.map((setup) => ({ ...setup, ...present({ pins: setup.pins === undefined ? undefined : withoutAccounts(setup.pins) }) })),
});

/** The settings with this section in place, every automation and role here left on the models it runs on. */
export const withModelSection = (current: Models, section: ModelSection, known: readonly ModelRoleEntry[]): Models => {
    const setups = [...section.setups];
    // The id a setup only this sandbox has goes on under: its own where that is free.
    const moved = (id: string): string => {
        const own = storedSetup(current, id);
        if (isPresetSetup(id) || own === undefined) {
            return id;
        }
        const same = setups.find((setup) => setup.id === id && samePins(setup.pins ?? [], own.pins ?? []));
        if (same !== undefined) {
            return same.id;
        }
        const free = [id, ...Array.from({ length: MODEL_SETUPS_MAX * 2 }, (_, at) => `setup-${String(at + 1)}`)].find(
            (name) => !setups.some((setup) => setup.id === name),
        );
        if (free === undefined || setups.length >= MODEL_SETUPS_MAX) {
            throw new Error(`With the ones here this would make more than ${String(MODEL_SETUPS_MAX)} model setups. Remove one, then copy again.`);
        }
        setups.push({ ...own, id: free });
        return free;
    };
    const roleSetups: Record<string, string> = {};
    for (const job of known) {
        const theirs = section.placed[job.id];
        if (!travelsWithItsOwner(job.id) && theirs !== null) {
            roleSetups[job.id] = theirs ?? job.setup;
        }
    }
    for (const [job, id] of Object.entries(section.placed)) {
        if (id !== null) {
            roleSetups[job] = id;
        }
    }
    for (const [job, id] of Object.entries(placedJobs(current, known))) {
        if (travelsWithItsOwner(job)) {
            roleSetups[job] = moved(id);
        }
    }
    // Nothing chosen on either side stays nothing chosen, so a job added later is on what is suggested for it.
    const untouched = current.roleSetups === undefined && Object.keys(section.placed).length === 0;
    return { modelSetups: setups, ...(untouched ? {} : { roleSetups }) };
};
