<!-- How one piece of a finished request ended: whose sandbox, and one word. -->
<script setup lang="ts">
import { Icon, SandboxLogo } from "@intentic/ui";
import { computed } from "vue";
import type { HomeLane } from "../../../models/home/requests/homeLanes";
import { laneLook } from "./laneLook";
import { useLaneSandbox } from "./laneSandbox";

const { lane } = defineProps<{ lane: HomeLane }>();
const box = useLaneSandbox(() => lane);
const look = computed(() => laneLook(lane));
</script>

<template>
    <span class="flex min-w-0 items-center gap-1.5">
        <SandboxLogo v-if="box" :size="14" :image="box.image" :name="box.name" class="shrink-0" />
        <Icon v-else name="subagents" class="shrink-0 text-2xs text-subtle" />
        <span class="truncate">{{ box?.name ?? lane.title }}</span>
        <span class="shrink-0" :class="look.ink">{{ look.label }}</span>
    </span>
</template>
