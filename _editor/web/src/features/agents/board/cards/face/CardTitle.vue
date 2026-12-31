<!-- An agent card's title, the press that opens it, and its rename field while it is being renamed (AgentCard). -->
<script setup lang="ts">
import type { InlineRenameControl } from "@intentic/ui/inline-rename";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import MarkedText from "../../../../../components/match/MarkedText.vue";
import SessionTitle from "../../../../../parts/fleet/SessionTitle.vue";
import type { TitleWords } from "../../../../../models/agent-status/titleWords";

const props = defineProps<{
    edit: InlineRenameControl;
    title: string;
    // The title's short form, drawn instead of it while nothing is searched for.
    words: TitleWords | undefined;
    // The filter's term, case-folded unless `Aa` is on, so the mark follows the rule the search used.
    needle: string;
    matchCase: boolean;
    // How many lines it may take before it is cut: one on a receipt, two on a live card, three on a slim one.
    lines: 1 | 2 | 3;
    // A mini card's title is a step smaller, as everything on it is.
    small?: boolean;
    // Sized to its words rather than to the row's spare width, so what follows it on the row starts where the words end
    // (a stack's geek metrics, AgentCard).
    hug?: boolean;
    // A step back, for a card kept on a filtered board only for a child of its that matched.
    quiet?: boolean;
}>();
// The click rides along: a modified one asks for a chat pane rather than focus.
const emit = defineEmits<{ open: [event: MouseEvent]; enter: [] }>();

const t = useT();
const short = computed(() => (props.needle === `` ? props.words : undefined));
// `break-words` because a clamp only ellipsises a VERTICAL overrun: one long token (a path, a branch) ran past the edge.
// Of two lines, the first stands in the middle of the 5.5 that the mark before it and the corner after it are tall, whether or
// not there is a second. As margins, since a clamp shows the line after its last one in any padding.
const CLAMP = { 1: `truncate`, 2: `my-[calc((var(--spacing)*5.5-1lh)/2)] line-clamp-2 break-words leading-snug`, 3: `line-clamp-3 break-words leading-snug` } as const;
// Under the short form, the room its underline hangs in (SessionTitle), taken back out of the margin. Too little for the line
// after a clamp's last to show in.
const ROOM = { 1: `-mb-0.5 pb-0.5`, 2: `mb-[calc((var(--spacing)*5.5-1lh)/2-var(--spacing)*0.5)] pb-0.5`, 3: `-mb-0.5 pb-0.5` } as const;
</script>

<template>
    <input
        v-if="edit.editing"
        v-model="edit.draft"
        type="text"
        maxlength="80"
        :aria-label="t(`agents.words.agentTitle`)"
        class="ui-field-box ui-field-inline min-w-0 flex-1 basis-0 select-text px-1 text-[0.8125rem] font-semibold"
        @click.stop
        @keydown.enter.stop.prevent="edit.commit()"
        @keydown.esc.stop.prevent="edit.cancel()"
        @blur="edit.blurCommit()"
        @vue:mounted="edit.focusInput"
    />
    <button
        v-else
        type="button"
        :aria-label="t(`agents.agentCard.focusAgent`, { displayTitle: title })"
        class="min-w-0 rounded-sm text-left"
        :class="[quiet ? 'font-medium text-muted' : 'font-semibold text-content', CLAMP[lines], short && ROOM[lines], small ? 'text-2xs' : 'text-[0.8125rem]', hug ? 'flex-initial' : 'flex-1 basis-0']"
        @click.stop="(event: MouseEvent) => emit(`open`, event)"
        @dblclick.stop="emit(`enter`)"
    >
        <!-- Cut short, its whole text is the peek's first line. In here, since a dev build diffs all of a root with a comment beside it. -->
        <SessionTitle :title="title" :words="short" :quiet="quiet">
            <MarkedText :text="title" :needle="needle" :match-case="matchCase" />
        </SessionTitle>
    </button>
</template>
