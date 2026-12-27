<script setup lang="ts">
import { Button, Icon, type IconName, InfoHint, ui, useDevice } from "@intentic/ui";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { LANE_GAP_PX } from "./laneSeat";
import { type Notification, type NotificationAction, type NotificationTone, useNotifications } from "./notifications";
import { useLaneSeat } from "./useLaneSeat";
import { useSwipeAway } from "./useSwipeAway";
import { useT } from "@intentic/ui/i18n";

// The one place the app floats anything over itself: the store decides what and why, this file is the lane
// (layout, card shape, timing). The wrapper is inert; only the cards catch pointer events. It grows upward from
// the bottom-left, beside the rail and over the status bar (laneSeat.ts says why that corner), last item anchored, so
// receipts (frequent) come first and the fixed points (a question, then an alert) last.

const t = useT();

const { notifications, receipt, dismissReceipt } = useNotifications();
const { mobile } = useDevice();

// Long enough to read the sentence and reach for Undo; short enough to read as something that just happened.
const RECEIPT_MS = 7_000;
// Longer than RECEIPT_MS: a problem's sentence is longer, and expiring unread leaves a button that did nothing.
const PROBLEM_MS = 12_000;

// Holds the hovered receipt's id: a boolean could stick true if Undo removes the card without a mouseleave.
const hoveredId = ref<string>();
const announcement = ref(``);
let timer: ReturnType<typeof setTimeout> | undefined;

// `immediate`: a receipt can already be standing when this mounts, and one with no timer under it never leaves.
watch(
    [receipt, hoveredId],
    () => {
        clearTimeout(timer);
        if (receipt.value === undefined) {
            return;
        }
        announcement.value = receipt.value.title;
        if (hoveredId.value !== receipt.value.id) {
            timer = setTimeout(dismissReceipt, receipt.value.lasts ?? (receipt.value.tone === `problem` ? PROBLEM_MS : RECEIPT_MS));
        }
    },
    { immediate: true },
);

onBeforeUnmount(() => clearTimeout(timer));

// Both stand it on whatever is at the foot of the window (laneSeat.ts): a desktop beside its rail, a phone across the
// screen, over a composer or a floating press where the page has one and at the bottom edge where it has none.
const lane = ref<HTMLElement>();
const seat = useLaneSeat(
    lane,
    computed(() => notifications.value.length > 0),
);
const seatStyle = computed(() => {
    if (seat.value === undefined) {
        return undefined;
    }
    const { left, bottom } = seat.value;
    if (mobile.value) {
        return { "--lane-bottom": `${bottom}px` };
    }
    return {
        left: `${left}px`,
        bottom: `${bottom}px`,
        maxWidth: `calc(100vw - ${left + LANE_GAP_PX}px)`,
        maxHeight: `calc(100dvh - ${bottom + LANE_GAP_PX}px)`,
    };
});

// Tone changes only the glyph and colour; every card is otherwise the same box. An alert's is the material every floating
// panel is made of (anchored-overlay.css), lifted by its shadow: an outline in the accent read as an error's.
const GLYPH: Record<NotificationTone, IconName> = {
    done: `check`,
    problem: `exclamation-circle`,
    info: `info-circle`,
    warning: `exclamation-circle`,
    danger: `exclamation-circle`,
};
const TINT: Record<NotificationTone, string> = {
    done: `text-success`,
    problem: `text-warning`,
    info: `text-info`,
    warning: `text-warning`,
    danger: `text-danger`,
};

// A spinning glyph is work under way, and wears the accent the progress bar under it fills with, whatever the tone:
// an info-tinted spinner above an accent bar read as two unrelated signals on one card.
const tintOf = (entry: Notification): string => (entry.spin === true ? `text-primary-600` : TINT[entry.tone]);

// Receipt width fits its sentence; other cards take the lane's width or more if they carry a body. All
// left-align, but below `sm` they span the full lane so a narrow phone doesn't misalign.
const widthOf = (entry: Notification): string => {
    if (entry.kind === `receipt`) {
        return `w-full sm:w-auto sm:max-w-[22rem]`;
    }
    if (entry.kind === `call`) {
        return `w-full sm:w-auto`;
    }
    if (entry.wide !== true) {
        return `w-full sm:w-[22rem]`;
    }
    // An alert's holds somebody's words and the reader's own, which want a line's length of their own to be read in.
    return entry.kind === `alert` ? `w-full sm:w-[36rem]` : `w-full sm:w-[32rem]`;
};

// Whether the card is a single line or has a detail row below: a bare sentence stays one line, keeping actions on
// the same row rather than reading as a new item.
const compact = (entry: Notification): boolean => entry.detail === undefined && entry.body === undefined;

// THE CARDS, each with the key its frame is kept by. A story's moments share one frame (`story`), so the card a press was
// made on is the card that answers it; its words fade in anew on each later moment, while the first moment arrives with
// the lane's own entrance. Two of one story on screen at once (never meant, but a source cannot see the others) keep
// their own keys rather than collide.
const firstMoment = new Map<string, string>();
const cards = computed(() => {
    const told = new Set<string>();
    const drawn = notifications.value.map((entry) => {
        const story = entry.story !== undefined && !told.has(entry.story) ? entry.story : undefined;
        if (story === undefined) {
            return { entry, key: entry.id, later: false };
        }
        told.add(story);
        const key = `story:${story}`;
        const first = firstMoment.get(key) ?? entry.id;
        firstMoment.set(key, first);
        return { entry, key, later: first !== entry.id };
    });
    for (const key of firstMoment.keys()) {
        if (!drawn.some((card) => card.key === key)) {
            firstMoment.delete(key);
        }
    }
    return drawn;
});

// A question interrupts (`alert`); a condition is announced politely (`status`); a receipt gets no role since the
// live region below already reads it, avoiding a double announcement. An alert is a named region, since its clock ticks
// inside it, and its title interrupts once from the region at the foot.
const ROLE: Partial<Record<Notification[`kind`], string>> = { question: `alert`, condition: `status`, alert: `region`, call: `region` };
// The two whose body is the whole card.
const drawsItself = (entry: Notification): boolean => entry.kind === `alert` || entry.kind === `call`;
const alerting = computed(() => notifications.value.findLast(drawsItself)?.title);

const swipe = useSwipeAway();
// What a finger pushing the card away comes to: gone, for whatever can go. A held condition stays until it is over.
const dismissing = (entry: Notification): (() => void) | undefined => (entry.kind === `receipt` ? dismissReceipt : entry.dismiss);

// An action retires its own receipt: what it reported is no longer true. A held item isn't the host's to remove;
// its source decides when it stops being true. The action's work is handed back to its Button, which holds itself
// (spinner, no second press) until it settles: a press that started work and drew nothing was pressed again.
const press = (entry: Notification, action: NotificationAction): void | Promise<void> => {
    if (entry.kind === `receipt`) {
        dismissReceipt();
    }
    return action.run();
};
</script>

<template>
    <!-- Clipping at the top retires overflowing receipts while keeping fixed questions reachable. A clip path rather than
         `overflow`, which cut every card's shadow off at the lane's own box and left square corners of it under round ones. -->
    <div
        ref="lane"
        data-area="notifications"
        class="pointer-events-none fixed z-50 flex flex-col justify-end gap-2 [clip-path:inset(-0.75rem_-5rem_-5rem)]"
        :class="
            mobile
                ? `inset-x-3 bottom-[max(var(--lane-bottom,0.75rem),calc(0.75rem+env(safe-area-inset-bottom)))] max-h-[calc(100dvh-var(--lane-bottom,0.75rem)-0.75rem-env(safe-area-inset-top))] items-end`
                : `lane-seat bottom-3 left-3 max-h-[calc(100dvh-1.5rem)] max-w-[calc(100vw-1.5rem)] items-start`
        "
        :style="seatStyle"
    >
        <!-- `appear`, because each card is born inside its own <Transition>, which otherwise plays only a later toggle:
             without it a new card popped in and only a leaving one moved. -->
        <Transition v-for="{ entry, key, later } in cards" :key="key" name="lane" appear>
            <div
                class="pointer-events-auto max-w-full"
                :class="[
                    widthOf(entry),
                    drawsItself(entry) ? `ui-anchored-surface rounded-xl` : `rounded-lg border border-line-strong bg-card p-3 shadow-lg max-md:p-3.5`,
                    dismissing(entry) !== undefined && `touch-pan-y`,
                ]"
                :role="ROLE[entry.kind]"
                :aria-label="drawsItself(entry) ? entry.title : undefined"
                @mouseenter="entry.kind === `receipt` && (hoveredId = entry.id)"
                @mouseleave="entry.kind === `receipt` && hoveredId === entry.id && (hoveredId = undefined)"
                @pointerdown="swipe.down($event, dismissing(entry))"
                @pointermove="swipe.move"
                @pointerup="swipe.up"
                @pointercancel="swipe.up"
            >
                <!-- Two columns, not an icon beside a stack: the glyph is a grid item in the title's row (`self-center`).
                     Keyed by the entry, so a story's next moment draws its words afresh in the frame the last one stood in. -->
                <component :is="entry.body" v-if="drawsItself(entry)" />
                <div v-else :key="entry.id" class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2" :class="later && `lane-moment`">
                    <Icon
                        :name="entry.icon ?? GLYPH[entry.tone]"
                        class="self-center text-xs"
                        :class="tintOf(entry)"
                        :spin="entry.spin === true"
                        aria-hidden="true"
                    />
                    <!-- Every control here is drawn bigger than the sentence and pulled back by the same amount, so the row
                         stays one line tall and the card can't grow padding it never asked for. -->
                    <div class="flex min-w-0 items-center gap-2">
                        <!-- Wraps rather than truncating: a problem or condition needs the full reason, not an ellipsis mid-sentence. -->
                        <p class="min-w-0 flex-1 break-words text-xs font-medium text-content max-md:text-sm">{{ entry.title }}</p>
                        <!-- The one-line card keeps its press on the sentence's own row. -->
                        <Button
                            v-for="action in compact(entry) ? (entry.actions ?? []) : []"
                            :key="action.label"
                            size="small"
                            :tier="action.tier ?? `boring`"
                            :tone="action.tone"
                            :label="action.label"
                            class="-my-1 shrink-0"
                            v-tooltip.top="action.hint"
                            @click="press(entry, action)"
                        />
                        <!-- The paragraph nobody needs but somebody will want, kept off the card until asked for. -->
                        <InfoHint v-if="entry.hint" class="shrink-0" :label="entry.title">
                            <span class="block text-xs text-content">{{ entry.hint }}</span>
                        </InfoHint>
                        <button
                            v-if="entry.dismiss"
                            type="button"
                            :class="ui.iconButton(`-my-1`)"
                            :aria-label="t(`ui.action.dismiss`)"
                            @click="entry.dismiss()"
                        >
                            <Icon name="times" class="text-xs" />
                        </button>
                    </div>
                    <p v-if="entry.detail" class="col-start-2 mt-0.5 break-words text-2xs text-muted max-md:text-xs">{{ entry.detail }}</p>
                    <!-- Escape hatch for content that isn't two strings (a composed turn, per-folder upload progress); the gap
                         rides on the body's own root, so a body with nothing to draw must render no element at all. -->
                    <component :is="entry.body" v-if="entry.body" class="col-start-2 mt-2" />
                    <div v-if="!compact(entry) && entry.actions && entry.actions.length > 0" class="col-start-2 mt-2 flex items-center justify-end gap-1">
                        <Button
                            v-for="action in entry.actions"
                            :key="action.label"
                            size="small"
                            :tier="action.tier ?? `boring`"
                            :tone="action.tone"
                            :label="action.label"
                            v-tooltip.top="action.hint"
                            @click="press(entry, action)"
                        />
                    </div>
                </div>
            </div>
        </Transition>
    </div>
    <!-- Announces what the cards can't: politely, since only a question's own `role="alert"`, and an alert's title, may interrupt. -->
    <span class="sr-only" aria-live="polite">{{ announcement }}</span>
    <span class="sr-only" role="alert">{{ alerting }}</span>
</template>

<style scoped>
/* The lane glides to a new floor (a docked terminal opening, closing, or dragged) rather than jumping, so a standing
   card reads as the same card moving with what it stands on. */
.lane-seat {
    transition: bottom 150ms ease;
}
:root[data-motion="reduced"] .lane-seat {
    transition: none;
}
/* Same direction in and out, so an expiring card and a dismissed one read as the same object leaving. */
.lane-enter-active,
.lane-leave-active {
    transition:
        transform 200ms ease,
        opacity 200ms ease;
}
.lane-enter-from,
.lane-leave-to {
    opacity: 0;
    transform: translateY(0.5rem);
}
/* A story's next moment in the frame its last one stood in: the words rise into place, short of the lane's own
   entrance, so it reads as the same card answering rather than a new one arriving. */
.lane-moment {
    animation: lane-moment 220ms ease-out;
}
@keyframes lane-moment {
    from {
        opacity: 0;
        transform: translateY(0.25rem);
    }
}
:root[data-motion="reduced"] .lane-moment {
    animation: none;
}
</style>
