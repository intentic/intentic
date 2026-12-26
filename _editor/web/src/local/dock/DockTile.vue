<!-- ONE THING IN THE DOCK, a square as large as it is said to be: a sandbox's logo on its plate, a view's glyph on glass, an
     app's own picture. A dot under it says it is open, a longer one that it is what the screen shows. -->
<script setup lang="ts">
import { initialsOf, SandboxLogo } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { isIconName } from "@intentic/ui/icons";
import { computed } from "vue";
import type { SandboxPresence } from "../../client/sandbox/wake/sandboxPresence";
import { fadedPresence } from "../../client/sandbox/wake/sandboxPresence";
import SandboxPresenceDot from "../../components/rail/SandboxPresenceDot.vue";
import ViewBadgeChip from "../../workbench/views/ViewBadgeChip.vue";
import type { DockThing } from "./dockThings";

const { thing, size, open, front } = defineProps<{
    thing: DockThing;
    size: number;
    open?: boolean;
    front?: boolean;
}>();

const px = (share: number): string => `${size * share}px`;
const glyph = computed(() => (thing.kind === `view` && thing.icon !== undefined && isIconName(thing.icon) ? thing.icon : undefined));
const presence = computed<SandboxPresence | undefined>(() => (thing.kind === `logo` ? thing.presence : undefined));
</script>

<template>
    <span class="dock-tile relative block shrink-0" :data-kind="thing.kind" :style="{ width: `${size}px`, height: `${size}px` }">
        <span
            class="dock-tile-plate flex size-full items-center justify-center overflow-hidden"
            :style="{ borderRadius: px(0.24), ...(thing.kind === `app` ? { backgroundColor: thing.color } : {}) }"
        >
            <SandboxLogo
                v-if="thing.kind === `logo`"
                :image="thing.image ?? null"
                :name="thing.label"
                :style="{ padding: px(0.13), fontSize: px(0.42) }"
                :class="fadedPresence(thing.presence) ? `opacity-50 grayscale` : ``"
            />
            <img
                v-else-if="thing.kind === `app` && thing.image !== undefined"
                :src="thing.image"
                alt=""
                class="size-full object-cover"
                draggable="false"
            />
            <Icon v-else-if="glyph !== undefined" :name="glyph" class="text-content" :style="{ fontSize: px(0.46) }" />
            <span
                v-else
                class="font-semibold leading-none"
                :class="thing.kind === `app` ? `text-white` : `text-content`"
                :style="{ fontSize: px(0.36) }"
            >
                {{ initialsOf(thing.label) }}
            </span>
        </span>
        <template v-if="thing.kind === `logo`">
            <ViewBadgeChip v-if="(thing.needsYou ?? 0) > 0" :badge="{ count: thing.needsYou ?? 0 }" class="dock-badge absolute" />
            <SandboxPresenceDot v-else :presence="presence" />
        </template>
        <span v-if="open" class="dock-dot absolute rounded-full" :class="front ? `is-front` : ``"></span>
    </span>
</template>

<style scoped>
/* A mark's size, whatever the reader's text is: the tile it stands on is in the screen's own pixels. */
.dock-tile {
    --icon-rail-mark-size: 11px;
    --ui-tile-ground: var(--color-card);
}

.dock-badge {
    top: -4px;
    right: -4px;
    font-size: 10px;
}

.dock-tile-plate {
    box-shadow:
        inset 0 0 0 1px rgb(255 255 255 / 0.14),
        0 1px 2px rgb(0 0 0 / 0.22);
}

[data-kind="logo"] > .dock-tile-plate {
    background: var(--color-card);
}

[data-kind="view"] > .dock-tile-plate {
    background: linear-gradient(rgb(255 255 255 / 0.62), rgb(255 255 255 / 0.4));
    box-shadow:
        inset 0 1px 0 rgb(255 255 255 / 0.7),
        0 1px 2px rgb(0 0 0 / 0.14);
}

:root[data-mode="dark"] [data-kind="view"] > .dock-tile-plate {
    background: linear-gradient(rgb(255 255 255 / 0.17), rgb(255 255 255 / 0.09));
    box-shadow:
        inset 0 1px 0 rgb(255 255 255 / 0.18),
        0 1px 2px rgb(0 0 0 / 0.3);
}

.dock-dot {
    bottom: -7px;
    left: 50%;
    width: 4px;
    height: 4px;
    translate: -50% 0;
    background: var(--color-content);
    opacity: 0.7;
    transition: width 180ms ease-out;
}

.dock-dot.is-front {
    width: 14px;
    opacity: 0.9;
}
</style>
