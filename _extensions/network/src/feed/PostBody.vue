<!-- A post (SocialMediaPosting, Comment): its words in full, folded only when long; its pictures; what it shares. -->
<script setup lang="ts">
import type { Presented } from "./envelope";
import MediaGrid from "./MediaGrid.vue";
import RichText from "./RichText.vue";
import SharedCard from "./SharedCard.vue";

const { shown } = defineProps<{ shown: Presented }>();
</script>

<template>
    <div class="mt-0.5">
        <RichText v-if="shown.text.trim() !== ``" :text="shown.text" />
        <MediaGrid v-if="shown.media.length > 0" :media="shown.media" :sensitive="shown.sensitive" :href="shown.href" />
        <SharedCard v-if="shown.shared !== undefined" :shared="shown.shared" />
    </div>
</template>
