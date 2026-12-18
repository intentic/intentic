import type { SandboxSettings, SkillSummary, SkillSwitch } from "@intentic/sandbox-contract/schemas/settings";
import type { NoticeModel } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { type QueryClient, useMutation } from "@tanstack/vue-query";
import { computed, type ComputedRef } from "vue";
import { optimisticUpdate, restoreRows } from "../../../lib/optimistic";
import { rpcKey } from "../../../lib/queryKeys";

// A PRESS ON A SKILL'S SWITCH (useSkills.ts), handed the doors it writes through, so its suite hands it fakes.

export interface SkillPressSeams {
    /** The settings a baked tool's press rewrites; undefined until read, when its press writes nothing. */
    readonly settings: ComputedRef<SandboxSettings | undefined>;
    /** One of the owner's own: its own call, since the settings list has no say over the owner's files. */
    readonly switchOwn: (input: SkillSwitch) => Promise<void>;
    /** A baked tool: the whole settings object, which the route replaces entirely. */
    readonly saveSettings: (settings: SandboxSettings) => Promise<void>;
    /** The client the skills list lives on. */
    readonly client: QueryClient;
}

// One press. `settings` is the whole object a baked tool's press writes; one of the owner's own carries none.
interface SkillPress {
    readonly skill: SkillSummary;
    readonly on: boolean;
    readonly settings?: SandboxSettings;
}

export const useSkillPress = ({ settings, switchOwn, saveSettings, client }: SkillPressSeams) => {
    // A switch draws its row's `enabled`, so the row is what a press moves: at once, and back when the sandbox refuses
    // it. The switch keeps the place it was pressed to until that value changes, so a refusal left in the settings alone
    // would leave it claiming a skill the sandbox did not switch. Re-read once settled: the daemon's join decides.
    const press = useMutation(
        {
            mutationFn: ({ skill, on, settings: next }: SkillPress) =>
                optimisticUpdate(
                    rpcKey(`skills.list`),
                    (rows: SkillSummary[]) => rows.map((row) => (row.id === skill.id ? { ...row, enabled: on } : row)),
                    () => (next === undefined ? switchOwn({ name: skill.name, on }) : saveSettings(next)),
                    { undo: restoreRows((row: SkillSummary) => row.id, [skill.id]), settle: true, client },
                ),
        },
        client,
    );

    // Two doors, by origin. A baked tool edits the settings' skills array directly, not the rows on screen: rebuilding
    // it from displayed rows would drop an enabled skill the daemon doesn't currently list as a row.
    const setEnabled = (skill: SkillSummary, enabled: boolean): void => {
        if (skill.origin === `own`) {
            press.mutate({ skill, on: enabled });
            return;
        }
        const current = settings.value;
        if (current === undefined) {
            return;
        }
        const named = enabled ? [...new Set([...current.skills, skill.name])] : current.skills.filter((entry) => entry !== skill.name);
        press.mutate({ skill, on: enabled, settings: { ...current, skills: named } });
    };

    // The last press as the sandbox refused it, in its own words, for the view whose switch made it: the switch has
    // already gone back, so without this the press reads as nothing at all. Gone once the next press starts.
    const refusal = computed<NoticeModel | undefined>(() =>
        press.error.value === null ? undefined : noticeFrom(press.error.value, t(`sandbox.useSkills.couldntSwitch`, { name: press.variables.value?.skill.name ?? `` })),
    );

    return { setEnabled, refusal };
};
