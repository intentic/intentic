import type { ModelRole, ModelRoleEntry, WornRole } from "@intentic/sandbox-contract/models/model-roles";
import type { UsageRollupRow } from "@intentic/sandbox-contract/schemas/providers/usage";
import type { InjectionKey, Ref } from "vue";

// What the page knows about a job, provided once by the page rather than threaded through every setup card: what it is
// (the served list), and what its chip says beside its name: the judge switched off under Safety, the router carrying
// guidance, which model draws the Images job's pictures or that nothing on its setup can (imageJob.ts).
export interface JobNote {
    readonly text: string;
    /** Drawn faded: the job is not in use, though it can still be moved. */
    readonly dim: boolean;
    /** Drawn as a warning: the job cannot do its work as placed. */
    readonly warn?: boolean;
}

export interface JobState {
    readonly note: (role: ModelRole) => JobNote | undefined;
    /** The job as the daemon serves it (useModelRoles.ts): its words, icon, kind and suggested setup. */
    readonly spec: (role: ModelRole) => ModelRoleEntry | undefined;
    /** The role whose conversations this job is, for a job that is one (`role-<id>`). */
    readonly worn: (role: ModelRole) => WornRole | undefined;
}

export const JOB_STATE: InjectionKey<JobState> = Symbol(`jobState`);

// Where a job's week of spend is read from (JobWeekSpend.vue): the spend ledger's rollup the Usage tab reads
// (useUsage.ts) unless a suite provides rows of its own.
export type JobSpendRows = () => { readonly rows: Readonly<Ref<readonly UsageRollupRow[]>> };
export const JOB_SPEND_ROWS: InjectionKey<JobSpendRows> = Symbol(`jobSpendRows`);
