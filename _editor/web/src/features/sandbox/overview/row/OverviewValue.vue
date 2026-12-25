<!-- A SETTING'S ANSWER on its row (OverviewSettingRow.vue): a word or two, and beside it at most one `aside`, the fact about
     it worth reading without asking (exceptions, connections to look at). An answer that can be changed is its own press:
     the whole of the row past its name takes it, washed under the pointer, with no box at rest. Its `mark` says what the
     press does and stands at the row's end, so the marks of a list make one column instead of trailing each answer. -->
<script setup lang="ts">
import type { IconName, Tip } from "@intentic/ui";
import { computed, useTemplateRef } from "vue";
import { RouterLink, type RouteLocationRaw } from "vue-router";

defineOptions({ inheritAttrs: false });

const { mark, to, href, text, tip } = defineProps<{
    /** The answer in words; the slot draws one that is more than words. */
    text?: string | undefined;
    /** What the answer comes to, for the Simple page, whose rows have the width and whose reader has not met the words yet. */
    gloss?: string | undefined;
    /** What refines the answer, on its own hover card: a region, a host. */
    tip?: Tip | undefined;
    /** `pencil` changes it here, `chevron-right` opens its page, `external-link` leaves. Left out, the answer is only read. */
    mark?: IconName | undefined;
    to?: RouteLocationRaw;
    href?: string;
    /** What the press does, for a reader who does not see the mark. */
    verb?: string;
}>();

const as = computed(() => {
    if (mark === undefined) {
        return `span`;
    }
    return to !== undefined ? RouterLink : href !== undefined ? `a` : `button`;
});
const target = computed(() => {
    if (mark === undefined) {
        return {};
    }
    return to !== undefined ? { to } : href !== undefined ? { href, target: `_blank`, rel: `noopener` } : { type: `button` as const };
});

// The press fills the row past the name through an overlay, so a link in the aside can stand above it as a press of its own.
const PRESS = `cursor-pointer text-left outline-none after:absolute after:inset-y-0 after:-inset-x-2 after:rounded-md after:transition-colors hover:after:bg-content/5 focus-visible:after:ring-2 focus-visible:after:ring-accent`;
// The answer never runs under the mark at the row's end.
const ROOM = `max-w-[calc(100%-1.25rem)]`;

const pressed = useTemplateRef<HTMLElement>(`pressed`);
defineExpose({ pressed });
</script>

<template>
    <component :is="as" ref="pressed" v-bind="{ ...target, ...$attrs }" class="group/value flex min-w-0 items-center" :class="mark ? [PRESS, ROOM] : ``" v-tooltip.top="tip">
        <span class="min-w-0 truncate" v-tooltip.overflow="text"><slot>{{ text }}</slot></span>
        <span v-if="gloss" class="ms-2 hidden min-w-0 shrink-9999 truncate text-muted @md/setting:block">{{ gloss }}</span>
        <span v-if="mark && verb" class="sr-only">{{ verb }}</span>
        <Icon
            v-if="mark"
            :name="mark"
            class="absolute inset-y-0 end-0 my-auto text-2xs text-subtle opacity-50 transition-opacity group-hover/value:opacity-100 group-focus-visible/value:opacity-100"
            aria-hidden="true"
        />
    </component>
    <!-- Above the press only where it is a link; anywhere else a click on it is the row's. -->
    <span
        v-if="$slots[`aside`]"
        class="pointer-events-none relative z-1 flex min-w-0 items-center text-2xs text-muted [&_a]:pointer-events-auto"
        :class="[mark ? `me-5` : ``, gloss ? `ms-2` : ``]"
        ><slot name="aside"
    /></span>
</template>
