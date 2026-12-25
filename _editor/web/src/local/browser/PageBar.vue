<!-- THE PAGE'S OWN PART OF THE BAR, after the address: what a sandbox says is to be pressed there for it, or the shortcuts a
     website's manifest names (the app's browser/bar.rs). The page says which things and what they are called; they are drawn
     here, with this browser's own controls and glyphs, and stand apart from the browser's own buttons by a hairline, so a page
     cannot put something there that looks like the browser speaking. One with no glyph this browser knows is its name, which
     gives way where the bar is narrow. -->
<script setup lang="ts">
import { type IconName, ui } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { isIconName } from "@intentic/ui/icons";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { LocalBrowserBarItem } from "../../app/environments/localHost";
import ViewBadgeChip from "../../workbench/views/ViewBadgeChip.vue";

const { items, of } = defineProps<{
    items: readonly LocalBrowserBarItem[];
    /** Whose they are: the sandbox, or the site. */
    of: string;
}>();
const emit = defineEmits<{ press: [item: string] }>();

const t = useT();
const glyphOf = ({ icon }: LocalBrowserBarItem): IconName | undefined => (icon !== undefined && isIconName(icon) ? icon : undefined);
const shown = computed(() => items.map((item) => ({ item, glyph: glyphOf(item) })));
const isNames = computed(() => shown.value.every(({ glyph }) => glyph === undefined));
</script>

<template>
    <div
        v-if="items.length > 0"
        role="toolbar"
        class="page-bar flex shrink-0 items-center gap-0.5"
        :class="isNames ? `@max-[56rem]/bar:hidden` : ``"
        :aria-label="t(`local.browser.pageBar`, { name: of })"
    >
        <button
            v-for="{ item, glyph } in shown"
            :key="item.id"
            type="button"
            :class="
                glyph === undefined
                    ? ui.textButton(
                          { tone: `quiet`, size: `xs`, flush: true },
                          `max-w-32 truncate rounded-full px-2.5 py-1 hover:bg-content/5 @max-[56rem]/bar:hidden`,
                      )
                    : ui.iconButton({ size: `md`, round: true, on: item.on === true }, `relative`)
            "
            :aria-label="glyph === undefined ? undefined : item.label"
            :aria-pressed="item.on === true ? true : undefined"
            v-tooltip.bottom="glyph === undefined ? undefined : item.label"
            @click="emit(`press`, item.id)"
        >
            <template v-if="glyph === undefined">{{ item.label }}</template>
            <Icon v-else :name="glyph" class="text-xs" />
            <ViewBadgeChip
                v-if="glyph !== undefined && (item.count ?? 0) > 0"
                :badge="{ count: item.count ?? 0 }"
                class="absolute -end-0.5 -top-0.5 text-3xs"
                aria-hidden="true"
            />
        </button>
        <span class="mx-1 h-4 w-px shrink-0 bg-line-strong" aria-hidden="true"></span>
    </div>
</template>

<style scoped>
/* The ring that sets a count off its glyph is the bar's own ground. */
.page-bar {
    --ui-tile-ground: var(--color-card);
}
</style>
