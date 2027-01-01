<!-- What came of the asks a person answered (answeredAsks.ts), a line each: what it is and when it goes or went. One opens where
     it stands to its source's own card, where it is stopped, given another time or read whole. How many are left out is a
     press that brings more of them. -->
<script setup lang="ts">
import { BrandMark, Fold, Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { AnsweredRow } from "./answeredAsks";
import AskWhole from "./AskWhole.vue";

const { rows, more = 0, end } = defineProps<{
    rows: readonly AnsweredRow[];
    /** How many more there are. */
    more?: number;
    /** What stands at a line's end. */
    end: (row: AnsweredRow) => string | undefined;
}>();
const emit = defineEmits<{ more: [] }>();

const t = useT();
/** The one that is open, by its key: reading one is not followed by three more left open over it. */
const read = defineModel<string | undefined>("read", { default: undefined });
const turn = (key: string, open: boolean): void => {
    read.value = open ? key : undefined;
};
</script>

<template>
    <!-- Its lines are the rows of the fold it is listed in (<Fold>), which keeps those it draws either way where they stand. -->
    <div class="flex min-w-0 flex-col" data-fold-rows>
        <ul class="flex flex-col" data-fold-rows>
            <li v-for="row in rows" :key="row.key" class="flex min-w-0 flex-col" data-answered-ask>
                <Fold v-slot="{ press }" :open="read === row.key" @update:open="(open) => turn(row.key, open)">
                    <button
                        v-bind="press"
                        class="group/answered flex min-w-0 gap-2 py-1 text-left text-xs text-content pointer-coarse:py-2"
                        :class="read === row.key ? `items-start` : `items-center`"
                    >
                        <span class="flex h-lh w-3.5 shrink-0 items-center justify-center" aria-hidden="true">
                            <BrandMark v-if="row.ask.logo" :size="14" :name="row.ask.title" :logo="row.ask.logo" />
                            <Icon v-else :name="row.icon" class="text-2xs text-subtle" />
                        </span>
                        <!-- An open one's title wraps in full. -->
                        <span
                            class="min-w-0 flex-1 underline-offset-2 group-hover/answered:underline"
                            :class="read === row.key ? `break-words` : `truncate`"
                            v-tooltip.top="row.ask.context"
                            data-answered-title
                            >{{ row.ask.title }}</span
                        >
                        <span v-if="end(row) !== undefined" class="shrink-0 text-2xs leading-4 tabular-nums text-subtle">{{ end(row) }}</span>
                    </button>
                    <div v-if="read === row.key" class="min-w-0 pb-3 pl-5.5 pt-0.5" data-answered-open><AskWhole :entry="row.entry" :id="row.ask.id" /></div>
                </Fold>
            </li>
        </ul>
        <button v-if="more > 0" type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` }, `self-start py-1 pl-5.5`)" @click="emit(`more`)">
            {{ t(`agents.batches.more`, { count: more }) }}
        </button>
    </div>
</template>
