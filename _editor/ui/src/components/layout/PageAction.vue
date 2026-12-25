<!-- PageHeader actions contain one labelled commit button. -->

<script setup lang="ts">
import Button from "../primitives/Button.vue";
import { computed } from "vue";
import { ui } from "../../lib/ui.js";
import Icon from "../primitives/Icon.vue";
import type { IconName } from "../../icons/iconSets.js";
import { isTip } from "../../lib/tipText.js";
import type { TooltipValue } from "../../lib/tooltip.js";

// `primary` lives only in the non-link half: a link is never the call to action, so this is a type error.
const { href, hint, label, quiet } = defineProps<
    {
        // What the action does, imperative; on a quiet control it's the tooltip and accessible name, not a word.
        label: string;
        // On a link, the destination's own mark (GitHub's mark for GitHub, etc.), not a generic arrow.
        icon: IconName;
        // What the label has no room for. Absent is the common case: a self-explaining action earns no tooltip.
        hint?: TooltipValue;
        disabled?: boolean;
    } & (
        | {
              // Draw the icon alone. Implied by `href`, since leaving is never the loud thing a page does.
              quiet?: boolean;
              // The page's one call to action; everything else is secondary.
              primary?: boolean;
              href?: never;
          }
        // Leaves the app; opens in a new tab since the page behind it is the one the user is working in.
        | { href: string; quiet?: never; primary?: never }
    )
>();

const iconOnly = computed(() => quiet === true || href !== undefined);
// With no visible label the tooltip carries both halves, because it is the only place either one is said: the label
// heads a card and a string hint closes it. A tip hint already has its own headline, so it stands as it is.
const tooltip = computed((): TooltipValue => {
    if (!iconOnly.value) {
        return hint;
    }
    if (isTip(hint)) {
        return hint;
    }
    return hint === undefined || hint === false || hint === null || hint === `` ? label : { title: label, note: hint };
});
</script>

<template>
    <!-- In a column's top bar (`.view-header`) the glyph takes the bar's control height, h-7, so the bar keeps its own. -->
    <component
        :is="href === undefined ? `button` : `a`"
        v-if="iconOnly"
        :type="href === undefined ? `button` : undefined"
        :class="ui.iconButton({ size: `lg` }, `ui-off text-base disabled:pointer-events-none aria-disabled:pointer-events-none in-[.view-header]:size-7 in-[.view-header]:text-sm`)"
        :disabled="href === undefined ? disabled : undefined"
        :aria-disabled="href !== undefined && disabled ? `true` : undefined"
        :tabindex="href !== undefined && disabled ? -1 : undefined"
        :aria-label="label"
        v-tooltip.bottom="tooltip"
        :href="disabled ? undefined : href"
        :target="href === undefined ? undefined : `_blank`"
        :rel="href === undefined ? undefined : `noopener`"
    >
        <Icon :name="icon" />
    </component>
    <Button v-else :label="label" size="small" :tier="primary ? `accent` : `boring`" :disabled="disabled" v-tooltip.bottom="tooltip">
        <template #icon><Icon :name="icon" /></template>
    </Button>
</template>
