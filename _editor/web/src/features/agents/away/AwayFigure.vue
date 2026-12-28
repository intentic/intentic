<!-- WHO ANSWERS WHILE YOU ARE GONE, drawn: a question goes to the agents (or is kept for you, as the guardrails say), a
     permission comes to you, in the amber every waiting card wears. Two captions a side is all it says, since the panel
     it sits in used to say this in four sentences nobody read. The phone app draws the same one (AwayFigure.kt). -->
<script setup lang="ts">
import type { NightQuestions } from "@intentic/sandbox-contract/schemas/when-away";
import { Icon, type IconName, toneWash } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { ARROW } from "../../../components/explainerAtoms";

const { questions } = defineProps<{ questions: NightQuestions | undefined }>();

const t = useT();

interface Path {
    readonly id: string;
    readonly asks: IconName;
    readonly what: string;
    readonly you: boolean;
    readonly then: string;
}
const paths = computed((): readonly Path[] => [
    questions === `defer`
        ? { id: `questions`, asks: `question-circle`, what: t(`agents.boardAway.questions`), you: true, then: t(`agents.boardAway.savedForYou`) }
        : { id: `questions`, asks: `question-circle`, what: t(`agents.boardAway.questions`), you: false, then: t(`agents.boardAway.agentsDecide`) },
    { id: `permissions`, asks: `shield`, what: t(`agents.boardAway.permissions`), you: true, then: t(`agents.boardAway.waitForYou`) },
]);

const WHO = `flex size-9 items-center justify-center rounded-full`;
</script>

<template>
    <dl class="grid grid-cols-2 divide-x divide-line-subtle" data-away-figure>
        <div v-for="path in paths" :key="path.id" class="flex min-w-0 flex-col items-center gap-2 px-1 text-center">
            <span class="flex items-center gap-2" aria-hidden="true">
                <Icon :name="path.asks" class="text-lg text-muted" />
                <Icon name="arrow-right" :class="ARROW" />
                <span :class="path.you ? toneWash(`warning`, WHO) : [WHO, `bg-content/8 text-content`]">
                    <Icon :name="path.you ? `user` : `robot`" class="text-base" />
                </span>
            </span>
            <span class="flex flex-col gap-0.5">
                <dt class="text-2xs text-subtle">{{ path.what }}</dt>
                <dd class="m-0 font-medium text-content">{{ path.then }}</dd>
            </span>
        </div>
    </dl>
</template>
