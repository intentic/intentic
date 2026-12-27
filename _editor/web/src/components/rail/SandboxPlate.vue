<!-- ONE OF THE PERSON'S SANDBOXES TO OPEN, on the wallpaper as a program stands on a desktop: its logo on a plate, its name,
     and one line of how it stands (`standing`, features/sandbox/gates/switcherRows.ts). A new tab of Intentic Browser and
     the Home that asks which one to open (features/home/HomePick.vue) draw the same one, so a person learns it once. The
     press, and what else stands at its corner, are the call site's. -->
<script setup lang="ts">
import { SandboxLogo } from "@intentic/ui";
import { fadedPresence, type SandboxPresence } from "../../client/sandbox/wake/sandboxPresence";
import SandboxPresenceDot from "./SandboxPresenceDot.vue";

const { image, name, presence, waits, standing } = defineProps<{
    image: string | null;
    name: string;
    presence: SandboxPresence | undefined;
    /** Something in it waits for the reader, which its line then says instead of whether it is awake. */
    waits: boolean;
    /** None while nothing is known of it. */
    standing: string | undefined;
}>();
</script>

<template>
    <button
        type="button"
        class="sandbox-plate flex w-full cursor-pointer flex-col items-center gap-2 rounded-2xl px-1.5 py-2.5 focus-visible:outline-2 focus-visible:outline-primary-500"
    >
        <span class="sandbox-plate-logo flex size-14 items-center justify-center overflow-hidden rounded-2xl bg-card p-2 text-lg">
            <SandboxLogo :image="image" :name="name" :class="fadedPresence(presence) ? `opacity-40 grayscale` : ``" />
        </span>
        <span class="flex w-full flex-col items-center gap-0.5">
            <span class="max-w-full truncate text-xs font-medium text-content">{{ name }}</span>
            <!-- Its height kept while nothing is known, so the row does not move as each is heard of. -->
            <span class="flex h-4 max-w-full items-center gap-1.5 text-2xs" :class="waits ? `font-medium text-link` : `text-muted`">
                <SandboxPresenceDot v-if="!waits" :presence="presence" class="sandbox-plate-dot shrink-0" />
                <span class="truncate first-letter:uppercase">{{ standing }}</span>
            </span>
        </span>
    </button>
</template>

<style scoped>
/* The dot stands in a line of words here, not on a logo's corner. */
.sandbox-plate-dot {
    position: static;
    --icon-rail-mark-size: calc(0.4375rem / var(--ui-text-scale));
}

.sandbox-plate-logo {
    box-shadow: var(--wallpaper-card-drop, 0 1px 2px rgb(0 0 0 / 0.08));
    transition: transform 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.sandbox-plate:hover .sandbox-plate-logo {
    transform: translateY(-2px);
}

.sandbox-plate:active .sandbox-plate-logo {
    transform: scale(0.96);
}

:root[data-motion="reduced"] .sandbox-plate-logo {
    transition: none;
}
</style>
