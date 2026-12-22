<!-- Anything that is neither a post nor an article (a CreativeWork, a type a bridge does not know yet): its name, its words,
     its pictures. -->
<script setup lang="ts">
import type { Presented } from "./envelope";
import MediaGrid from "./MediaGrid.vue";
import RichText from "./RichText.vue";

const { shown } = defineProps<{ shown: Presented }>();
</script>

<template>
    <div class="mt-0.5">
        <p v-if="shown.headline !== ``" class="text-sm font-semibold leading-snug text-content">{{ shown.headline }}</p>
        <RichText v-if="shown.text.trim() !== `` && shown.text.trim() !== shown.headline" :text="shown.text" :lines="4" class="mt-0.5" />
        <MediaGrid v-if="shown.media.length > 0" :media="shown.media" :sensitive="shown.sensitive" :href="shown.href" />
    </div>
</template>
