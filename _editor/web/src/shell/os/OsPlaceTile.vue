<!-- A SANDBOX ON A BAR, its logo to press: Intentic OS's bar (OsBar.vue) and the left end of Intentic Browser's strip
     (local/browser/places/BrowserPlaces.vue) draw the same one. What waits for its reader there is a small count in the upper right
     corner, and whether it is awake a dot in the lower right, neither ever dimmed. The logo's strength is the only thing
     that says which one is gone into; one that cannot be reached now is fainter still, and grey. One in a window of its own
     (`out`, the strip's alone) has a ring round it, lit while that window has the keyboard. -->
<script setup lang="ts">
import { SandboxLogo } from "@intentic/ui";
import type { ViewBadge } from "@intentic/extension-api";
import { fadedPresence, type SandboxPresence } from "../../client/sandbox/wake/sandboxPresence";
import SandboxPresenceDot from "../../components/rail/SandboxPresenceDot.vue";
import ViewBadgeChip from "../../workbench/views/ViewBadgeChip.vue";

const { presence, current, out } = defineProps<{
    name: string;
    image: string | null;
    presence: SandboxPresence | undefined;
    badge: ViewBadge | undefined;
    current: boolean;
    out?: `apart` | `front` | undefined;
}>();
</script>

<template>
    <button
        type="button"
        class="os-place-tile group relative flex shrink-0 items-center justify-center rounded-md"
        :aria-current="current ? `true` : undefined"
        :data-out="out"
    >
        <!-- The logo alone is dimmed, so the count and the dot beside it keep their full colour. -->
        <span
            class="icon-rail-picture flex items-center justify-center overflow-hidden rounded transition-opacity"
            :class="
                fadedPresence(presence)
                    ? `opacity-30 grayscale`
                    : current || out !== undefined
                      ? `opacity-100`
                      : `opacity-45 group-hover:opacity-100 group-focus-visible:opacity-100`
            "
        >
            <SandboxLogo :image="image" :name="name" />
        </span>
        <ViewBadgeChip :badge="badge" class="icon-rail-mark os-place-mark pointer-events-none absolute" aria-hidden="true" />
        <SandboxPresenceDot :presence="presence" class="os-place-presence" />
    </button>
</template>

<style scoped>
/* The rail's measure, but not `.icon-rail-tile`, whose hover and pick the skins paint a ground on (sanctum.css, silver.css,
   with !important): here the mark's strength is the only state. */
.os-place-tile {
    width: var(--icon-rail-tile-size);
    height: var(--icon-rail-tile-size);
}

.os-place-tile[data-out] {
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--color-content) 45%, transparent);
    transition: box-shadow 160ms ease;
}

.os-place-tile[data-out="front"] {
    box-shadow: inset 0 0 0 1px var(--color-primary-500);
}

.os-place-tile:focus-visible {
    outline: 2px solid var(--color-primary-500);
    outline-offset: -2px;
}

/* The count in the tile's upper right corner, inside the tile with its ring, since the strip clips what stands out: tighter
   than the chip's own measures (ViewBadgeChip.vue, 1.6em with a 2px ring), which a bar has no room for. Unlayered, so these
   win over the chip's utilities. */
.os-place-mark {
    top: 1px;
    right: 1px;
    height: 1.4em;
    min-width: 1.4em;
    padding-inline: 0.2em;
    --tw-ring-shadow: 0 0 0 1px var(--ui-tile-ground);
}

/* The presence dot in the lower right, as close to the corner as the count above it. */
.os-place-presence {
    bottom: 1px;
    right: 1px;
}
</style>
