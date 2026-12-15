<script setup lang="ts">
import { DiffStat, InfoTable, messageOr, Notice, SkeletonRows, timeAgo } from "@intentic/extension-ui";
import { computed } from "vue";
import { t } from "./i18n.js";
import { useDetail } from "./useInbox";
import type { Item } from "./wire";

// What opens under a row: where a pull request stands, the commit that says it fixes an issue, and what was written on
// it, read from the forge when the row opens. Deciding whether an item deserves an agent means reading this. Everything
// here was written by whoever could open an issue, so it is drawn as text, never as markup.

const { item, open, now } = defineProps<{ item: Item; open: boolean; now: number }>();

const detail = useDetail(
    () => item,
    () => open,
);
const forge = computed(() => (item.host === `gitlab` ? `GitLab` : `GitHub`));

// The changed files a reader can take in at a glance; the rest are counted.
const FILES_SHOWN = 12;

const facts = computed<string[][]>(() => {
    const pull = item.pull;
    if (pull === undefined) {
        return [];
    }
    const rows: (string[] | undefined)[] = [
        [t(`evidence.branch`), t(`evidence.branchInto`, { head: pull.head, base: pull.base })],
        [t(`evidence.checks`), t(`evidence.checksState.${pull.checks}`)],
        pull.review === `none` ? undefined : [t(`evidence.review`), t(`evidence.reviewState.${pull.review}`)],
        pull.reviewers.length === 0 ? undefined : [t(`evidence.reviewers`), pull.reviewers.join(`, `)],
        [t(`evidence.mergeable`), t(`evidence.mergeableState.${pull.mergeable}`)],
    ];
    return rows.filter((row) => row !== undefined);
});

const who = (author: string | undefined, own: boolean): string => (own ? t(`describe.you`) : (author ?? t(`evidence.deleted`)));
</script>

<template>
    <div class="flex flex-col gap-3 py-1">
        <p v-if="item.fixedBy" class="text-sm">
            <a v-if="item.fixedBy.url" :href="item.fixedBy.url" target="_blank" rel="noopener" class="font-mono text-xs text-link underline-offset-2 hover:underline">{{ item.fixedBy.sha.slice(0, 7) }}</a>
            <span v-else class="font-mono text-xs">{{ item.fixedBy.sha.slice(0, 7) }}</span>
            {{ item.fixedBy.pushed ? t(`evidence.fixedPushed`, { subject: item.fixedBy.subject }) : t(`evidence.fixedLocal`, { subject: item.fixedBy.subject }) }}
        </p>

        <InfoTable v-if="facts.length > 0" :rows="facts" />

        <div v-if="detail.isPending.value" role="status" aria-busy="true">
            <span class="sr-only">{{ t(`evidence.reading`, { host: forge }) }}</span>
            <SkeletonRows :rows="2" description />
        </div>
        <Notice v-else-if="detail.error.value" tone="warning">{{ t(`evidence.couldNotRead`, { host: forge, message: messageOr(detail.error.value, ``) }) }}</Notice>
        <template v-else-if="detail.data.value">
            <section v-if="detail.data.value.diff" class="flex flex-col gap-1">
                <h4 class="flex items-center gap-2 text-xs font-medium text-muted">
                    {{ t(`evidence.changes`, { count: detail.data.value.diff.files }, detail.data.value.diff.files) }}
                    <DiffStat :additions="detail.data.value.diff.additions" :deletions="detail.data.value.diff.deletions" />
                </h4>
                <ul class="flex flex-col gap-0.5">
                    <li v-for="file in detail.data.value.diff.changed.slice(0, FILES_SHOWN)" :key="file.path" class="flex min-w-0 items-baseline gap-2 text-xs">
                        <span class="min-w-0 truncate font-mono">{{ file.path }}</span>
                        <DiffStat :additions="file.additions" :deletions="file.deletions" />
                    </li>
                    <li v-if="detail.data.value.diff.changed.length > FILES_SHOWN" class="text-xs text-subtle">
                        {{ t(`evidence.moreFiles`, { count: detail.data.value.diff.changed.length - FILES_SHOWN }) }}
                    </li>
                </ul>
            </section>

            <section class="flex flex-col gap-1">
                <h4 class="text-xs font-medium text-muted">{{ t(`evidence.description`) }}</h4>
                <p v-if="detail.data.value.body.trim() === ``" class="text-sm text-subtle">{{ t(`evidence.noDescription`) }}</p>
                <p v-else class="text-sm whitespace-pre-wrap break-words">{{ detail.data.value.body }}</p>
            </section>

            <section v-if="detail.data.value.comments.length > 0" class="flex flex-col gap-2">
                <h4 class="text-xs font-medium text-muted">{{ t(`evidence.comments`, { count: detail.data.value.comments.length }, detail.data.value.comments.length) }}</h4>
                <article v-for="(comment, index) in detail.data.value.comments" :key="comment.url ?? index" class="flex flex-col gap-0.5">
                    <p class="text-xs text-subtle">
                        <span class="font-medium text-muted">{{ who(comment.author, comment.own) }}</span>
                        · {{ timeAgo(comment.createdAt, { now }) }}
                    </p>
                    <p class="text-sm whitespace-pre-wrap break-words">{{ comment.body }}</p>
                </article>
            </section>
        </template>
    </div>
</template>
