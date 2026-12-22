<!-- Who sent it, as a face: the source's own picture when it gave one (a publication's logo), else the face its key, its
     byline or its source is drawn as (sandbox-contract ids/key-face), never the same for two signers. A byline wears its publication's logo
     on the corner, so a person and where they wrote are read together. -->
<script setup lang="ts">
import { Avatar } from "@intentic/extension-ui";
import { computed } from "vue";
import type { Face } from "./envelope";
import { faceOfHash } from "@intentic/sandbox-contract/ids/key-face";

const { face, size = 40 } = defineProps<{ face: Face; size?: number }>();
const picture = computed(() => face.image ?? faceOfHash(face.seed));
</script>

<template>
    <span class="relative shrink-0 self-start">
        <Avatar :size :name="face.name" :src="picture" />
        <img
            v-if="face.badge !== undefined"
            :src="face.badge"
            alt=""
            loading="lazy"
            decoding="async"
            referrerpolicy="no-referrer"
            class="absolute -right-1 -bottom-1 size-4 rounded-full bg-card object-cover ring-2 ring-card"
        />
    </span>
</template>
