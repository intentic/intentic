<!-- The line under a finding's title (findingWords.ts): where it is, how the agent on it stands, and what is next. What that
     agent left is cut to what it opens with, whole on a press, then why. The finding's presses are the default slot's: they end
     the line, and go under the words once those are open. `#lead` is for a host that says the agent's standing itself, which
     is then all that stands before the words. A step is given the room: it says where it is taken, so the place is left off it, and
     presses that would cut it to a word go under it. Text, never markup: an agent wrote it after reading what others did. -->
<script setup lang="ts">
import { Fold } from "@intentic/ui";
import { computed } from "vue";
import MarkedText from "../../components/match/MarkedText.vue";
import { findingLine, type FindingWords } from "./findingWords";

const { words, query = ``, matchCase = false } = defineProps<{
    words: FindingWords;
    // A search's term: what an agent left is then open, as the match may stand past the line.
    query?: string;
    matchCase?: boolean;
}>();

const searched = computed(() => query !== ``);
const line = computed(() => findingLine(words));
const next = computed(() => words.left?.line ?? words.owes);
const dotted = (text: string, more: boolean): string => (text !== `` && more ? `${text} · ` : text);
const isStep = computed(() => words.left?.kind === `step`);
const place = computed(() => dotted(isStep.value && !searched.value ? `` : words.place, words.agent !== undefined || next.value !== undefined));
const agent = computed(() => words.agent && { ...words.agent, dot: next.value === undefined ? `` : ` · ` });
</script>

<template>
    <Fold v-slot="{ open, press }" body="min-w-0">
        <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <slot name="lead" />
            <component
                :is="words.left === undefined ? `span` : `button`"
                v-bind="words.left === undefined ? {} : press"
                v-tooltip.top="words.left === undefined || open || searched ? undefined : words.left.whole"
                class="min-w-0 text-left"
                :class="[open || searched ? `basis-full break-words` : isStep ? `flex-1 basis-56 max-md:basis-auto` : `flex-1 basis-32 max-md:basis-auto`, words.left === undefined ? `` : `rounded-sm underline-offset-2 hover:underline`]"
            >
                <span v-tooltip.top.overflow="words.left === undefined ? line : undefined" class="block" :class="open || searched ? `` : `truncate`"
                    ><template v-if="!$slots[`lead`]"
                        ><MarkedText :text="place" :needle="query" :match-case="matchCase" /><template v-if="agent"><span :class="agent.ink">{{ agent.label }}</span>{{ agent.dot }}</template></template
                    ><span :class="isStep ? `text-content` : ``"
                        ><MarkedText :text="(open || searched ? words.left?.whole : undefined) ?? next ?? ``" :needle="query" :match-case="matchCase" /></span
                ></span>
            </component>
            <p v-if="open && words.left?.why" class="basis-full break-words">{{ words.left.why }}</p>
            <slot />
        </div>
    </Fold>
</template>
