<!-- A session's title in a list: its subject strong, what about it quiet, and marked where the work is a clear change (a fix's
     broken thing underlined, a removal's struck out). In the host's own ink and size. The slot is the title in full, for one
     with no short form and for a list being searched, whose hit may stand in a word the short form leaves out. A
     host that cuts its line gives it `-mb-0.5 pb-0.5`: the underline's wave hangs lower than a letter, and was cut to its crests. -->
<script setup lang="ts">
import type { TitleWords } from "../../models/agent-status/titleWords";

defineProps<{
    // The whole title, which a screen reader is told.
    title: string;
    words: TitleWords | undefined;
    // On a row that has already stepped back: the detail steps back from that.
    quiet?: boolean;
}>();
const MARK = { broken: `underline decoration-wavy decoration-1 underline-offset-1 decoration-danger`, gone: `line-through` } as const;
</script>

<template>
    <slot v-if="words === undefined" />
    <template v-else>
        <span class="sr-only">{{ title }}</span>
        <span aria-hidden="true" data-title-short
            >{{ words.subject }}<template v-if="words.detail !== undefined"
                >&ensp;<span class="font-normal" :class="[quiet ? 'text-subtle' : 'text-muted', words.mark && MARK[words.mark]]" :data-title-mark="words.mark">{{ words.detail }}</span></template
            ></span
        >
    </template>
</template>
