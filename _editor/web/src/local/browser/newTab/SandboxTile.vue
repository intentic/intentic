<!-- ONE OF THE PERSON'S SANDBOXES ON A NEW TAB (components/rail/SandboxPlate.vue): pressed, it is a tab. The pin at its
     corner, there while it is pointed at and for as long as it is pinned, holds that tab at the strip's start on every
     computer the person signs in on. The one this PC came with stands there on this PC whatever they pinned, so it has none
     here. -->
<script setup lang="ts">
import { Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { LocalBrowserListed } from "../../../app/environments/localHost";
import SandboxPlate from "../../../components/rail/SandboxPlate.vue";
import { plateStanding } from "../../../features/sandbox/gates/switcherRows";

const { box, index } = defineProps<{
    box: LocalBrowserListed;
    /** Its place in the person's list, which Alt+1–9 counts. */
    index: number;
}>();

const emit = defineEmits<{ open: []; pin: [on: boolean] }>();

const t = useT();
const pinWords = computed(() => (box.pinned === true ? t(`local.browser.newTab.unpin`, { name: box.name }) : t(`local.browser.newTab.pin`, { name: box.name })));
</script>

<template>
    <div class="sandbox-tile group relative w-28">
        <SandboxPlate
            :image="box.image ?? null"
            :name="box.name"
            :presence="box.presence"
            :waits="(box.needsYou ?? 0) > 0"
            :standing="plateStanding(box)"
            v-tooltip.top="index < 9 ? t(`local.browser.sandboxShortcut`, { number: index + 1 }) : undefined"
            @click="emit(`open`)"
        />
        <button
            v-if="box.own !== true"
            type="button"
            :class="ui.iconButton({ round: true, float: true }, `sandbox-tile-pin absolute top-1 left-1/2 transition-opacity focus-visible:opacity-100 pointer-coarse:opacity-100`, box.pinned === true ? `text-link` : `opacity-0 group-hover:opacity-100`)"
            :aria-label="pinWords"
            :aria-pressed="box.pinned === true"
            v-tooltip.top="pinWords"
            @click="emit(`pin`, box.pinned !== true)"
        >
            <Icon name="pin" />
        </button>
    </div>
</template>

<style scoped>
/* On the plate's upper right corner, which is 1.75rem right of the tile's middle. */
.sandbox-tile-pin {
    margin-inline-start: 1rem;
    box-shadow: var(--wallpaper-card-drop, 0 1px 2px rgb(0 0 0 / 0.08));
}
</style>
