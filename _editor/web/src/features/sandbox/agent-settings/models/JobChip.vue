<script setup lang="ts">
import type { ModelRole } from "@intentic/sandbox-contract/models/model-roles";
import { type IconName, RoleFace, ui } from "@intentic/ui";
import { isIconName } from "@intentic/ui/icons";
import { computed, inject } from "vue";
import { JOB_STATE } from "./jobState";
import { roleLabel } from "./roleWords";
import { useT } from "@intentic/ui/i18n";

// One job, where it sits on the page: dragged by mouse or pen to another setup, pressed (or tapped, or Enter) for its
// panel. What it says beside its name is what no model list could show: switched off elsewhere, or carrying guidance.
// A role is told from the jobs beside it by its face.

const t = useT();

const { role, disabled, active } = defineProps<{ role: ModelRole; disabled: boolean; active: boolean }>();
const emit = defineEmits<{ grab: [PointerEvent, HTMLElement]; open: [HTMLElement] }>();

const state = inject(JOB_STATE);
const icon = computed<IconName>(() => {
    const named = state?.spec(role)?.icon ?? ``;
    return isIconName(named) ? named : `sparkles`;
});
const note = computed(() => state?.note(role));
const worn = computed(() => state?.worn(role));
const label = computed(() => {
    const spec = state?.spec(role);
    return worn.value?.label ?? (spec === undefined ? role : roleLabel(spec));
});
</script>

<template>
    <button
        type="button"
        :class="ui.chip({ on: active, lead: worn !== undefined }, `cursor-grab touch-manipulation select-none active:cursor-grabbing`, note?.dim === true && `opacity-60`)"
        :disabled="disabled"
        aria-haspopup="dialog"
        :aria-expanded="active"
        :aria-description="t(`sandbox.agentModels.chipHint`)"
        @pointerdown="emit(`grab`, $event, $event.currentTarget as HTMLElement)"
        @click="emit(`open`, $event.currentTarget as HTMLElement)"
    >
        <RoleFace v-if="worn !== undefined" :role="{ id: worn.role, label: worn.label }" :size="16" class="ms-1.5" aria-hidden="true" />
        <Icon v-else :name="icon" class="text-2xs" aria-hidden="true" />
        <span>{{ label }}</span>
        <span v-if="note?.warn === true" class="flex items-center gap-1 text-warning">
            <Icon name="exclamation-triangle" class="text-2xs" aria-hidden="true" />{{ note.text }}
        </span>
        <span v-else-if="note !== undefined" class="text-subtle">· {{ note.text }}</span>
    </button>
</template>
