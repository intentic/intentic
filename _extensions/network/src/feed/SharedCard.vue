<!-- What a post shares, inside it: a link with its preview (picture, site, title, a line of description), or a post it
     quotes (its author, with the face their key wears on their own cards, and their words). The whole card is the link. -->
<script setup lang="ts">
import { Avatar, timeAgo, useNow } from "@intentic/extension-ui";
import { computed } from "vue";
import type { NetworkRecord } from "../server/records.js";
import { domainOf, pictureOf } from "./envelope";
import { faceOfHash, identityHash } from "@intentic/sandbox-contract/ids/key-face";
import RichText from "./RichText.vue";

const { shared } = defineProps<{ shared: NonNullable<NetworkRecord[`sharedContent`]> }>();
const now = useNow(true, 60_000);

const href = computed(() => {
    const url = shared.url;
    return url !== undefined && /^https?:/u.test(url) ? url : undefined;
});
const quote = computed(() => shared[`@type`] === `SocialMediaPosting`);
const picture = computed(() => pictureOf(shared.image));
const when = computed(() => (shared.datePublished === undefined ? undefined : timeAgo(Date.parse(shared.datePublished), { now: now.value, days: true })));
</script>

<template>
    <a
        :href="href"
        target="_blank"
        rel="noopener noreferrer nofollow ugc"
        class="mt-2 block overflow-hidden rounded-xl border border-line transition-colors hover:bg-content/3"
        @click.stop
    >
        <template v-if="quote">
            <div class="flex flex-col gap-1 px-3 py-2.5">
                <div v-if="shared.author !== undefined" class="flex min-w-0 items-center gap-1.5 text-xs">
                    <Avatar :size="16" :name="shared.author.name" :src="faceOfHash(identityHash(shared.author.identifier ?? shared.author.name))" />
                    <span class="truncate font-semibold text-content">{{ shared.author.name }}</span>
                    <span class="truncate text-muted">
                        <template v-if="shared.author.alternateName">@{{ shared.author.alternateName }}</template>
                        <template v-if="when"> · {{ when }}</template>
                    </span>
                </div>
                <RichText v-if="shared.text" :text="shared.text" :lines="4" size="sm" />
            </div>
        </template>
        <template v-else>
            <img v-if="picture" :src="picture" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" class="aspect-video max-h-56 w-full border-b border-line object-cover" />
            <div class="flex flex-col gap-0.5 px-3 py-2">
                <span v-if="domainOf(href)" class="truncate text-2xs text-muted">{{ domainOf(href) }}</span>
                <span v-if="shared.headline" class="line-clamp-2 text-sm font-semibold leading-snug text-content">{{ shared.headline }}</span>
                <span v-if="shared.text" class="line-clamp-2 text-xs text-muted">{{ shared.text }}</span>
            </div>
        </template>
    </a>
</template>
