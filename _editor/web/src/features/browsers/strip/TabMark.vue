<!-- WHAT A TAB IS, BY ITS MARK, away from the strip: its site's icon, its sandbox's logo, or its glyph. -->
<script setup lang="ts">
import { SandboxLogo } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import type { StripTab } from "../stripTab";

defineProps<{ tab: Pick<StripTab, `favicon` | `place` | `icon`>; large?: boolean }>();
</script>

<template>
    <span class="flex shrink-0 items-center justify-center" :class="large ? `size-6 text-xl` : `size-4 text-2xs`" aria-hidden="true">
        <img v-if="tab.favicon !== undefined" :src="tab.favicon" alt="" draggable="false" class="size-full object-contain" />
        <span v-else-if="tab.place !== undefined" class="flex size-full items-center justify-center overflow-hidden rounded-sm text-3xs">
            <SandboxLogo :image="tab.place.image" :name="tab.place.name" />
        </span>
        <Icon v-else :name="tab.icon" />
    </span>
</template>
