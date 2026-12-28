<!-- THE PAGE'S OWN PART OF THE BAR, after the address: what a sandbox has to be pressed, read and chosen from there, or the
     shortcuts a website's manifest names (the app's browser/bar.rs). The page says which things and what they are called; they
     are drawn here (BarPart.vue) and stand apart from the browser's own buttons by a hairline, so a page cannot put something
     there that looks like the browser speaking. What there is no room for is listed under one button (barLayout.ts), except a
     website's shortcuts, which are its own to show and give way to its address. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { LocalBrowserBarItem } from "../../../app/environments/localHost";
import BarMore from "./BarMore.vue";
import BarPart from "./BarPart.vue";
import { fitted } from "./barLayout";

const { items, of, room, site, gone } = defineProps<{
    items: readonly LocalBrowserBarItem[];
    /** Whose they are: the sandbox, or the site. */
    of: string;
    /** How much of the bar they have, in rem. */
    room: number;
    /** They are a website's. */
    site: boolean;
    /** Their page is being loaded again (heldBar.ts). */
    gone: boolean;
}>();
const emit = defineEmits<{ press: [item: string, from: Element]; choose: [item: string, choice: string] }>();

const t = useT();
const all = computed(() => (gone ? items.map((item) => ({ ...item, off: true })) : items));
const fit = computed(() => fitted(all.value, room));
const more = computed(() => (site ? [] : fit.value.more));
</script>

<template>
    <div
        v-if="fit.shown.length + more.length > 0"
        role="toolbar"
        class="page-bar flex shrink-0 items-center gap-0.5"
        :aria-label="t(`local.browser.pageBar`, { name: of })"
    >
        <BarPart
            v-for="{ item, unfolded } in fit.shown"
            :key="item.id"
            :item="item"
            :unfolded="unfolded"
            @press="(from) => emit(`press`, item.id, from)"
            @choose="(choice) => emit(`choose`, item.id, choice)"
        />
        <BarMore
            v-if="more.length > 0"
            :items="more"
            :of="of"
            @press="(item, from) => emit(`press`, item, from)"
            @choose="(item, choice) => emit(`choose`, item, choice)"
        />
        <span class="mx-1 h-4 w-px shrink-0 bg-line-strong" aria-hidden="true"></span>
    </div>
</template>

<style scoped>
/* The ring that sets a count off its glyph is the bar's own ground. */
.page-bar {
    --ui-tile-ground: var(--color-card);
}
</style>
