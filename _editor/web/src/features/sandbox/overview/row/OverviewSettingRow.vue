<!-- ONE ROW OF THE OVERVIEW'S LISTS (2026-12-25), ONE LINE HIGH: its glyph and name, quiet; its answer in a word or two
     (OverviewValue.vue, the default slot); and at the row's end, in one column down the list, what changes it. Anything
     longer is not on the row. What the setting means is the `hint`, a drawn card that opens on the name; what is true
     only for now (a refusal, a pause, a change in flight) is `below`, under the line it is about. Until then each answer
     carried its own explanation, so rows were one, two and three lines high and none could be found at a glance.
     Rendered inside a list's <dl>, as one name with its descriptions. -->
<script setup lang="ts">
import { type IconName, InfoHint } from "@intentic/ui";

defineProps<{
    icon: IconName;
    label: string;
    // The id of the row's switch, when it has one: the name then presses it.
    labelFor?: string;
}>();

defineSlots<{
    /** The answer. */
    default?(): unknown;
    /** What the setting means, drawn: opens on the name. */
    hint?(): unknown;
    /** A control that is not the answer itself: a switch, a copy. */
    action?(): unknown;
    /** What is true only for now, under the row. */
    below?(): unknown;
}>();

// A pointer crosses the names on its way down the list: the card is for one that rests there.
const REST_MS = 250;
</script>

<template>
    <div class="group/setting @container/setting flex min-w-0 flex-wrap items-center gap-x-3">
        <dt class="flex min-h-9 w-30 shrink-0 items-center text-xs @xs/setting:w-34 pointer-coarse:min-h-11">
            <InfoHint v-if="$slots[`hint`]" :label="label" :delay="REST_MS" wide class="min-w-0">
                <template #trigger>
                    <Icon :name="icon" class="shrink-0 text-subtle" aria-hidden="true" />
                    <!-- The dotted line says the name answers a resting pointer, while one is on the row, and always under a finger. -->
                    <component
                        :is="labelFor ? `label` : `span`"
                        :for="labelFor"
                        class="min-w-0 truncate decoration-subtle decoration-dotted underline-offset-4 group-hover/setting:underline pointer-coarse:underline"
                        >{{ label }}</component
                    >
                </template>
                <slot name="hint" />
            </InfoHint>
            <span v-else class="flex min-w-0 items-center gap-1.5 text-muted">
                <Icon :name="icon" class="shrink-0 text-subtle" aria-hidden="true" />
                <span class="min-w-0 truncate">{{ label }}</span>
            </span>
        </dt>
        <dd class="relative flex min-h-9 min-w-0 flex-1 flex-wrap items-center gap-x-2 text-xs text-content @xs/setting:flex-nowrap pointer-coarse:min-h-11">
            <slot />
        </dd>
        <dd v-if="$slots[`action`]" class="flex shrink-0 items-center"><slot name="action" /></dd>
        <dd v-if="$slots[`below`]" class="flex min-w-0 basis-full flex-col items-start gap-1 pb-2 text-xs empty:hidden @xs/setting:ps-37">
            <slot name="below" />
        </dd>
    </div>
</template>
