<!-- A model row's own mark where a new chat may start on several (severalStarts.ts): the tick of what is picked, pressed to take it out, and on every other row the press that adds it. In the row's end, beside the row's own press and never part of it. -->
<script setup lang="ts">
import { type TooltipValue, ui, useDevice } from "@intentic/ui";
import { isApplePlatform } from "@intentic/ui/keys";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { type RowStart, STARTS_MAX } from "../../../../models/conversations/session/picks/severalStarts";
import { formatChord } from "../../../../workbench/commands/keybindings";

const { start, model, active } = defineProps<{
    start: RowStart;
    /** The row's model, for the press's name. */
    model: string;
    /** The cursor or the pointer is on the row: a desktop's list shows the press that adds there alone. */
    active: boolean;
}>();
const emit = defineEmits<{ also: [] }>();
const t = useT();
const { mobile } = useDevice();

const full = computed(() => start === `full`);
const label = computed(() => (start === `on` ? t(`chat.several.drop`, { model }) : t(`chat.several.also`, { model })));
const hint = computed((): TooltipValue => {
    if (full.value) {
        return t(`chat.several.atMost`, { max: STARTS_MAX });
    }
    return mobile.value ? label.value : { title: label.value, keys: formatChord(`shift+enter`, isApplePlatform()) };
});
</script>

<template>
    <!-- The one model picked: its tick, as in every list, with nothing to take it out of. -->
    <span v-if="start === `sole`" class="pointer-events-none absolute inset-y-0 right-2 flex w-5 items-center justify-center" aria-hidden="true">
        <Icon name="check" class="text-2xs text-accent" />
    </span>
    <button
        v-else-if="start === `on` || active || mobile"
        type="button"
        :class="ui.iconButton({ size: `xs` }, `ui-off absolute inset-y-0 right-2 my-auto`)"
        :aria-pressed="start === `on`"
        :aria-disabled="full"
        :aria-label="label"
        v-tooltip.top="hint"
        @click="emit(`also`)"
    >
        <Icon :name="start === `on` ? `check` : `plus`" class="text-2xs" :class="{ 'text-accent': start === `on` }" />
    </button>
</template>
