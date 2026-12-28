<!-- What leads a row or a card that is no post: the face of the role it acts as, else the rail's glyph for its kind. -->
<script setup lang="ts">
import { Icon, type IconName, RoleFace } from "@intentic/extension-ui";
import { markBox } from "./markBox";

const { icon, actsAs, size, idle = false } = defineProps<{
    icon: IconName;
    actsAs?: string | undefined;
    size: number;
    /** A finished item's, which nothing can be done with. */
    idle?: boolean;
}>();
</script>

<template>
    <!-- Hidden: the role is said in words on the line under the title, and a face's own label ran in front of the row's name. -->
    <span aria-hidden="true" class="flex shrink-0 items-center justify-center" :class="[{ 'opacity-60': idle }, actsAs ? `` : `rounded-md bg-overlay text-xs text-muted`]" :style="markBox(size)">
        <RoleFace v-if="actsAs" :role="{ id: actsAs }" :size="size" class="h-full w-full" />
        <Icon v-else :name="icon" />
    </span>
</template>
