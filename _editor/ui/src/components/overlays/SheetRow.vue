<!-- One press in a phone's menu sheet (<ActionSheet>, <ContextMenu> on a phone): a thumb-high row, its glyph, words and the line under them. -->
<script setup lang="ts">
import { computed } from "vue";
import type { IconName } from "../../icons/iconSets.js";
import Icon from "../primitives/Icon.vue";

const {
    icon,
    danger = false,
    // Spelled out: Vue reads an absent boolean as false, and an absent tick is not an empty one.
    checked = undefined,
    mark = false,
    opens = false,
    href,
} = defineProps<{
    label: string;
    icon?: IconName | undefined;
    /** The line under the label: what the press comes to. */
    note?: string | undefined;
    danger?: boolean | undefined;
    disabled?: boolean | undefined;
    /** On or off, for a row that is a choice; the tick stands where a press's glyph does. */
    checked?: boolean | undefined;
    /** Keeps the glyph's column on a row without one, where the rows beside it have theirs. */
    mark?: boolean;
    /** Opens more rows rather than doing something. */
    opens?: boolean;
    /** The row is a link: the browser's own ways to open one work on it. */
    href?: string | undefined;
    target?: string | undefined;
}>();

const marked = computed(() => mark || icon !== undefined || checked !== undefined);
</script>

<template>
    <component
        :is="href === undefined ? `button` : `a`"
        :type="href === undefined ? `button` : undefined"
        :href="href"
        :target="href === undefined ? undefined : target"
        :role="checked === undefined ? `menuitem` : `menuitemcheckbox`"
        :aria-checked="checked"
        :aria-haspopup="opens ? `menu` : undefined"
        :disabled="href === undefined ? disabled === true : undefined"
        :aria-disabled="disabled === true ? `true` : undefined"
        class="ui-row-select ui-off flex min-h-12 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors active:bg-overlay"
        :class="danger ? `text-danger` : `text-content`"
    >
        <span v-if="marked" class="flex w-5 shrink-0 justify-center text-base" :class="danger ? `` : `text-muted`">
            <Icon v-if="checked === true" name="check" class="text-accent" />
            <Icon v-else-if="icon !== undefined && checked === undefined" :name="icon" />
        </span>
        <span class="min-w-0 flex-1 break-words">
            {{ label }}
            <span v-if="note !== undefined" class="mt-0.5 block text-xs text-muted">{{ note }}</span>
        </span>
        <Icon v-if="opens" name="chevron-right" class="shrink-0 text-xs text-subtle" />
    </component>
</template>
