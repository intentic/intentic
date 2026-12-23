<!-- What is attached to the words: one picture whole at its own shape, several side by side. A press opens it where it is
     posted. A picture its host no longer serves takes no room. -->
<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { AlertMedia } from "@intentic/sandbox-contract/schemas/alerts";
import { computed, ref } from "vue";

const { media, href } = defineProps<{ media: readonly AlertMedia[]; href?: string | undefined }>();

const t = useT();
const gone = ref<ReadonlySet<string>>(new Set());
const shown = computed(() => media.filter(({ url }) => !gone.value.has(url)));
const drop = (url: string): void => {
    gone.value = new Set([...gone.value, url]);
};
</script>

<template>
    <div v-if="shown.length > 0" class="flex gap-1">
        <component
            :is="href ? `a` : `span`"
            v-for="item in shown"
            :key="item.url"
            :href="href"
            target="_blank"
            rel="noopener noreferrer nofollow ugc"
            class="relative block overflow-hidden rounded-lg bg-content/5"
            :class="shown.length > 1 && `h-28 min-w-0 flex-1`"
        >
            <img
                :src="item.url"
                :alt="item.alt ?? t(item.kind === `video` ? `alerts.card.video` : `alerts.card.picture`)"
                referrerpolicy="no-referrer"
                decoding="async"
                :class="shown.length > 1 ? `h-full w-full object-cover` : `max-h-40 max-w-full`"
                @error="drop(item.url)"
            />
            <span v-if="item.kind === `video`" class="absolute inset-0 flex items-center justify-center" aria-hidden="true">
                <span class="flex size-10 items-center justify-center rounded-full bg-black/60 text-white"><Icon name="play" /></span>
            </span>
        </component>
    </div>
</template>
