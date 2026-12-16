import { sandboxScopeGuard } from "@intentic/extension-api";
import type { SkillDraft } from "@intentic/sandbox-contract/schemas/settings";
import { t } from "@intentic/ui/i18n";
import { useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";
import { rpcKey } from "../../../../lib/queryKeys";
import { operationKey, operationsUnder, useOperation } from "../../../../workbench/operations/operations";
import {
    activateTab,
    closeTabs,
    forgetInsistence,
    openBeside,
    setTucked,
    sideTabId,
    tabsOfView,
    useSidePanel,
} from "../../../../workbench/side/sideTabs";
import { dropDraft, heldDraft, holdDraft, NEW_SKILL } from "./skillDrafts";
import { SKILL_SIDE_VIEW, skillSideInput } from "./skillSide";

const SKILLS = `agent-settings/skills`;
const SKILL_SAVE = operationKey<string>()((name: string) => `${SKILLS}/${name}`);

// The sheet follows only a new skill created in a sheet. A closed sheet stays closed.
export const createdInSheet = () => operationsUnder<string>(SKILLS).findLast((run) => run.tag === `sheet`)?.value;

// The creating tab might be behind another or tucked away. Replace it in place without taking focus, and never
// reopen a tab the reader closed. A saved skill already opened from the refreshed list wins over a duplicate.
const replaceCreatingTab = (name: string): void => {
    const tabs = tabsOfView(SKILL_SIDE_VIEW);
    const creating = tabs.find((tab) => tab.input[`skill`] === NEW_SKILL);
    if (creating === undefined) {
        return;
    }
    const panel = useSidePanel();
    const active = panel.active.value;
    const tucked = panel.tucked.value;
    const insisted = panel.insisted.value;
    const input = skillSideInput(name, name);
    if (tabs.some((tab) => tab.id === sideTabId(SKILL_SIDE_VIEW, input))) {
        closeTabs(new Set([creating.id]));
    }
    openBeside(SKILL_SIDE_VIEW, input, { keep: true, replace: creating.id });
    if (active !== null && active !== creating.id) {
        activateTab(active);
    }
    if (tucked) {
        setTucked(true);
    }
    if (!insisted) {
        forgetInsistence();
    }
};

export const useSkillSave = (id: string, name: () => string, host: `side` | `sheet`, save: (draft: SkillDraft) => Promise<unknown>) => {
    const run = useOperation(() => SKILL_SAVE(name()));
    const queryClient = useQueryClient();
    const creating = id === NEW_SKILL;
    const onSave = async (draft: SkillDraft): Promise<void> => {
        const current = sandboxScopeGuard();
        const ended = await run.run({
            what: t(`capabilities.capabilitySubmit.saving`, { name: draft.name }),
            failed: t(`sandbox.agentSkills.couldntSaveSkill`),
            tag: creating ? host : `rewrite`,
            task: async () => {
                await save(draft);
                if (current()) {
                    await queryClient.invalidateQueries({ queryKey: rpcKey(`skills.read`, { id: draft.name }) });
                }
                return draft.name;
            },
        });
        if (!current() || ended?.state !== `done`) {
            return;
        }
        const typed = heldDraft(id);
        const newer = typed !== undefined && (typed.description.trim() !== draft.description || typed.body.trim() !== draft.body);
        if (creating && newer) {
            holdDraft(draft.name, { ...typed, name: draft.name });
        }
        if (creating || !newer) {
            dropDraft(id);
        }
        if (creating && host === `side`) {
            replaceCreatingTab(draft.name);
        }
    };
    const saveError = computed(() => run.failure.value?.detail ?? run.failure.value?.title);
    return { onSave, saving: run.busy, saveError, dismissSave: run.dismiss };
};
