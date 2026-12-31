<!-- Shared session-card shell for every rail. -->
<script setup lang="ts">
import { formatElapsed, type IconName, StatusBadge, timeAgo, type Tip } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { computed } from "vue";
import type { StandingChip } from "../../../models/agent-status/agentStatus-chips";
import type { CardLead as Lead } from "../../../models/agent-status/cardLead";
import { sandboxNow } from "../../../models/agent-status/sandboxClock";
import { markSegments } from "../../../lib/markSegments";
import { vSelectionBlade } from "../../../models/fleet/board/selectionBlade";
import CardLead from "../../../parts/fleet/CardLead.vue";
import AgentCardDate from "../../../parts/fleet/AgentCardDate.vue";
import SessionTitle from "../../../parts/fleet/SessionTitle.vue";
import type { TitleWords } from "../../../models/agent-status/titleWords";
import { useT } from "@intentic/ui/i18n";

const t = useT();

const props = defineProps<{
    title: string;
    // The title's short form, drawn instead of it while nothing is searched for.
    words?: TitleWords;
    // Filter term, already in lower case: where the title holds it, case aside, is marked.
    needle?: string;
    // How a session's row stands, the mark it starts with, decided as its board card's is (cardLead.ts).
    lead?: Lead;
    // The glyph a row that isn't a session starts with instead.
    icon?: IconName;
    // Why this row needs the reader, or that it has news: the corner's word, decided by agentStatus.standingChip so a
    // rail row and its board card say and tint the same thing.
    chip?: StandingChip;
    // When the turn in flight started, drawn as its running time where a settled row draws its age. What the turn is doing
    // is not drawn: it is a sentence that changes every few seconds, and down a list of chats it
    // doubled every working row's height to say what the chat itself says once opened.
    since?: number;
    // When the row's chat last settled, drawn as its age at the row's end while no turn runs.
    at?: number;
    // True when this card's chat is open in a column: ring and lifted surface, same weight for every open column.
    selected?: boolean;
    // True for a selected card that is not the focused one (another column's chat): the same ring and wash, without the
    // blade's sweep, so several open columns never sweep at once.
    still?: boolean;
    // True when the session needs the user: left-edge bar, kept separate from selection so both can show at once.
    attention?: boolean;
    // True for a container of rows (a workflow run) rather than a row itself; matches its board card's dashed border.
    dashed?: boolean;
    // True while a card is only being previewed (Conversation.peek), swept once focus leaves it: a dashed edge on screen, words
    // for a screen reader. The dashes are the 1px border every card already has, so the look grows nothing; they take their
    // ink from --card-border, since .session-card rests every border at transparent (as WorkflowRunCard's do).
    peek?: boolean;
}>();

// The card reads the shared clock itself, armed only while it draws an elapsed readout, so a settled rail ticks
// nothing and a running one redraws one card rather than the list around it.
// On the sandbox's clock, which stamped `since` (sandboxClock.ts): a browser clock running fast drew a fresh turn as minutes old.
const tick = useNow(() => props.since !== undefined);
const now = computed(() => sandboxNow(tick.value));

const titleRuns = computed(() => markSegments(props.title, props.needle ?? ``));
// A chip standing for more than its word carries its own hover (a failure's words, when a scheduled card's messages
// go), as on the board's card. Of the rest only "Updated" earns one: "New" already says unopened, while this hides when
// you last looked.
const chipHint = computed((): Tip | undefined =>
    props.chip?.hint ??
    (props.chip?.seenAt === undefined
        ? undefined
        : { title: props.chip.label, rows: [{ label: t(`common.railCard.lastOpened`), value: timeAgo(props.chip.seenAt, { days: true }) }] }),
);
</script>

<template>
    <button
        type="button"
        class="session-card group flex w-full min-w-0 shrink-0 scroll-mt-8 flex-col gap-1.5 rounded-2xl border p-3 text-left text-2xs"
        :class="[
            { 'session-card-on': selected, 'session-card-attention': attention, 'border-dashed': dashed || peek },
            { '[--card-border:var(--color-line-strong)]': peek },
        ]"
        v-selection-blade="selected && !still"
    >
        <!-- ONE LINE A ROW: the mark, the title, and at the row's end what it carries, closed by its time. Read down the
             left for names and down the right for how long ago, or for how long it has been working: the same two columns
             Past chats keeps under it, so the sheet reads as one list rather than three layouts. -->
        <span class="flex w-full min-w-0 items-center gap-2">
            <!-- The board card's own mark, in a seat of the same width (CardLead). -->
            <CardLead v-if="lead !== undefined" :lead="lead" class="h-6" />
            <!-- A row that is not a session (a workflow run) starts with its glyph. -->
            <span v-else-if="icon !== undefined" class="flex h-6 w-4.5 shrink-0 items-center justify-center">
                <Icon :name="icon" class="text-base text-link" />
            </span>
            <!-- One line; the whole title is in the row's hover card. -->
            <span class="-mb-0.5 min-w-0 flex-1 truncate pb-0.5 text-xs font-semibold leading-4 text-content">
                <SessionTitle :title="title" :words="(needle ?? ``) === `` ? words : undefined">
                    <span v-for="(run, index) in titleRuns" :key="index" :class="run.hit ? 'rounded-sm bg-primary-600/30 text-content' : ''">{{
                        run.text
                    }}</span>
                </SessionTitle>
                <!-- The dashed edge is invisible to screen readers; stated in text since this element's role doesn't accept aria-label. -->
                <span v-if="peek" class="sr-only">{{ t(`common.railCard.temporary`) }}</span>
            </span>
            <!-- The row's marks, each its own item on the line, so a slot that draws nothing leaves no gap. Muted, the card's
                 own ink, as reference marks are: colour here is reserved for what matters. -->
            <slot name="meta" />
            <slot name="trailing" />
            <!-- The corner's marks, as on the board's card (its stamps). -->
            <slot name="corner" />
            <!-- Why it needs the reader, in the words its board card uses. -->
            <StatusBadge
                v-if="chip !== undefined"
                v-tooltip.top="chipHint"
                :variant="chip.variant"
                :loud="chip.loud"
                :icon="chip.icon"
                size="xs"
                :label="chip.label"
                class="shrink-0"
            />
            <!-- THE ROW ENDS ON ITS TIME, as a child's row under it does (ChildRow): while it works, its turn's clock in the
                 working ink and nothing else, since a spinner beside a running clock says the same thing twice; settled, its
                 age. Both hold one width, so the times of a lane end on one edge. -->
            <span v-if="since !== undefined" class="min-w-12 shrink-0 text-right text-2xs font-medium tabular-nums text-link" data-row-time>{{
                formatElapsed((now - since) / 1000, { units: 1 })
            }}</span>
            <span
                v-else-if="at !== undefined"
                class="flex h-4 min-w-12 shrink-0 items-center justify-end text-2xs text-subtle"
                data-row-time
            >
                <AgentCardDate :at="at" />
            </span>
        </span>
    </button>
</template>
