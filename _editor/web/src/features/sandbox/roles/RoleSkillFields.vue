<script setup lang="ts">
import type { SkillDraft, SkillSummary } from "@intentic/sandbox-contract/schemas/settings";
import { Button, Icon, Notice, RowGroup, RowNote, SkeletonRows } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { ref } from "vue";
import SkillDraftRow from "../agent-settings/skills/SkillDraftRow.vue";
import SkillRow from "../agent-settings/skills/SkillRow.vue";
import type { RoleKitReads } from "./useRoleKit";

// The skills only this role's turns can reach, one row each: its name and when it is used. A press opens one where it is
// read, and "Write a skill" opens the row it will become at the top of the list. Independent of which prompt it runs.

const t = useT();

const { reads } = defineProps<{ reads: RoleKitReads }>();
const { kit, loaded, saveSkill, removeSkill, readSkill } = reads;

// One row open at a time: rendering every body at once costs the sum of their instructions.
// A kit skill is always the owner's, so every row is editable and removable, and none is switchable.
const summaryOf = (skill: { name: string; description: string }): SkillSummary => ({
    id: skill.name,
    name: skill.name,
    description: skill.description,
    origin: `role`,
    enabled: true,
    // On exactly when its role is worn, so nothing to switch; editable and removable since the owner wrote it.
    switchable: false,
    editable: true,
    removable: true,
});

// Which row is open, and whether the new-skill form is; separate flags since a skill may be named anything.
const openName = ref<string | undefined>(undefined);
const adding = ref(false);
// The open row's text, once fetched; undefined while in flight draws the row's "Reading…" line.
const openBody = ref<string | undefined>(undefined);
const bodyError = ref<string | undefined>(undefined);
const busy = ref(false);
// Why the last save failed, said beside the editor's Save, which stays open with what was typed.
const saveError = ref<string | undefined>(undefined);
const removeError = ref<string | undefined>(undefined);

const close = (): void => {
    openName.value = undefined;
    openBody.value = undefined;
    bodyError.value = undefined;
    saveError.value = undefined;
    removeError.value = undefined;
    adding.value = false;
};

// Opens a row and fetches its text, or closes it if already open. Name is set before the await so the row shows it's
// opening rather than ignoring the click.
const toggle = async (name: string): Promise<void> => {
    if (openName.value === name) {
        close();
        return;
    }
    close();
    openName.value = name;
    try {
        const { body } = await readSkill(name);
        // Another row may have been opened meanwhile: its text is on its own way.
        if (openName.value === name) {
            openBody.value = body;
        }
    } catch (err) {
        if (openName.value === name) {
            bodyError.value = noticeFrom(err, t(`sandbox.roleKitFields.couldntReadSkill`)).detail;
        }
    }
};

const startAdd = (): void => {
    close();
    adding.value = true;
};

const save = async (skill: SkillDraft): Promise<void> => {
    saveError.value = undefined;
    busy.value = true;
    try {
        await saveSkill.mutateAsync(skill);
        close();
    } catch (err) {
        saveError.value = noticeFrom(err, t(`sandbox.roleKitFields.couldntSaveSkill`)).detail;
    } finally {
        busy.value = false;
    }
};
const remove = async (name: string): Promise<void> => {
    removeError.value = undefined;
    busy.value = true;
    try {
        await removeSkill.mutateAsync(name);
        close();
    } catch (err) {
        removeError.value = noticeFrom(err, t(`sandbox.roleKitFields.couldntRemoveSkill`)).detail;
    } finally {
        busy.value = false;
    }
};
</script>

<template>
    <RowGroup :label="t(`sandbox.roleKitFields.ownSkills`)">
        <template #actions>
            <Button size="small" tier="boring" :label="t(`sandbox.words.writeSkill`)" :disabled="busy || loaded.state !== `ready`" @click="startAdd">
                <template #icon><Icon name="plus" /></template>
            </Button>
        </template>

        <SkeletonRows v-if="loaded.state === `waiting`" :rows="2" description />
        <template v-else>
            <SkillDraftRow
                v-if="adding"
                :taken="kit.skills.map((skill) => skill.name)"
                :disabled="busy"
                :saving="busy"
                :error="saveError"
                @save="save"
                @cancel="close"
            />

            <SkillRow
                v-for="skill in kit.skills"
                :key="skill.name"
                :skill="summaryOf(skill)"
                :expanded="openName === skill.name"
                :body="openName === skill.name ? openBody : undefined"
                :body-error="openName === skill.name ? bodyError : undefined"
                :disabled="busy"
                :saving="openName === skill.name && busy"
                :save-error="openName === skill.name ? saveError : undefined"
                @toggle="void toggle(skill.name)"
                @save="save"
                @remove="remove(skill.name)"
            />

            <RowNote v-if="kit.skills.length === 0 && !adding" variant="empty">{{ t(`sandbox.roleKitFields.noneYetSkillHere`) }}</RowNote>
        </template>
        <RowNote v-if="removeError !== undefined" variant="block"
            ><Notice tone="danger">{{ removeError }}</Notice></RowNote
        >
    </RowGroup>
</template>
