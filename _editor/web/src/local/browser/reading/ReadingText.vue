<!-- A RUN OF WORDS of a document. -->
<script setup lang="ts">
import type { Inline } from "./readingDoc";
import ReadingPicture from "./ReadingPicture.vue";
import { useReading } from "./readingSeam";

const { line } = defineProps<{ line: readonly Inline[] }>();

const { follow } = useReading();
const DRAWN = {
    strong: { tag: `strong`, look: `font-semibold` },
    em: { tag: `em`, look: `italic` },
    code: { tag: `code`, look: `rounded-sm bg-content/6 px-1 py-0.5 font-mono text-[0.88em]` },
    mark: { tag: `mark`, look: `rounded-sm bg-warning-500/25 text-inherit` },
    sub: { tag: `sub`, look: `text-[0.75em]` },
    sup: { tag: `sup`, look: `text-[0.75em]` },
    strike: { tag: `s`, look: `` },
} as const;
</script>

<template>
    <template v-for="(part, at) in line" :key="at">
        <template v-if="typeof part === `string`">{{ part }}</template>
        <br v-else-if="part.kind === `break`" />
        <ReadingPicture v-else-if="part.kind === `glyph`" glyph :picture="part" />
        <a
            v-else-if="part.kind === `link`"
            :href="part.url"
            class="text-link underline decoration-link/35 underline-offset-[0.18em] hover:decoration-link"
            @click.prevent="follow(part.url, $event)"
            @auxclick.prevent="follow(part.url, $event)"
            ><ReadingText :line="part.of"
        /></a>
        <component :is="DRAWN[part.kind].tag" v-else :class="DRAWN[part.kind].look"><ReadingText :line="part.of" /></component>
    </template>
</template>
