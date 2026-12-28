<!-- A post as the platform will show it: its headline where one is published, its words, its pictures. -->
<script setup lang="ts">
import type { PostApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { Icon, Markdown } from "@intentic/extension-ui";
import { computed } from "vue";
import { attachmentPreview } from "./attachmentPreviews";
import FoldedProse from "./FoldedProse.vue";
import { postsATitle } from "./postText";

const { post, brief = false } = defineProps<{
    post: PostApprovalSummary;
    /** Only enough of its words to know it by, where something else leads the card. */
    brief?: boolean;
}>();

// Only when the platform really publishes one: otherwise the field is the agent's note (postText.ts), and a headline drawn
// for a note outweighs the post itself.
const title = computed(() => (postsATitle(post.platform, post.target) ? post.title : undefined));

// The file name alone: a media chip has room for `chart.png`, not for `.intentic/config/approvals/media/chart.png`.
const fileName = (path: string): string => path.split(`/`).at(-1) ?? path;
</script>

<template>
    <div class="max-w-read">
        <p v-if="title" class="wrap-break-word text-content" :class="brief ? `text-sm font-medium` : `mb-2 text-base font-semibold leading-snug`">{{ title }}</p>
        <Markdown
            v-if="brief"
            :source="post.content"
            class="max-h-12 overflow-hidden"
            style="--prose-size: 0.8125rem; --prose-code: 0.75rem; --prose-lead: 1.625; --prose-gap: 0.35em; color: var(--color-muted)"
        />
        <template v-else>
            <FoldedProse :source="post.content" />
            <!-- Drawn, since a caption cannot say what a picture shows. -->
            <div v-if="post.media && post.media.length > 0" class="mt-3 flex flex-wrap items-center gap-2">
                <template v-for="path in post.media" :key="path">
                    <img
                        v-if="attachmentPreview(path)"
                        :src="attachmentPreview(path)"
                        :alt="fileName(path)"
                        class="h-32 max-w-full rounded-lg object-cover"
                        v-tooltip.top="path"
                    />
                    <span v-else class="flex items-center gap-1.5 rounded-md bg-overlay px-2 py-1 text-xs text-muted" v-tooltip.top="path">
                        <Icon name="paperclip" />{{ fileName(path) }}
                    </span>
                </template>
            </div>
        </template>
    </div>
</template>
