<!-- THE PARTS OF A DOCUMENT, each an element of its own under the one this is drawn in: which of them is at the top of the
     screen is how far it was read (ReadingView.vue). -->
<script setup lang="ts">
import { Code, Icon } from "@intentic/ui";
import { hostOf } from "../localTabs";
import type { Block } from "./readingDoc";
import ReadingPicture from "./ReadingPicture.vue";
import { useReading } from "./readingSeam";
import ReadingText from "./ReadingText.vue";
import { shikiLangOf } from "./shikiLang";

const { blocks } = defineProps<{ blocks: readonly Block[] }>();

const { follow } = useReading();
const HEADINGS = {
    2: `pt-5 text-2xl leading-snug font-semibold text-balance`,
    3: `pt-3 text-xl leading-snug font-semibold text-balance`,
    4: `pt-1 text-lg leading-snug font-semibold`,
} as const;
// Lines of one part, closer than two parts are.
const INNER = `flex flex-col gap-2`;
</script>

<template>
    <template v-for="(block, at) in blocks" :key="at">
        <component :is="`h${block.level}`" v-if="block.kind === `heading`" :data-ids="block.ids?.join(` `)" :class="HEADINGS[block.level]">
            <ReadingText :line="block.of" />
        </component>
        <p v-else-if="block.kind === `paragraph`" :data-ids="block.ids?.join(` `)" class="wrap-anywhere"><ReadingText :line="block.of" /></p>
        <component
            :is="block.ordered ? `ol` : `ul`"
            v-else-if="block.kind === `list`"
            :start="block.ordered && block.start !== 1 ? block.start : undefined"
            :data-ids="block.ids?.join(` `)"
            class="flex flex-col gap-1.5 ps-6 marker:text-muted"
            :class="block.ordered ? `list-decimal` : `list-disc`"
        >
            <li v-for="(item, nth) in block.items" :key="nth" class="ps-1">
                <div :class="INNER"><ReadingBlocks :blocks="item" /></div>
            </li>
        </component>
        <blockquote v-else-if="block.kind === `quote`" :data-ids="block.ids?.join(` `)" class="border-s-2 border-line ps-5 text-muted" :class="INNER">
            <ReadingBlocks :blocks="block.of" />
        </blockquote>
        <div v-else-if="block.kind === `code`" :data-ids="block.ids?.join(` `)" class="min-w-0 text-sm"><Code :code="block.text" :lang="shikiLangOf(block.lang)" /></div>
        <figure v-else-if="block.kind === `picture`" :data-ids="block.ids?.join(` `)" class="flex flex-col gap-2 py-1">
            <ReadingPicture :key="block.picture.url" :picture="block.picture" />
            <figcaption v-if="block.caption.length > 0" class="text-center text-sm leading-normal text-muted"><ReadingText :line="block.caption" /></figcaption>
        </figure>
        <a
            v-else-if="block.kind === `media`"
            :href="block.url"
            :data-ids="block.ids?.join(` `)"
            class="flex items-center gap-3 rounded-md bg-content/5 px-4 py-3 text-base hover:bg-content/8"
            @click.prevent="follow(block.url, $event)"
            @auxclick.prevent="follow(block.url, $event)"
        >
            <Icon name="play" class="shrink-0 text-sm text-muted" />
            <span class="min-w-0 truncate">{{ block.title || hostOf(block.url) }}</span>
        </a>
        <div v-else-if="block.kind === `table`" :data-ids="block.ids?.join(` `)" class="overflow-x-auto">
            <table class="w-full border-collapse text-sm leading-normal">
                <thead v-if="block.head.length > 0">
                    <tr>
                        <th v-for="(cell, nth) in block.head" :key="nth" class="border-b border-line-strong px-2.5 py-1.5 text-start align-bottom font-semibold">
                            <ReadingText :line="cell" />
                        </th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="(row, nth) in block.rows" :key="nth">
                        <td v-for="(cell, of) in row" :key="of" class="border-b border-line px-2.5 py-1.5 align-top"><ReadingText :line="cell" /></td>
                    </tr>
                </tbody>
            </table>
        </div>
        <hr v-else class="my-2 border-line" />
    </template>
</template>
