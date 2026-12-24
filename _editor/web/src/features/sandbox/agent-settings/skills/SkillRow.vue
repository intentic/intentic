<script setup lang="ts">
import type { SkillDraft, SkillSummary } from "@intentic/sandbox-contract/schemas/settings";
import { BrandMark, DisclosureRow, Icon } from "@intentic/ui";
import { computed, ref, watch } from "vue";
import SkillDelete from "./SkillDelete.vue";
import SkillEditor from "./SkillEditor.vue";
import { skillVisual } from "./skillVisual";
import { provenanceOf } from "./skillWords";
import { useT } from "@intentic/ui/i18n";

// A skill's row opens in place on a press, no menu (<DisclosureRow> owns the chevron, ARIA and open wash): a role card's
// own kit lists its skills this way (RoleKitFields.vue), where a handful sit under the role's prompt; the sandbox's whole
// catalog opens each skill as a page instead (SkillPage.vue). A kit's skills are the owner's own, on whenever the role is
// worn: open, one is written where it is read (<SkillEditor>), and there is nothing to switch. Where it came from is a
// quiet word, not a coloured chip.

const t = useT();

const {
    skill,
    expanded,
    body,
    bodyError,
    disabled,
    saving = false,
    saveError,
} = defineProps<{
    skill: SkillSummary;
    expanded: boolean;
    /** The skill's text, once it has arrived. Undefined while the open row is still fetching it. */
    body?: string | undefined;
    bodyError?: string | undefined;
    /** True while settings haven't loaded yet; nothing here can be written. */
    disabled: boolean;
    /** A save of this skill is in flight. */
    saving?: boolean;
    /** Why the last save of this skill failed. */
    saveError?: string | undefined;
}>();

const emit = defineEmits<{
    toggle: [];
    save: [SkillDraft];
    remove: [];
}>();

// A kit skill belongs to no extension or connection, so its mark comes from its name, else its origin.
const visual = computed(() => skillVisual(skill, { capabilities: [], extensions: [] }));
const unnamed = computed(() => skill.description === ``);

// The editor edits a draft, not the row: provenance stays on the row, and body arrives only once read.
const editing = computed<SkillDraft | undefined>(() =>
    body !== undefined ? { name: skill.name, description: skill.description, body } : undefined,
);
// What is typed, seeded each time the row opens on the saved text; a close drops the body, so a reopen seeds again.
const description = ref(``);
const text = ref(``);
watch(
    editing,
    (now, before) => {
        if (now !== undefined && before === undefined) {
            description.value = now.description;
            text.value = now.body;
        }
    },
    { immediate: true },
);

</script>

<template>
    <!-- Full width: this opens a place to read or write a file, not evidence attached to the row's name. -->
    <DisclosureRow body="drawer" :open="expanded" @update:open="emit(`toggle`)">
        <template #lead="{ mark }">
            <!-- Size and tier come from the enclosing <RowGroup>, not this file. -->
            <BrandMark :size="mark" :name="skill.name" :logo="visual.logo" :icon="visual.icon" />
        </template>

        <template #title>{{ skill.name }}</template>

        <!-- Shown truncated only while closed; the open view states it in full, where it is changed. -->
        <template v-if="!expanded" #description>
            <span class="block truncate" :class="unnamed ? `italic text-subtle` : ``">
                {{ unnamed ? t(`sandbox.skillRow.noDescriptionAgentRarely`) : skill.description }}
            </span>
        </template>

        <template #meta>
            <span class="truncate">{{ provenanceOf(skill) }}</span>
        </template>

        <template #below>
            <p v-if="bodyError !== undefined" class="text-2xs text-danger">{{ bodyError }}</p>
            <p v-else-if="body === undefined" class="flex items-center gap-2 text-2xs text-subtle">
                <Icon name="spinner" spin class="text-xs" />
                {{ t(`ui.status.reading`) }}
            </p>

            <SkillEditor
                v-else-if="editing !== undefined"
                v-model:description="description"
                v-model:body="text"
                :skill="editing"
                :disabled="disabled"
                :saving="saving"
                :error="saveError"
                @save="emit(`save`, $event)"
                @cancel="emit(`toggle`)"
            >
                <template #start>
                    <SkillDelete :name="skill.name" :disabled="disabled || saving" @remove="emit(`remove`)" />
                </template>
            </SkillEditor>

        </template>
    </DisclosureRow>
</template>
