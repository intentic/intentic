<!-- WHAT A SANDBOX'S TILE WEARS on a rail unrolled onto every sandbox: its logo, faded only while it cannot be reached
     now (client/sandbox/wake/sandboxPresence.ts `fadedPresence`), the count of what waits for the reader in the upper
     right corner (`count`), and in the lower right whether it is awake, or whatever outranks that (`mark`). One face for
     the workspace's rail (features/home/HomeSandboxes.vue) and This computer's (local/LocalMasterRail.vue), which show one
     after the other in the same frame: as two copies of it, This computer's never learned the dot. The call site is the
     tile: a button with this inside it. -->
<script setup lang="ts">
import { SandboxLogo } from "@intentic/ui";
import { fadedPresence, type SandboxPresence } from "../../client/sandbox/wake/sandboxPresence";
import SandboxPresenceDot from "./SandboxPresenceDot.vue";

const { image, name, presence } = defineProps<{
    image: string | null;
    name: string;
    presence: SandboxPresence | undefined;
}>();
</script>

<template>
    <span
        class="icon-rail-picture pointer-events-none flex items-center justify-center overflow-hidden rounded-md"
        :class="{ 'opacity-40 grayscale': fadedPresence(presence) }"
    >
        <SandboxLogo :image="image" :name="name" class="pointer-events-none rounded-md" />
    </span>
    <slot name="count" />
    <slot name="mark"><SandboxPresenceDot :presence="presence" /></slot>
</template>
