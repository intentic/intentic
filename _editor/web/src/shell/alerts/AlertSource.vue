<!-- What the reader is answering, drawn as what it is. Somebody's post reads as a post does where it was written: their
     face with the platform's mark on it, their name, how old it is, their words, the pictures and the post they quote. A
     thing nobody wrote keeps its title under its own mark. The thread runs on from the face to the reply below it. -->
<script setup lang="ts">
import { Avatar, BrandMark, formatCompact, Icon, timeAgo } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { Alert } from "@intentic/sandbox-contract/schemas/alerts";
import { computed } from "vue";
import { ALERT_FILL, ALERT_GRID } from "./alertGrid";
import AlertMedia from "./AlertMedia.vue";
import AlertText from "./AlertText.vue";

const {
    alert,
    now,
    brief = false,
} = defineProps<{
    alert: Alert;
    /** The sandbox's clock, to the minute. */
    now: number;
    /** Answered already: a reminder of what was, above the words that went out. */
    brief?: boolean;
}>();

const t = useT();
const source = computed(() => alert.source);
const author = computed(() => alert.source?.author);
const age = computed(() => (alert.source?.at === undefined ? undefined : timeAgo(alert.source.at, { now })));
const counts = computed(() => {
    const { replies, likes } = alert.source?.counts ?? {};
    return [
        ...(replies === undefined ? [] : [{ icon: `reply` as const, count: replies, label: t(`alerts.card.replies`, { count: replies }, replies) }]),
        ...(likes === undefined ? [] : [{ icon: `heart` as const, count: likes, label: t(`alerts.card.likes`, { count: likes }, likes) }]),
    ];
});
</script>

<template>
    <div :class="ALERT_GRID">
        <div class="flex flex-col items-center">
            <span v-if="author" class="relative">
                <Avatar :size="36" :name="author.name" :src="author.avatar" />
                <span v-if="source?.logo" class="absolute -right-1 -bottom-1 rounded-full" :class="ALERT_FILL">
                    <BrandMark plain :size="18" :name="alert.title" :logo="source.logo" class="text-content" />
                </span>
            </span>
            <BrandMark v-else :size="36" :name="alert.title" :logo="source?.logo" icon="bell" />
            <span v-if="author" class="mt-2 w-0.5 flex-1 rounded-full bg-line-strong" aria-hidden="true" />
        </div>
        <div class="min-w-0" :class="brief ? `pb-2` : `pb-3`">
            <div class="flex items-start gap-2">
                <component
                    :is="source?.url ? `a` : `div`"
                    :href="source?.url"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="group/by flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5 text-xs text-muted"
                >
                    <span
                        class="text-sm font-semibold text-content"
                        :class="[author ? `max-w-full truncate` : `wrap-break-word`, source?.url && `group-hover/by:underline`]"
                        >{{ author?.name ?? alert.title }}</span
                    >
                    <span v-if="author?.handle && author.handle !== author.name" class="max-w-full truncate">{{ author.handle }}</span>
                    <span v-if="age" class="flex shrink-0 items-baseline gap-1">
                        {{ age }}
                        <Icon
                            v-if="source?.url"
                            name="external-link"
                            class="text-2xs transition-colors group-hover/by:text-content"
                            :aria-label="t(`ui.action.open`)"
                        />
                    </span>
                </component>
                <!-- As tall as the name's line, so they sit on it however many lines the heading takes. -->
                <div class="flex h-lh shrink-0 items-center gap-2 text-sm"><slot name="controls" /></div>
            </div>
            <AlertText v-if="source?.quote" class="mt-0.5" :text="source.quote" :url="source.url" :brief="brief" />
            <template v-if="!brief">
                <AlertMedia v-if="source?.media?.length" class="mt-2" :media="source.media" :href="source.url" />
                <div v-if="source?.quoted" class="mt-2 flex flex-col gap-0.5 rounded-lg bg-content/5 px-2.5 py-2">
                    <p v-if="source.quoted.author" class="flex min-w-0 items-center gap-1.5 text-xs text-muted">
                        <Avatar :size="16" :name="source.quoted.author.name" :src="source.quoted.author.avatar" />
                        <span class="truncate font-medium text-content">{{ source.quoted.author.name }}</span>
                        <span v-if="source.quoted.author.handle" class="truncate">{{ source.quoted.author.handle }}</span>
                    </p>
                    <AlertText quiet :text="source.quoted.text" :url="source.url" :lines="3" />
                </div>
                <p v-if="counts.length > 0" class="mt-1.5 flex items-center gap-4 text-xs text-muted tabular-nums">
                    <span v-for="{ icon, count, label } in counts" :key="icon" class="flex items-center gap-1" role="img" :aria-label="label">
                        <Icon :name="icon" />{{ formatCompact(count) }}
                    </span>
                </p>
            </template>
        </div>
    </div>
</template>
