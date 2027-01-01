<script setup lang="ts">
import { sandboxNoticeOf } from "@intentic/sandbox-contract/events/sandbox-notice";
import { formatElapsed, toneInk, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useId } from "vue";
import { useAudience } from "../../../../app/useAudience";
import { useChatSurface } from "../../../../models/conversations/tools/chatToolSurface";
import type { ChatIncident } from "../../../../models/conversations/transcript/chatIncidents";
import type { TurnReceipt } from "../../../../models/conversations/transcript/noticeLayout";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { timeSpentWords } from "../../../../models/conversations/transcript/sandboxNotice";
import { timeSlicesOf } from "../../../../models/conversations/transcript/turnTimeSplit";
import { choiceName } from "../../../../models/harness/harnessProfile";
import { noticePartsOf } from "./noticeParts";
import ChatClock from "../asides/ChatClock.vue";
import NoticeRow from "./NoticeRow.vue";
import { sliceFill } from "./noticeTimeLook";
import NoticeTimeSplit from "./NoticeTimeSplit.vue";

/* A TURN'S RECEIPT: how it went, in one quiet line at its foot, and what happened to its machinery behind the count
   (noticeLayout.ts). Switches, cache, re-reads, rebases, installs and the retries something got past are not lines down
   the column any more; they are here, a press away, each drawn as the event it was (NoticeRow). The line says how the
   turn ended and how long it ran, where its work went, and how many events there were, with a dot when one was a
   problem or a warning. While the turn still runs its place on the line is the status line's (ChatTurnStatus), with the
   count at the end, so what says "Thinking 14s" becomes what says "Done in 1m 32s" where it stood; a run that is parked
   on a card, or goes on in a later turn, shows the count alone.
   A turn the sandbox said where its time went (a `timeSpent` row, turnTimeSplit.ts) draws that as a thin bar after how
   long it ran, a part per colour, and the bar opens the split in place; it is never one of the events (2026-12-14). */

const props = defineProps<{
    receipt: TurnReceipt;
    // The turn is still being written.
    live: boolean;
    // The status line stands on this receipt: it is the turn's foot, and the turn is at work (ChatPaneTurns).
    working: boolean;
    // The refusal incident each drawn row stands for (chatIncidents.ts).
    incidents: ReadonlyMap<number, ChatIncident>;
}>();

const t = useT();
const surface = useChatSurface();
const { audience } = useAudience();

const ending = computed(() => {
    if (props.live) {
        return undefined;
    }
    if (props.receipt.stopped) {
        return { icon: `stop` as const, words: t(`chat.noticeReceipt.stopped`) };
    }
    // The wall time its split adds up to where the sandbox said one, so the line and the bar beside it agree.
    const ms = props.receipt.time?.wallMs ?? props.receipt.durationMs;
    return { icon: `check-circle` as const, words: ms === undefined ? t(`chat.noticeReceipt.done`) : t(`chat.noticeReceipt.doneIn`, { elapsed: formatElapsed(ms / 1000) }) };
});

// Where its time went: a bar on the line once it ended, the split behind it, the bar's one sentence for a screen reader.
const time = computed(() => {
    const spent = props.receipt.time;
    if (spent === undefined || ending.value === undefined) {
        return undefined;
    }
    return { spent, said: timeSpentWords(spent), slices: timeSlicesOf(spent).map((slice) => ({ part: slice.part, ms: slice.ms, fill: sliceFill(slice) })) };
});
const timeOpen = ref(false);
const timeId = useId();

// Where the work went, in a word or two, in the audience's own words: "land" for a developer, "accept" for a maker.
type LandCode = `landed` | `homeLanded` | `landHeld` | `landConflict` | `intoParent` | `intoParentClash`;
const LAND_WORDS = {
    developer: {
        landed: () => t(`chat.noticeReceipt.land.developer.landed`),
        homeLanded: () => t(`chat.noticeReceipt.land.developer.homeLanded`),
        landHeld: () => t(`chat.noticeReceipt.land.developer.landHeld`),
        landConflict: (files: number) => t(`chat.noticeReceipt.land.developer.landConflict`, { count: files }, files),
        intoParent: () => t(`chat.noticeReceipt.land.developer.intoParent`),
        intoParentClash: () => t(`chat.noticeReceipt.land.developer.intoParentClash`),
    },
    maker: {
        landed: () => t(`chat.noticeReceipt.land.maker.landed`),
        homeLanded: () => t(`chat.noticeReceipt.land.maker.homeLanded`),
        landHeld: () => t(`chat.noticeReceipt.land.maker.landHeld`),
        landConflict: (files: number) => t(`chat.noticeReceipt.land.maker.landConflict`, { count: files }, files),
        intoParent: () => t(`chat.noticeReceipt.land.maker.intoParent`),
        intoParentClash: () => t(`chat.noticeReceipt.land.maker.intoParentClash`),
    },
} as const satisfies Readonly<Record<`developer` | `maker`, Readonly<Record<LandCode, (files: number) => string>>>>;
const landWords = (row: ChatMessage): string | undefined => {
    const notice = sandboxNoticeOf(row);
    const words = LAND_WORDS[audience.value];
    switch (notice?.code) {
        case `landed`:
            // A home's lands are committed too.
            return surface.home?.() === true || notice.params?.land !== undefined ? words.homeLanded() : words.landed();
        case `landHeld`:
        case `intoParent`:
            return words[notice.code]();
        case `landConflict`:
        case `intoParentClash`:
            return words[notice.code](notice.params.files);
        default:
            return undefined;
    }
};
const land = computed(() => {
    const row = props.receipt.land;
    const words = row === undefined ? undefined : landWords(row);
    return row === undefined || words === undefined ? undefined : { words, tone: noticePartsOf(row, audience.value).tone };
});

// Which harness the turn ran on, where it was not the full one: a quiet word on the line, its account in the list.
const ranAs = computed(() => (props.receipt.profile === undefined ? undefined : t(`chat.noticeReceipt.ranAs`, { profile: choiceName(props.receipt.profile) })));

const count = computed(() => props.receipt.rows.length);
const mark = computed(() => (props.receipt.problems > 0 ? `danger` : props.receipt.warnings > 0 ? `warning` : undefined));
const marked = computed(() => {
    if (props.receipt.problems > 0) {
        return t(`chat.noticeReceipt.problems`, { count: props.receipt.problems }, props.receipt.problems);
    }
    return props.receipt.warnings > 0 ? t(`chat.noticeReceipt.warnings`, { count: props.receipt.warnings }, props.receipt.warnings) : undefined;
});
const open = ref(false);
const listId = useId();
</script>

<template>
    <!-- A turn still running whose only row so far says where an earlier run's time went has nothing to say yet. -->
    <div v-if="working || ending || count > 0" class="chat-meta flex w-full min-w-0 flex-col" data-notice-receipt>
        <div class="chat-clock-host flex min-h-7 min-w-0 items-center gap-x-2 text-2xs text-subtle">
            <!-- What a turn at work is doing (ChatTurnStatus), from whoever draws a running one. -->
            <slot v-if="working" name="status" />
            <template v-else-if="ending">
                <span class="chat-mark"><Icon :name="ending.icon" class="text-xs" :class="ending.icon === `stop` ? `text-subtle` : toneInk(`success`)" /></span>
                <!-- Where its time went: how long it ran, underlined by its split, a part per colour, which opens the split.
                     Under the words rather than beside them, so the line keeps the width its other words had. -->
                <button
                    v-if="time"
                    type="button"
                    :class="ui.iconButton({ wide: true }, `relative -mx-1 px-1 tabular-nums`)"
                    :aria-expanded="timeOpen"
                    :aria-controls="timeId"
                    :aria-label="time.said"
                    data-notice-receipt-time
                    @click="timeOpen = !timeOpen"
                >
                    {{ ending.words }}
                    <span class="absolute inset-x-1 bottom-0.5 flex h-0.5 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
                        <span v-for="slice in time.slices" :key="slice.part" class="min-w-0.5" :class="slice.fill" :style="{ flex: `${slice.ms} 1 0%` }" />
                    </span>
                </button>
                <span v-else class="shrink-0 text-muted tabular-nums">{{ ending.words }}</span>
            </template>
            <template v-if="land && !working">
                <span v-if="ending" aria-hidden="true">·</span>
                <span class="min-w-0 truncate font-medium" :class="toneInk(land.tone)" data-notice-receipt-land>{{ land.words }}</span>
            </template>
            <template v-if="ranAs && !working">
                <!-- Two short words in every language, kept whole. A phone has no room for them beside where the work went, which is
                     what a reader looks for: there they are in the list alone. -->
                <span v-if="ending || land" class="@max-[25rem]:hidden" aria-hidden="true">·</span>
                <span class="shrink-0 @max-[25rem]:hidden" data-notice-receipt-profile>{{ ranAs }}</span>
            </template>
            <!-- When it ended, to a pointer on the line. Only the room left over is its: where there is not enough it wraps out of
                 sight, rather than cutting the words beside it short for a time nobody has asked for. -->
            <span class="flex h-lh min-w-1 flex-1 flex-wrap overflow-hidden">
                <i class="w-0" aria-hidden="true"></i>
                <ChatClock v-if="ending" :at="receipt.endedAt" />
            </span>
            <!-- Its plate ends at the column's edge: past it is the reader's gutter, where the fork mark stands (ChatForkCut). -->
            <button
                v-if="count > 0"
                type="button"
                :class="ui.iconButton({ tone: `subtle`, wide: true })"
                :aria-expanded="open"
                :aria-controls="listId"
                data-notice-receipt-count
                @click="open = !open"
            >
                <span v-if="mark" :class="ui.dot({ tone: mark })" aria-hidden="true" />
                <span class="tabular-nums">{{ t(`chat.noticeReceipt.events`, { count }, count) }}</span>
                <span v-if="marked" class="sr-only">{{ marked }}</span>
                <Icon name="chevron-down" class="text-2xs transition" :class="open && `rotate-180`" aria-hidden="true" />
            </button>
        </div>
        <NoticeTimeSplit v-if="time && timeOpen" :id="timeId" :time="time.spent" />
        <div v-if="open && count > 0" :id="listId" class="flex flex-col pb-1" data-notice-receipt-list>
            <NoticeRow v-for="row in receipt.rows" :key="row.id" :message="row" :incident="incidents.get(row.id)" listed />
        </div>
    </div>
</template>
