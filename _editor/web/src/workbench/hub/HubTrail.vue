<!-- Where a page opened from inside a hub's section stands: that section, as the way back to it, then the page's own name,
     which the index does not show. -->
<script setup lang="ts">
import { Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { RouteLocationRaw } from "vue-router";

const { named = false } = defineProps<{
    /** The section the page was opened from. */
    from: string;
    to: RouteLocationRaw;
    page: string;
    /** The section is named right above (a narrow pane's switcher): the way back is an arrow, not its name again. */
    named?: boolean;
}>();

const t = useT();
</script>

<template>
    <nav class="flex min-h-8 min-w-0 items-center gap-1.5 px-1 text-sm" :aria-label="t(`shell.hubLayout.trail`)" data-hub-trail>
        <RouterLink v-if="named" :to="to" :class="ui.iconButton({ size: `md` }, `-ml-1 shrink-0`)" :aria-label="t(`shell.hubLayout.backTo`, { title: from })">
            <Icon name="arrow-left" />
        </RouterLink>
        <template v-else>
            <RouterLink :to="to" :class="ui.textButton({ tone: `quiet`, inline: true }, `flex min-h-8 shrink-0 items-center`)">{{ from }}</RouterLink>
            <Icon name="chevron-right" class="shrink-0 text-2xs text-subtle" aria-hidden="true" />
        </template>
        <span class="min-w-0 truncate font-medium text-content" aria-current="page">{{ page }}</span>
    </nav>
</template>
