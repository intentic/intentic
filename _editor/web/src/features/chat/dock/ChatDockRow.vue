<!-- One line's shape, over the composer (ChatDockLine) or in a list of asks: its glyph in the state's colour, what it is, a detail under it, and its presses at the end. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import type { IconName, TooltipValue } from "@intentic/ui";
import { computed, useSlots } from "vue";
import { DOCK_INK, type DockTone } from "./dockSeats";

// EVERY LINE IS THIS ONE SHAPE, whoever draws it: an ask, a land, a commit, a stopped turn. Before it each drew its own
// box, and two of them side by side disagreed on everything a reader compares: the presses under the words in one and
// beside them in the other, the bright one first in one and last in the other, two type sizes, two frames. Now the glyph
// stands in the card's mark column (chat.css `--chat-card-*`); the words read first, then the presses, the bright one last.
// On a narrow pane the presses go under the words.
//
// A PRESS THAT IS A GLYPH (its count, a pencil, the × that puts it away) goes in `tail`, which keeps to the title's own row at
// every width; one in words goes in `actions`. A × beside presses in words ends their row.

const {
    icon = `circle`,
    tone = `quiet`,
    spin = false,
    kind,
    title,
    prose = false,
    hint,
    opens,
    bare = false,
} = defineProps<{
    /** The glyph, unless the `mark` slot draws a face in its place. */
    icon?: IconName;
    tone?: DockTone;
    spin?: boolean;
    /** What sort of thing this is, in a word, before its name ("Plan"), where the name alone does not say. */
    kind?: string | undefined;
    title: string;
    /** Whether the title is a sentence that wraps in full (a question, a stopped turn's why), rather than a name that truncates. */
    prose?: boolean;
    /** What there is to know behind the words, on their hover. */
    hint?: TooltipValue;
    /** What pressing the title does, as its hover says it ("Show in chat"); absent, the title is plain words. */
    opens?: string | undefined;
    /** No glyph before the words: the icons at the line's end already show which one it is. */
    bare?: boolean;
}>();
const emit = defineEmits<{ open: [] }>();

const slots = useSlots();
// Nothing under its title: that and its glyph presses are the whole line, each a press tall, so both stand on one middle.
const lone = computed(() => slots[`detail`] === undefined && slots[`actions`] === undefined);
const marked = computed(() => !bare || slots[`mark`] !== undefined);
</script>

<template>
    <div class="chat-dock-row text-2xs" :data-dock-tone="tone">
        <!-- NARROW: the title and how many in one row; then the detail, then the presses, each across the line. WIDE (the pane at
             28rem): the detail under the title, and beside both how many and the presses. -->
        <div class="grid min-h-10.5 grid-cols-[minmax(0,1fr)_auto_auto] items-center py-2 pr-2 pl-(--chat-card-inset)">
            <!-- The glyph in a box the title's first line tall, so it stands on that line however many the title wraps to. -->
            <div class="flex min-w-0 items-start gap-(--chat-card-gap)" :class="$slots[`detail`] ? `self-end` : [`@md:row-span-2`, lone && `self-start py-[0.3125rem] @md:self-center`]">
                <span v-if="marked" class="flex h-4 w-(--chat-card-mark) shrink-0 items-center justify-center" aria-hidden="true">
                    <!-- A face where who it is matters more than what (someone asking to read the chat), else the glyph. -->
                    <slot name="mark"><Icon :name="icon" :spin="spin" class="text-sm" :class="DOCK_INK[tone]" /></slot>
                </span>
                <!-- A sentence starts after its word and wraps under it; a name stands beside its word and is cut. -->
                <p class="min-w-0 flex-1 text-xs" :class="!prose && `flex items-baseline gap-1.5`">
                    <span v-if="kind" class="shrink-0 font-medium text-muted" :class="prose && `mr-1.5`">{{ kind }}</span>
                    <!-- A title that goes somewhere is dotted under at rest, so it reads as pressable without a box. -->
                    <button
                        v-if="opens !== undefined"
                        type="button"
                        :class="ui.textButton({ tone: `content`, dotted: true, inline: true }, `min-w-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-link`, !prose && `truncate font-medium`)"
                        v-tooltip.top="{ title: opens }"
                        @click="emit(`open`)"
                    >
                        {{ title }}
                    </button>
                    <span v-else-if="prose" class="min-w-0 text-content" v-tooltip.top="hint">{{ title }}</span>
                    <span v-else class="min-w-0 truncate font-medium text-content" v-tooltip.top.overflow="title">{{ title }}</span>
                    <span v-if="$slots[`meta`]" class="shrink-0 items-baseline gap-1.5 text-2xs text-muted tabular-nums" :class="prose ? `ml-1.5` : `flex`"><slot name="meta" /></span>
                </p>
            </div>
            <!-- Small presses, standing over the line's padding rather than growing it. A line with no presses of its own keeps its
                 icons at the end too. -->
            <span v-if="$slots[`tail`]" class="col-start-2 row-start-1 ml-2 flex shrink-0 items-center self-start @md:row-span-2 @md:self-center" :class="!lone && `-my-1`">
                <slot name="tail" />
            </span>
            <span
                v-if="$slots[`icons`] && !$slots[`actions`]"
                class="col-start-3 row-start-1 ml-1 flex shrink-0 items-center self-start @md:row-span-2 @md:self-center"
                :class="!lone && `-my-1`"
            >
                <slot name="icons" />
            </span>
            <div
                v-if="$slots[`detail`]"
                class="mt-0.5 min-w-0 self-start text-muted @max-md:col-span-3 @md:col-start-1 @md:row-start-2"
                :class="marked && `pl-[calc(var(--chat-card-mark)+var(--chat-card-gap))]`"
            >
                <slot name="detail" />
            </div>
            <!-- Under a thumb, alone on their row, the presses grow from their own widths to fill it (a wrapped one, the land press,
                 too), all but a caret marked `data-dock-tight` that belongs to the press before it. -->
            <div
                v-if="$slots[`actions`]"
                class="flex min-w-0 items-center gap-1.5 @max-md:col-span-3 @max-md:mt-2 @md:col-start-3 @md:row-span-2 @md:row-start-1 @md:ml-3"
                :class="
                    !$slots[`icons`] && [
                        `chat-dock-presses flex-wrap @max-md:pointer-coarse:[&_.p-button:not([data-dock-tight])]:flex-auto @max-md:pointer-coarse:[&>*:not([data-dock-tight])]:flex-auto`,
                        // Tighter in themselves than a thumb's press stands elsewhere, so four answers stay on one row in every language.
                        `@max-md:pointer-coarse:[&_.p-button:not([data-dock-tight])]:px-2.5`,
                        // On the words' own edge; a thumb's fill the row instead, all but one alone with no plate (chat.css).
                        marked && `@max-md:pointer-fine:pl-[calc(var(--chat-card-mark)+var(--chat-card-gap))] @max-md:has-[>.p-button-text:only-child]:pl-[calc(var(--chat-card-mark)+var(--chat-card-gap))]`,
                    ]
                "
            >
                <!-- Beside icons they fill what those leave, a little tighter in themselves, so three answers stay on one row. -->
                <div
                    v-if="$slots[`icons`]"
                    class="chat-dock-presses flex min-w-0 flex-wrap items-center gap-1.5 @max-md:pointer-coarse:flex-1 @max-md:pointer-coarse:[&_.p-button]:flex-auto @max-md:pointer-coarse:[&_.p-button]:px-2.5"
                >
                    <slot name="actions" />
                </div>
                <slot v-else name="actions" />
                <span v-if="$slots[`icons`]" class="ml-auto flex shrink-0 items-center pl-1.5"><slot name="icons" /></span>
            </div>
        </div>
        <!-- `empty:hidden`: a caller hands its body in unconditionally, and one whose every part is off draws no gap. -->
        <div v-if="$slots[`default`]" class="pr-(--chat-card-inset) pb-2 empty:hidden" :class="marked ? `pl-(--chat-card-text)` : `pl-(--chat-card-inset)`"><slot /></div>
    </div>
</template>
