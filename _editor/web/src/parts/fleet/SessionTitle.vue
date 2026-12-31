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
const MARK = { broken: `broken-mark`, gone: `line-through` } as const;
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

<style scoped>
/* Browser `text-decoration-style: wavy` fixes its period and amplitude to a tight zigzag.
   Two half-height radial-gradient arcs draw a gentle 18px wave using `--color-danger`
   (R = ((P/4)^2 + A^2) / (2A) = 18.68 for P=18, A=0.55, stroke=0.85) and wrap cleanly per line. */
.broken-mark {
    --broken-wave: color-mix(in oklab, var(--color-danger) 45%, transparent);
    background-image:
        radial-gradient(
            circle at 4.5px 20.13px,
            transparent 17.76px,
            var(--broken-wave) 18.26px,
            var(--broken-wave) 19.11px,
            transparent 19.61px
        ),
        radial-gradient(
            circle at 13.5px -18.13px,
            transparent 17.76px,
            var(--broken-wave) 18.26px,
            var(--broken-wave) 19.11px,
            transparent 19.61px
        );
    background-size: 18px 2px;
    background-position: 0 calc(100% - 2px), 0 100%;
    background-repeat: repeat-x;
    padding-bottom: 4px;
    -webkit-box-decoration-break: clone;
    box-decoration-break: clone;
}
</style>
