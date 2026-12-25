<!-- ONE OF THE PERSON'S SANDBOXES ON A NEW TAB: its logo, its name, and one line of how it stands, the most pressing thing
     first (what waits for the reader, then its agents at work, then whether it is awake). It stands on the wallpaper as a
     program does on a desktop; pressed, it is a tab. -->
<script setup lang="ts">
import { SandboxLogo } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { LocalBrowserListed } from "../../../app/environments/localHost";
import { fadedPresence } from "../../../client/sandbox/wake/sandboxPresence";
import SandboxPresenceDot from "../../../components/rail/SandboxPresenceDot.vue";
import { presenceWords } from "../../../features/sandbox/gates/switcherRows";

const { box, index } = defineProps<{
    box: LocalBrowserListed;
    /** Its place in the person's list, which Alt+1–9 counts. */
    index: number;
}>();

const t = useT();
const waits = computed(() => (box.needsYou ?? 0) > 0);
const standing = computed(() => {
    const { needsYou = 0, working = 0, presence } = box;
    if (needsYou > 0) {
        return t(`home.otherSandboxes.needing`, { count: needsYou }, needsYou);
    }
    return presence === `working` && working > 0 ? t(`shell.os.inbox.working`, { count: working }, working) : presenceWords(presence);
});
</script>

<template>
    <button
        type="button"
        class="sandbox-tile group flex w-28 cursor-pointer flex-col items-center gap-2 rounded-2xl px-1.5 py-2.5 focus-visible:outline-2 focus-visible:outline-primary-500"
        v-tooltip.top="index < 9 ? t(`local.browser.sandboxShortcut`, { number: index + 1 }) : undefined"
    >
        <span class="sandbox-tile-plate flex size-14 items-center justify-center overflow-hidden rounded-2xl bg-card p-2 text-lg">
            <SandboxLogo :image="box.image ?? null" :name="box.name" :class="fadedPresence(box.presence) ? `opacity-40 grayscale` : ``" />
        </span>
        <span class="flex w-full flex-col items-center gap-0.5">
            <span class="max-w-full truncate text-xs font-medium text-content">{{ box.name }}</span>
            <!-- Its height kept while nothing is known, so the row does not move as each is heard of. -->
            <span class="flex h-4 max-w-full items-center gap-1.5 text-2xs" :class="waits ? `font-medium text-link` : `text-muted`">
                <SandboxPresenceDot v-if="!waits" :presence="box.presence" class="sandbox-tile-dot shrink-0" />
                <span class="truncate first-letter:uppercase">{{ standing }}</span>
            </span>
        </span>
    </button>
</template>

<style scoped>
/* The dot stands in a line of words here, not on a logo's corner. */
.sandbox-tile-dot {
    position: static;
    --icon-rail-mark-size: calc(0.4375rem / var(--ui-text-scale));
}

.sandbox-tile-plate {
    box-shadow: var(--wallpaper-card-drop, 0 1px 2px rgb(0 0 0 / 0.08));
    transition: transform 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.sandbox-tile:hover .sandbox-tile-plate {
    transform: translateY(-2px);
}

.sandbox-tile:active .sandbox-tile-plate {
    transform: scale(0.96);
}

:root[data-motion="reduced"] .sandbox-tile-plate {
    transition: none;
}
</style>
