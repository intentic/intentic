import { AGENT_RUNS_POWER, type ModelRoleContribution } from "@intentic/extension-manifest";
import { contributedModelRole, type ModelRoleEntry, type ModelRoleSpec } from "@intentic/sandbox-contract/models/model-roles";
import type { Component, InjectionKey } from "vue";

// (2026-12-14) What an extension that starts agent runs spends, put where its powers are read: the jobs it declares
// (`contributes.modelRoles`), each on the setup the Jobs page would run it on. The power line is found by its sentence,
// the one the daemon sends for `daemon:POST /agent` (@intentic/extension-manifest AGENT_RUNS_POWER).

/** Whether this power line is the one that starts agent runs, which the extension's jobs are drawn under. */
export const isAgentRunsPower = (sentence: string): boolean => sentence === AGENT_RUNS_POWER.sentence;

/**
 * The list under that line (features/sandbox/agent-settings/jobs/AgentRunJobs.vue: `extension`, the extension's
 * `publisher.name`; `jobs`, its `contributes.modelRoles`; `editable`), drawn with the Jobs page's own setup panel, which
 * lives above the screens that put powers to the owner (extensions, access): the sandbox hub provides it
 * (SandboxHub.vue), and a screen with none provided draws the power line alone.
 */
export const AGENT_RUN_JOBS: InjectionKey<Component> = Symbol(`agentRunJobs`);

/**
 * The jobs an extension declares, as the daemon would serve them once it runs, leaving out an id the sandbox's own jobs
 * or another extension already hold: theirs is the job that id names (the daemon's declared-roles.ts), so a choice made
 * here would move it.
 */
export const declaredJobs = (
    declared: readonly ModelRoleContribution[],
    extension: string,
    served: readonly ModelRoleEntry[] | undefined,
): ModelRoleEntry[] =>
    declared.flatMap((job) => {
        const holder = served?.find((role) => role.id === job.id);
        return holder !== undefined && holder.extension !== extension ? [] : [contributedModelRole(job, extension, true)];
    });

type PlacedJob = Pick<ModelRoleSpec, "id" | "setup">;

/**
 * Every job a placement must keep where it is: the served list and these, which a sandbox that never placed its jobs
 * writes down on their suggestions with the one being moved, as the Jobs page does (modelSetups.ts `placedMap`).
 */
export const jobsKnownWith = (served: readonly PlacedJob[], jobs: readonly PlacedJob[]): PlacedJob[] => [
    ...served,
    ...jobs.filter((job) => !served.some((role) => role.id === job.id)),
];
