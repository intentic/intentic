<!-- A page in the history: when, its site's icon and its name, with what was searched for of it in bold. Where that is not in the
     name but in its address, the address stands in the site's place and says so. -->
<script setup lang="ts">
import { Icon, ui } from "@intentic/ui";
import { formatClock } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { siteOf } from "../../../features/browsers/bookmarks/bookmarkTree";
import { segmentsOf, shownAddress } from "../../../features/browsers/omnibox/rank";
import type { HistoryRow } from "./historyRows";

const { row, icon, words, open } = defineProps<{
    row: HistoryRow;
    icon: string | undefined;
    words: readonly string[];
    /** It is in a tab behind, which is gone to. */
    open: boolean;
}>();
const emit = defineEmits<{ remove: [] }>();

const t = useT();
const address = computed(() => shownAddress(row.latest.url));
const name = computed(() => segmentsOf(row.latest.title ?? address.value, words));
const where = computed(() => {
    const { title, url } = row.latest;
    if (title === undefined) {
        return [];
    }
    const lower = title.toLowerCase();
    return segmentsOf(words.every((word) => lower.includes(word)) ? siteOf(url) : address.value, words);
});
</script>

<template>
    <time class="w-(--clock) shrink-0 text-2xs whitespace-nowrap text-subtle tabular-nums">{{ formatClock(row.at) }}</time>
    <span class="flex size-4 shrink-0 items-center justify-center text-subtle" aria-hidden="true">
        <img v-if="icon" :src="icon" alt="" draggable="false" class="size-4 rounded-sm object-contain" />
        <Icon v-else name="globe" class="text-2xs" />
    </span>
    <span class="flex min-w-0 flex-1 items-center gap-2" :title="row.latest.url">
        <span class="truncate text-content" data-history-name>
            <template v-for="(segment, nth) in name" :key="nth">
                <b v-if="segment.match" class="font-semibold">{{ segment.text }}</b>
                <template v-else>{{ segment.text }}</template>
            </template>
        </span>
        <span v-if="where.length > 0" class="max-w-2/5 shrink-0 truncate text-2xs text-subtle @max-md:max-w-1/3">
            <template v-for="(segment, nth) in where" :key="nth">
                <b v-if="segment.match" class="font-semibold text-muted">{{ segment.text }}</b>
                <template v-else>{{ segment.text }}</template>
            </template>
        </span>
        <span v-if="open" :class="ui.chip({ size: `sm` }, `shrink-0 text-content @max-md:hidden`)">{{ t(`browsers.omnibox.switchToTab`) }}</span>
    </span>
    <button
        type="button"
        tabindex="-1"
        :class="ui.iconButton({ size: `sm`, round: true }, `shrink-0 opacity-0 group-aria-selected/open:opacity-100 pointer-coarse:opacity-100`)"
        :aria-label="t(`browsers.omnibox.remove`)"
        v-tooltip.bottom="t(`ui.action.remove`)"
        @click.stop="emit(`remove`)"
        @pointerdown.stop
    >
        <Icon name="times" class="text-3xs" />
    </button>
</template>
