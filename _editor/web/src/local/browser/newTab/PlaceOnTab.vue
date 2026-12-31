<!-- A place of this PC's on a new tab, where a program would stand and as large: its files, its settings. -->
<script setup lang="ts">
import { Icon, type IconName } from "@intentic/ui";
import { wantsNewTab } from "../../../features/browsers/bookmarks/bookmarkTree";

const { icon, image, name, whole } = defineProps<{
    icon: IconName;
    /** A picture of its own, in the place of that. */
    image?: string | undefined;
    name: string;
    /** Where it is, for a name that does not say. */
    whole?: string | undefined;
}>();
const emit = defineEmits<{ open: [newTab: boolean] }>();
</script>

<template>
    <button
        type="button"
        class="tab-place mx-1 flex w-28 cursor-pointer flex-col items-center gap-2.5 rounded-2xl px-1.5 py-2 focus-visible:outline-2 focus-visible:outline-primary-500"
        @click="(event) => emit(`open`, wantsNewTab(event))"
    >
        <span class="tab-place-mark flex size-12 items-center justify-center rounded-2xl bg-card text-lg text-content" aria-hidden="true">
            <img v-if="image" :src="image" alt="" class="size-6 object-contain" />
            <Icon v-else :name="icon" />
        </span>
        <span v-tooltip.bottom="whole === name ? undefined : whole" class="max-w-full truncate text-xs text-content">{{ name }}</span>
    </button>
</template>

<style scoped>
.tab-place-mark {
    box-shadow: var(--wallpaper-card-drop, 0 1px 2px rgb(0 0 0 / 0.08));
    transition: transform 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.tab-place:hover .tab-place-mark {
    transform: translateY(-2px);
}

.tab-place:active .tab-place-mark {
    transform: scale(0.96);
}

:root[data-motion="reduced"] .tab-place-mark {
    transition: none;
}
</style>
