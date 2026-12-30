import { type SkillTrial, TRIAL_SIDE } from "@intentic/sandbox-contract/schemas/results";
import type { SandboxSettings, SkillSummary } from "@intentic/sandbox-contract/schemas/settings";
import type { NoticeModel } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { type QueryClient, useMutation } from "@tanstack/vue-query";
import { computed, type ComputedRef } from "vue";
import { optimisticUpdate, restoreRows } from "../../../lib/optimistic";
import { rpcKey } from "../../../lib/queryKeys";

// A TEST OF WHETHER A SKILL HELPS, started and ended from its page (useSkills.ts): a line in the settings naming the skill and
// when it began, which the daemon draws by. Started again it is a new test, with nothing of the last one in it.

export interface SkillTestSeams {
    /** The settings holding the tests there are; undefined until read, when a press writes nothing. */
    readonly settings: ComputedRef<SandboxSettings | undefined>;
    readonly saveTrials: (skillTrials: SkillTrial[]) => Promise<void>;
    /** The client the skills list lives on. */
    readonly client: QueryClient;
}

const nobody = { judged: 0, right: 0, failed: 0 };

export const useSkillTest = ({ settings, saveTrials, client }: SkillTestSeams) => {
    const press = useMutation(
        {
            mutationFn: ({ skill, trials, since }: { readonly skill: SkillSummary; readonly trials: SkillTrial[]; readonly since: string | undefined }) =>
                optimisticUpdate(
                    rpcKey(`skills.list`),
                    (rows: SkillSummary[]) =>
                        rows.map(({ trial, ...row }) =>
                            row.name !== skill.name
                                ? { ...row, ...(trial === undefined ? {} : { trial }) }
                                : { ...row, ...(since === undefined ? {} : { trial: { since, outcome: `running` as const, with: nobody, without: nobody, side: TRIAL_SIDE } }) },
                        ),
                    () => saveTrials(trials),
                    { undo: restoreRows((row: SkillSummary) => row.id, [skill.id]), settle: true, client },
                ),
        },
        client,
    );

    const setTested = (skill: SkillSummary, on: boolean): void => {
        if (settings.value === undefined) {
            return;
        }
        const others = settings.value.skillTrials.filter((trial) => trial.skill !== skill.name);
        const since = on ? new Date().toISOString() : undefined;
        press.mutate({ skill, since, trials: since === undefined ? others : [...others, { skill: skill.name, since }] });
    };

    const testRefusal = computed<NoticeModel | undefined>(() =>
        press.error.value === null ? undefined : noticeFrom(press.error.value, t(`sandbox.results.couldntTest`, { name: press.variables.value?.skill.name ?? `` })),
    );

    return { setTested, testRefusal };
};
