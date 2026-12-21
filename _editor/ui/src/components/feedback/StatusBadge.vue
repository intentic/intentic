<!-- The app's one tag: a state, a verdict or a source said beside the thing it describes. -->
<script lang="ts">
import { tv } from "tailwind-variants";
import { type StatusVariant, sentenceCase, TAG_GLYPH, TAG_SPEAKS } from "./statusBadge.js";

export type { StatusVariant };

// A TAG SAYS; IT DOES NOT PRESS (2026-12-20). It was a pill: a full-round 10% wash, lowercased, that looked like the
// filter chip beside it, browned on the dark skins, and outweighed the name it qualified. Now it has no box: a glyph in
// the tone and quiet words, set among the words of its line (inline, so `.ui-icon` puts the glyph on their capitals at
// any size). The words wear the tone only for what went wrong and what is new. `loud` is for what asks the reader to
// act, at most one per item: the tone's dot lit, before words in the tone at medium weight. The sizes are the type of
// the line it sits in: `sm` a section's header, `xs` a row's. _2026-12-21: `loud` was the opaque plate the counts
// wear, with its words knocked out; on a card's round face it read as a sticker, the one hard block on the board._
const tag = tv({
    slots: { root: `ui-tag`, glyph: `ui-tag-glyph` },
    variants: {
        size: { sm: { root: `text-xs` }, xs: { root: `text-2xs` } },
        loud: { true: { root: `ui-tag-lit font-medium` }, false: {} },
        // The tone's dot, drawn a step under a glyph of the thing itself; lit on a loud tag.
        mark: { true: { glyph: `ui-tag-mark` }, false: {} },
    },
    compoundVariants: [
        { size: `sm`, loud: true, class: { root: `ui-tag-lit-md` } },
        { loud: true, mark: true, class: { glyph: `ui-tag-lamp` } },
    ],
    defaultVariants: { size: `sm`, loud: false, mark: false },
});
</script>

<script setup lang="ts">
import { computed } from "vue";
import type { IconName } from "../../icons/iconSets.js";
import { toneInk } from "../../lib/tone.js";
import Icon from "../primitives/Icon.vue";

const {
    variant,
    label = ``,
    size = `sm`,
    icon,
    spin = false,
    loud = false,
    verbatim = false,
} = defineProps<{
    variant: StatusVariant;
    label?: string;
    /** Deprecated (2026-12-20): every tag leads with its glyph now. Kept so installed extensions still compile. */
    dot?: boolean;
    size?: `sm` | `xs`;
    /** The thing's own glyph (`download` for "Installed", `pause` for "Paused"); the tone's mark when left out. */
    icon?: IconName;
    spin?: boolean;
    /** It asks the reader to act: the tone's dot lit, its words in the tone. One per item at most. */
    loud?: boolean;
    /** An identifier (a version, a domain, a ref) keeps its case; every other label reads in sentence case. */
    verbatim?: boolean;
}>();

// A loud tag leads with the tone's dot whatever its tone, lit (`ui-tag-lamp`): the round mark the rail's tiles wear when
// something waits, where a quiet warning's sign would say "careful" rather than "yours to do".
const glyph = computed<IconName>(() => icon ?? (loud ? `circle-fill` : TAG_GLYPH[variant]));
const words = computed(() => (verbatim ? label : sentenceCase(label)));
const look = computed(() => tag({ size, loud, mark: glyph.value === `circle-fill` }));
const ink = computed(() => (loud || TAG_SPEAKS.has(variant) ? toneInk(variant) : `text-muted`));
</script>

<template>
    <!-- Its words give way with an ellipsis when it is held narrower than they are (a mini card's corner). -->
    <span v-if="loud" :class="look.root({ class: ink })">
        <span class="flex min-w-0 items-baseline">
            <Icon :name="glyph" :spin="spin" :class="look.glyph()" />
            <span class="truncate"><slot>{{ words }}</slot></span>
        </span>
    </span>
    <span v-else :class="look.root({ class: ink })"
        ><Icon :name="glyph" :spin="spin" :class="look.glyph({ class: toneInk(variant) })" /><slot>{{ words }}</slot></span
    >
</template>
