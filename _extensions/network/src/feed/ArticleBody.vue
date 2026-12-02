<!-- An article (Article, BlogPosting): its headline, a dek (the curator's summary, marked as the curator's, or the article's
     own opening), its picture beside it, and, when the feed carried the whole text, a way to read it here without
     leaving the feed. -->
<script setup lang="ts">
import { Icon, ui } from "@intentic/extension-ui";
import { computed, ref } from "vue";
import { t } from "../i18n.js";
import { paragraphsOf, type Presented } from "./envelope";

const { shown } = defineProps<{ shown: Presented }>();
const reading = ref(false);
const paragraphs = computed(() => (reading.value && shown.body !== undefined ? paragraphsOf(shown.body) : []));
</script>

<template>
    <div class="mt-0.5">
        <div class="flex gap-3">
            <div class="min-w-0 flex-1">
                <a
                    v-if="shown.href !== undefined"
                    :href="shown.href"
                    target="_blank"
                    rel="noopener noreferrer nofollow ugc"
                    class="line-clamp-3 text-base font-semibold leading-snug text-content hover:underline"
                    @click.stop
                    >{{ shown.headline }}</a
                >
                <p v-else class="line-clamp-3 text-base font-semibold leading-snug text-content">{{ shown.headline }}</p>
                <p v-if="shown.dek !== undefined && !reading" class="mt-1 line-clamp-3 text-sm leading-relaxed text-muted">
                    <Icon v-if="shown.dekByCurator" v-tooltip.bottom="t(`card.curator`)" name="sparkles" class="mr-0.5 text-primary-500" :aria-label="t(`card.curator`)" />{{ shown.dek }}
                </p>
            </div>
            <img
                v-if="shown.thumbnail !== undefined"
                :src="shown.thumbnail"
                alt=""
                loading="lazy"
                decoding="async"
                referrerpolicy="no-referrer"
                class="size-20 shrink-0 rounded-lg border border-line object-cover"
            />
        </div>
        <div v-if="reading" class="mt-2 flex max-w-read flex-col gap-3 text-sm leading-relaxed text-content">
            <p v-for="(paragraph, index) in paragraphs" :key="index" class="wrap-break-word">{{ paragraph }}</p>
        </div>
        <!-- Where it lives and what to do with it, in one quiet line: its site, its discussion, reading it here. -->
        <div v-if="shown.domain !== undefined || shown.discussion !== undefined || shown.body !== undefined" class="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
            <span v-if="shown.domain !== undefined" class="truncate">{{ shown.domain }}</span>
            <a
                v-if="shown.discussion !== undefined"
                :href="shown.discussion"
                target="_blank"
                rel="noopener noreferrer nofollow ugc"
                class="inline-flex items-center gap-1 hover:text-content"
                @click.stop
                ><Icon name="comments" />{{ t(`card.discussion`) }}</a
            >
            <button v-if="shown.body !== undefined" type="button" :class="ui.textButton({ size: `xs`, tone: `quiet` })" @click.stop="reading = !reading">
                {{ reading ? t(`card.fold`) : t(`card.readHere`) }}
                <template v-if="!reading && shown.readingMinutes !== undefined"> · {{ t(`card.minutes`, { count: shown.readingMinutes }, shown.readingMinutes) }}</template>
                <Icon :name="reading ? `chevron-up` : `chevron-down`" />
            </button>
        </div>
    </div>
</template>
