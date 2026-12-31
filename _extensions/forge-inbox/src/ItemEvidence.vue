<script setup lang="ts">
import { messageOr, Notice, SkeletonRows, timeAgo, ui } from "@intentic/extension-ui";
import { computed } from "vue";
import ChangedFiles from "./ChangedFiles.vue";
import { picturesOf } from "./forgeMarkup";
import ForgeProse from "./ForgeProse.vue";
import { t } from "./i18n.js";
import { useDetail } from "./useInbox";
import type { Item } from "./wire";

// What opens under a row, read from the forge when it opens: the commit that says it fixes an issue, what was written on
// it, and what a pull request changes. Deciding whether an item deserves an agent, or a merge, means reading this, so it
// reads as the document it is. Whoever could open an issue wrote it, so it is drawn through forgeMarkup.ts.

const { item, open, now } = defineProps<{ item: Item; open: boolean; now: number }>();

const detail = useDetail(
    () => item,
    () => open,
);
const forge = computed(() => (item.host === `gitlab` ? `GitLab` : `GitHub`));

const who = (author: string | undefined, own: boolean): string => (own ? t(`describe.you`) : (author ?? t(`evidence.deleted`)));
</script>

<template>
    <div class="flex min-w-0 flex-col gap-5">
        <p v-if="item.fixedBy" class="text-sm">
            <a v-if="item.fixedBy.url" :href="item.fixedBy.url" target="_blank" rel="noopener" :class="ui.textButton({ size: `sm`, inline: true }, `font-mono`)">{{ item.fixedBy.sha.slice(0, 7) }}</a>
            <span v-else class="font-mono text-xs">{{ item.fixedBy.sha.slice(0, 7) }}</span>
            {{ item.fixedBy.pushed ? t(`evidence.fixedPushed`, { subject: item.fixedBy.subject }) : t(`evidence.fixedLocal`, { subject: item.fixedBy.subject }) }}
        </p>

        <div v-if="detail.isPending.value" role="status" aria-busy="true">
            <span class="sr-only">{{ t(`evidence.reading`, { host: forge }) }}</span>
            <SkeletonRows :rows="2" description />
        </div>
        <Notice v-else-if="detail.error.value" tone="warning">{{ t(`evidence.couldNotRead`, { host: forge, message: messageOr(detail.error.value, ``) }) }}</Notice>
        <template v-else-if="detail.data.value">
            <p v-if="detail.data.value.body.trim() === ``" class="text-sm text-subtle">{{ t(`evidence.noDescription`) }}</p>
            <ForgeProse v-else :source="detail.data.value.body" :page="item.url" :pictures="picturesOf(item)" />

            <ChangedFiles v-if="detail.data.value.diff" :item="item" :diff="detail.data.value.diff" />

            <section v-if="detail.data.value.comments.length > 0" class="flex flex-col gap-3">
                <h4 class="text-sm font-medium text-content">{{ t(`evidence.comments`, { count: detail.data.value.comments.length }, detail.data.value.comments.length) }}</h4>
                <article v-for="(comment, index) in detail.data.value.comments" :key="comment.url ?? index" class="flex flex-col gap-1">
                    <p class="text-xs text-subtle">
                        <span class="font-medium text-muted">{{ who(comment.author, comment.own) }}</span>
                        · {{ timeAgo(comment.createdAt, { now }) }}
                    </p>
                    <ForgeProse :source="comment.body" :page="comment.url ?? item.url" :pictures="picturesOf(comment)" />
                </article>
            </section>
        </template>
    </div>
</template>
