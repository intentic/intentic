<!-- WHERE THE DOCK WILL STAND, while a sandbox is carried and there is none yet: its glass along the bottom, and a place in it
     for the one carried, which is in it once it is let go over it. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import DockGlass from "./DockGlass.vue";
import { PAD, TILE } from "./dockLayout";
import type { DockThing } from "./dockThings";
import DockTile from "./DockTile.vue";

const { thing, over } = defineProps<{ thing: DockThing; over: boolean }>();

const t = useT();
</script>

<template>
    <div class="dock-landing pointer-events-none fixed inset-x-0 bottom-0 flex justify-center pb-2.5" role="status">
        <DockGlass
            class="flex items-center gap-3 transition-transform duration-150"
            :class="over ? `scale-105` : ``"
            :style="{ padding: `${PAD}px`, paddingInlineEnd: `${2 * PAD}px` }"
        >
            <DockTile v-if="over" :thing="thing" :size="TILE" />
            <span
                v-else
                class="block rounded-xl border-2 border-dashed border-content/35"
                :style="{ width: `${TILE}px`, height: `${TILE}px` }"
            ></span>
            <span class="text-sm font-medium text-content">{{ t(`local.dock.keep`) }}</span>
        </DockGlass>
    </div>
</template>

<style scoped>
.dock-landing {
    animation: dock-landing-up 260ms cubic-bezier(0.2, 0.9, 0.25, 1) backwards;
}

@keyframes dock-landing-up {
    from {
        translate: 0 100%;
    }
}

:root[data-motion="reduced"] .dock-landing {
    animation: none;
}
</style>
