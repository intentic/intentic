<script setup lang="ts">
// Renders the matched line from a filtered row, with the term marked and the speaker labeled. Only the line; wrapper and
// clamp are the caller's. Upright, not italic (2026-12-24): under a query these lines are what the board is read by, and a
// slanted 11px is the hardest text on it.
import type { MatchSnippet } from "@intentic/sandbox-contract/schemas/agent-search";
import { computed } from "vue";
import { markSegments } from "../../lib/markSegments";
import { useT } from "@intentic/ui/i18n";

const t = useT();

const props = defineProps<{
    snippet: MatchSnippet & { readonly draft?: true };
    // Filter term, already case-folded; absent means the line renders unmarked.
    needle?: string;
    // Whether matching is case-sensitive; marks obey it so a differently-cased match is never lit as a hit.
    matchCase?: boolean;
}>();

const label = computed(() =>
    props.snippet.draft === true
        ? { text: t(`common.matchLine.draft`), class: `text-link` }
        : props.snippet.speaker === `user`
          ? { text: t(`common.matchLine.you`), class: `text-content` }
          : { text: t(`common.matchLine.agent`), class: `text-subtle` },
);
const runs = computed(() => markSegments(props.snippet.text, props.needle ?? ``, props.matchCase === true));
</script>

<template>
    <span>
        <!-- The reader's own words are the ones they remember typing, so theirs is the label in the row's full ink; an unsent draft wears its own. -->
        <span class="pr-1 font-medium" :class="label.class">{{ label.text }}</span>
        <span v-for="(run, at) in runs" :key="at" :class="run.hit ? 'rounded-sm bg-primary-600/30 text-content' : ''">{{ run.text }}</span>
    </span>
</template>
