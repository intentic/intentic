<script setup lang="ts">
import { Row, ToggleSwitch, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
const model = defineModel<string[]>();
defineProps<{
    label: string;
    readonly?: boolean;
    required?: boolean;
    /** What a value looks like, shown in the empty field; left out, the ids each sandbox has. */
    example?: string;
}>();
const t = useT();
const change = (event: Event): void => {
    const field = event.target;
    if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) {
        return;
    }
    model.value = field.value
        .split(/[,\n]/u)
        .map((key) => key.trim())
        .filter(Boolean);
};
</script>
<template>
    <Row :title="label">
        <template #control>
            <ToggleSwitch
                v-if="!required"
                :model-value="model !== undefined"
                :disabled="readonly"
                :aria-label="label"
                @update:model-value="model = $event ? [] : undefined"
            />
        </template>
        <template #below>
            <input
                v-if="model !== undefined"
                :value="model.join(`, `)"
                :readonly="readonly"
                :aria-label="label"
                :placeholder="example ?? t(`organisations.accessPolicy.idsExample`)"
                :class="ui.input({ size: `sm` }, `w-full`)"
                @change="change"
            />
            <span v-if="model === undefined || model.length === 0" class="text-xs text-subtle">{{
                model === undefined ? t(`organisations.accessPolicy.unlimited`) : t(`organisations.accessPolicy.listEmpty`)
            }}</span>
        </template>
    </Row>
</template>
