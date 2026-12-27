<script setup lang="ts">
import { Button, type Tip, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { SELF_START_GLYPHS } from "../../../../models/agent-status/agentStatus-clock";
import type { CardClock } from "./cardClock";
import CutFact from "./face/CutFact.vue";
import type { FactCuts } from "./face/factCuts";

// An agent card's closing-row "when": a watch, when it goes again by itself (a limit's resend, a message held for memory
// or booked for later) or a cache countdown. The running elapsed and the settled age are the header corner's
// (AgentCardWhen); which of them speaks is decided once, in cardClock.ts. Live clock ticks redraw only this seat.

const { clock, busy, line, row, led, cuts } = defineProps<{
    clock: CardClock;
    // An action of the card's own is in flight, so the watch's stop press is pressed out.
    busy: boolean;
    // On a line of its own (AgentCard's `watchAside`): the label starts at the card's left edge, as its other lines do,
    // rather than closing up to the clock at the right.
    line?: boolean;
    // At the end of a card drawn as a row (AgentCard `row`), over which the hover bar lies: the time alone, a watch's Stop
    // being the row menu's. Swapped in there on hover, it took the countdown away and lay unseen under the bar.
    row?: boolean;
    // The card's line starts with this reading's glyph (cardLead.ts), so it is not drawn a second time here.
    led?: boolean;
    // What the row it closes has given up for the login on it (factCuts.ts): `clock` leaves it its glyph and its time.
    cuts?: FactCuts | undefined;
}>();
const emit = defineEmits<{
    unwatch: [];
    // The job a watch waits on sits at a prompt: Stop ends that command, which disarms its watch first.
    stopJob: [jobId: string];
    // Either cache mark was pressed; the card anchors the keep-warm panel on the press.
    warm: [event: MouseEvent];
}>();

const t = useT();
const { mobile } = useDevice();
const { shown, warm, cooling, keepable, watch, prompt, stopsCommand } = clock;

// A mark's hover says what its press opens on: the same state in the same words, and that it can be held longer.
const pressable = (hint: Tip): Tip => (keepable.value ? { ...hint, note: t(`agents.promptCache.keepLonger`) } : hint);
// The glyph says what goes, so the words can be only when (agentStatus-clock's SELF_START_GLYPHS).
const glyph = computed(() => SELF_START_GLYPHS[shown.value?.kind ?? `back`]);
</script>

<template>
    <!-- Takes the date's slot: "⟳ in 62m", "sends in 12m", "back in 27m" tell the reader something to plan around, unlike "last active". -->
    <!-- Capped so a long label ("sends after <a title> lands") truncates instead of pushing past the card's edge; the peek says it whole. -->
    <span v-if="shown !== undefined" class="relative inline-flex min-w-0 max-w-60 items-baseline gap-1">
        <Icon v-if="!led" :name="glyph" class="shrink-0 text-2xs" />
        <CutFact step="clock" :cuts="cuts" class="min-w-0 truncate tabular-nums">
            {{ shown.text }}
            <template #short><span class="block max-w-24 truncate">{{ shown.text }}</span></template>
        </CutFact>
    </span>
    <!-- A hold on the cache, running or stopped early: the corner says until when it is warm, or since when it went cold. -->
    <button
        v-else-if="warm !== undefined"
        type="button"
        class="relative inline-flex shrink-0 items-baseline gap-1 hover:underline"
        :class="warm.cold ? 'text-warning' : 'text-link'"
        :aria-label="warm.text"
        v-tooltip.top="pressable(warm.hint)"
        @click.stop="emit(`warm`, $event)"
    >
        <Icon :name="warm.icon" class="shrink-0 text-2xs" />
        <CutFact step="clock" :cuts="cuts" class="tabular-nums">{{ warm.text }}<template #short>{{ warm.time }}</template></CutFact>
    </button>
    <!-- Borrows the date's slot for the last fifth of the cache's life: for that minute or twelve, "answering now is cheap" is worth more than "4m ago", and it hands the slot straight back. -->
    <button
        v-else-if="cooling !== undefined"
        type="button"
        class="relative inline-flex shrink-0 items-baseline gap-1 hover:underline"
        :class="cooling.near ? 'font-medium text-link' : 'text-muted'"
        :aria-label="`${cooling.text} ${cooling.countdown}`"
        v-tooltip.top="pressable(cooling.hint)"
        @click.stop="emit(`warm`, $event)"
    >
        <Icon name="bolt" class="shrink-0 text-2xs" />
        <CutFact step="clock" :cuts="cuts">{{ cooling.text }}</CutFact><span class="tabular-nums">{{ cooling.countdown }}</span>
    </button>

    <!-- A watch whose command sits at a prompt: what is waiting and for how long, in the watch's slot, with the press that
    ends it. One row of siblings, so the words are the only part that gives way: nested, the glyph and clock were squeezed
    under the press on a narrow card. -->
    <!-- Fills what the line leaves it, words in a size container like the running readout's below, so they never wrap the corner. -->
    <span v-if="prompt !== undefined" class="flex min-w-0 flex-1 items-center gap-1.5 font-medium text-warning">
        <span class="@container min-w-4 flex-1 truncate" :class="line ? '' : 'text-right'" data-line-rest
            ><Icon v-if="!led" name="terminal" class="mr-1.5 text-2xs" /><span class="hidden @[4.5rem]:inline">{{
                t(`agents.agentStatus.waitingForInput`)
            }}</span></span
        >
        <span class="shrink-0 tabular-nums">{{ prompt.elapsed }}</span>
        <Button
            v-if="!row"
            size="small"
            tier="quiet"
            class="-my-1.5 shrink-0"
            :aria-label="t(`agents.agentCard.stopCommand`)"
            v-tooltip.top="{ title: t(`agents.agentCard.stopCommand`), note: t(`agents.agentCard.stopCommandNote`) }"
            :disabled="busy"
            @click.stop="emit(`stopJob`, prompt.jobId)"
        >
            {{ t(`ui.action.stop`) }}
        </Button>
    </span>
    <!-- Same slot and grammar as the running tool and the settled date: a card is only ever one of those three things at a time. -->
    <!-- Fills what the line leaves it, words in a size container like the running readout's below: a watch's label names a whole CI run, and sized to that it pushed the corner onto a row of its own. -->
    <span v-else-if="watch !== undefined" class="flex min-w-0 flex-1 items-center gap-1.5 font-medium text-link">
        <span class="@container min-w-4 flex-1 truncate" :class="line ? '' : 'text-right'" data-line-rest
            ><Icon v-if="!led" name="eye" class="mr-1.5 text-2xs" /><span class="hidden @[4.5rem]:inline">{{ watch.text }}</span></span
        >
        <!-- Countdown and press share one cell at the card's right edge: the press shows only on hover, and reserving its
             width beside the countdown left a blank gap there that the countdown never reached. Hovering the card swaps
             the countdown for the press in place (the cell is as wide as the wider of the two), so the row's width and
             height stay the same. On a phone there is no hover, so the press stays visible beside the countdown. -->
        <span class="shrink-0 items-center" :class="mobile ? 'flex gap-1.5' : 'grid justify-items-end'">
            <!-- The one visible way to disarm a watch; its negative margin keeps the 26px button from making the summary row taller than a card without a watch. Previously the only way was a right-click menu or a drag, neither discoverable from the readout that announces it. -->
            <Button
                v-if="!row"
                size="small"
                tier="quiet"
                class="peer -my-1.5 shrink-0"
                :aria-label="stopsCommand ? t(`agents.agentCard.stopCommand`) : t(`agents.words.stopWatching`)"
                v-tooltip.top="{ title: stopsCommand ? t(`agents.agentCard.stopCommand`) : t(`agents.words.stopWatching`), note: t(`agents.agentCard.chatWontWake`) }"
                :disabled="busy"
                :class="mobile ? 'order-last opacity-60' : '[grid-area:1/1] opacity-0 focus-visible:opacity-100 group-hover:opacity-100'"
                @click.stop="emit(`unwatch`)"
            >
                {{ t(`ui.action.stop`) }}
            </Button>
            <!-- After the press in the DOM so it paints above it (and takes the clicks) while the press is hidden. -->
            <span
                class="tabular-nums"
                :class="mobile || row ? '' : '[grid-area:1/1] group-hover:invisible peer-focus-visible:invisible'"
            >{{ watch.countdown }}</span>
        </span>
    </span>

</template>
