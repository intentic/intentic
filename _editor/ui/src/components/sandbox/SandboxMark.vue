<!-- A SANDBOX BY ITS ADDRESS ALONE, for what records only where it came from (a stack's deploy, a task handed over): its
     logo, its name on a hover. The caller holds an address and never the account's list (lib/address/sandboxFace.ts). A
     sandbox without a logo, or whose logo does not draw, is its initial; one this reader does not know is a plain server. -->
<script setup lang="ts">
import { computed } from "vue";
import { useT } from "../../i18n/index.js";
import { sandboxFaceOf } from "../../lib/address/sandboxFace.js";
import SandboxLogo from "./SandboxLogo.vue";

const { url, size } = defineProps<{
    /** The sandbox's address as it was recorded; undefined for one known only to be another. */
    url?: string;
    /** Pixels. */
    size: number;
}>();

const t = useT();
const face = computed(() => sandboxFaceOf(url));
const label = computed(() => face.value?.name ?? t(`ui.sandboxMark.another`));
</script>

<template>
    <span class="inline-flex shrink-0" role="img" :aria-label="label" v-tooltip.top="label">
        <SandboxLogo :size="size" :image="face?.image" :name="face?.name" plated class="rounded" />
    </span>
</template>
