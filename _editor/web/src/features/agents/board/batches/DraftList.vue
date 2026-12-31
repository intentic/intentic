<!-- Work nobody has started yet, a line each (models/fleet/batches/upcoming.ts): a draft that is not the reader's. One opens
     where it stands to what its agent is given, and nothing in it can be edited. How many are left out is a press that brings
     more of them. -->
<script setup lang="ts">
import type { BacklogItemState } from "@intentic/sandbox-contract/schemas/backlogs";
import { Fold, Icon, type IconName, Markdown, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ref } from "vue";
import type { UpcomingDraft } from "../../../../models/fleet/batches/upcoming";

type Drawn = UpcomingDraft & {
    /** At the line's end: when it goes, or how old it is. */
    readonly end?: string | undefined;
    /** Taken out of what starts. */
    readonly out?: boolean | undefined;
    /** Where it stands in a batch under way; absent for one that waits. */
    readonly state?: BacklogItemState | undefined;
};

const { drafts, more = 0, names = false } = defineProps<{
    drafts: readonly Drawn[];
    /** How many more there are. */
    more?: number;
    /** The titles are names, and what follows them says what they do. */
    names?: boolean;
}>();
const emit = defineEmits<{ more: [] }>();
defineSlots<{ end?: (props: { draft: Drawn }) => unknown }>();

const t = useT();

const STATES: Partial<Record<BacklogItemState, { readonly icon: IconName; readonly ink: string }>> = {
    done: { icon: `check`, ink: `text-success` },
    nothing: { icon: `minus`, ink: `text-subtle` },
    ask: { icon: `question-circle`, ink: `text-warning` },
};

const reads = ({ words }: Drawn): boolean => words !== undefined;
const read = ref<string | undefined>(undefined);
const press = (draft: Drawn): void => {
    if (reads(draft)) {
        read.value = read.value === draft.id ? undefined : draft.id;
    }
};
</script>

<template>
    <!-- Its lines are the rows of the fold it is listed in (<Fold>), which keeps those it draws either way where they stand. -->
    <div class="flex min-w-0 flex-col" data-fold-rows>
        <ul class="flex flex-col" data-fold-rows>
            <li v-for="draft in drafts" :key="draft.id" class="flex min-w-0 flex-col">
                <Fold v-slot="{ press: turn }" :open="read === draft.id" @update:open="press(draft)">
                    <!-- An open one's title wraps in full, its mark on the first line. -->
                    <div class="flex min-w-0 gap-2 text-xs" :class="[draft.out ? `text-subtle` : `text-content`, read === draft.id ? `items-start` : `items-center`]">
                        <span class="flex h-lh w-3 shrink-0 items-center justify-center" aria-hidden="true">
                            <Icon v-if="draft.state !== undefined && STATES[draft.state]" :name="STATES[draft.state]!.icon" class="text-2xs" :class="STATES[draft.state]!.ink" />
                            <span v-else-if="draft.state === `working`" :class="ui.dot({ tone: `primary`, size: `md` })" />
                            <span v-else :class="ui.dot({ hollow: true, size: `md` }, `border-dashed`)" />
                        </span>
                        <component
                            :is="reads(draft) ? `button` : draft.url === undefined ? `span` : `a`"
                            v-bind="reads(draft) ? turn : draft.url === undefined ? {} : { href: draft.url, target: `_blank`, rel: `noreferrer` }"
                            class="group/draft flex min-w-0 flex-1 items-baseline gap-2 py-1 text-left pointer-coarse:py-2"
                        >
                            <span
                                class="min-w-0"
                                :class="[
                                    read === draft.id ? `break-words` : `truncate`,
                                    names ? `shrink-0` : ``,
                                    draft.out ? `line-through` : ``,
                                    reads(draft) || draft.url !== undefined ? `underline-offset-2 group-hover/draft:underline` : ``,
                                ]"
                                >{{ draft.title }}</span
                            >
                            <span v-if="draft.from !== undefined" class="text-2xs text-subtle" :class="names ? `min-w-0 flex-1 truncate` : `max-w-2/5 shrink-0 truncate`">{{ draft.from }}</span>
                        </component>
                        <span v-if="draft.end !== undefined" class="shrink-0 text-2xs tabular-nums text-subtle">{{ draft.end }}</span>
                        <slot name="end" :draft="draft" />
                    </div>
                    <div v-if="read === draft.id && draft.words !== undefined" class="flex min-w-0 flex-col items-start gap-1.5 pb-2.5 pl-5 pt-0.5" data-draft-read>
                        <p v-if="names && draft.from !== undefined" class="select-text break-words text-2xs leading-4 text-content">{{ draft.from }}</p>
                        <div class="ui-softscroll max-h-48 w-full select-text overflow-y-auto text-2xs leading-4 text-muted">
                            <Markdown v-if="draft.words.markdown" :source="draft.words.text" class="chat-markdown chat-markdown-compact" />
                            <p v-else class="whitespace-pre-line break-words">{{ draft.words.text }}</p>
                        </div>
                        <a v-if="draft.url !== undefined" :href="draft.url" target="_blank" rel="noreferrer" :class="ui.textButton({ size: `xs` })">
                            {{ t(`agents.batches.openSource`) }}<Icon name="external-link" class="text-2xs" />
                        </a>
                    </div>
                </Fold>
            </li>
        </ul>
        <button v-if="more > 0" type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` }, `self-start py-1 pl-5`)" @click="emit(`more`)">
            {{ t(`agents.batches.more`, { count: more }) }}
        </button>
    </div>
</template>
