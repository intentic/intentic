<script setup lang="ts">
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { RoleFace, SegmentedControl } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import MultiPick from "../../../../components/pick/MultiPick.vue";
import type { PickSection } from "../../../../components/pick/multiPick";

// WHICH OF THE ROLES ITS FOLDERS HAND OVER A CHAT MAY TALK TO: every one, or the ones ticked. A role is handed over by
// where it starts, so one that starts elsewhere is not offered here; its folder is.

const { picked, offered, disabled = false } = defineProps<{
    /** Undefined is every one. */
    picked: readonly string[] | undefined;
    offered: readonly Role[];
    disabled?: boolean;
}>();
const emit = defineEmits<{ change: [assistants: string[] | undefined] }>();
const t = useT();

const modes = computed(() => [
    { value: `all` as const, label: t(`sandbox.accessProfiles.allAssistants`) },
    { value: `some` as const, label: t(`sandbox.sandboxAccess.reachSome`) },
]);
const sections = computed<PickSection[]>(() => [{ key: `assistants`, entries: offered.map((role) => ({ value: role.id, label: role.label ?? role.id })) }]);
</script>

<template>
    <div class="flex flex-col gap-3">
        <SegmentedControl
            wrap
            :model-value="picked === undefined ? `all` : `some`"
            :options="modes"
            :class="{ 'pointer-events-none opacity-60': disabled }"
            @update:model-value="(mode) => emit(`change`, mode === `all` ? undefined : [])"
        />
        <MultiPick
            v-if="picked !== undefined"
            :sections="sections"
            :picked="picked"
            :disabled="disabled"
            :aria-label="t(`sandbox.accessProfiles.assistants`)"
            :search-label="t(`sandbox.accessProfiles.assistants`)"
            @change="(next) => emit(`change`, next)"
            ><template #mark="{ value, size }"><RoleFace :role="offered.find((role) => role.id === value) ?? { id: value }" :size="size" /></template
        ></MultiPick>
    </div>
</template>
