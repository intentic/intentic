<script setup lang="ts">
import { BrandMark, Button, growTextarea, Icon, timeAgo, ui, useCopied } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { composingKey } from "@intentic/ui/keys";
import { errorMessage } from "@intentic/base/errors";
import { type Alert, type AlertAnswer, isOpenAlert } from "@intentic/sandbox-contract/schemas/alerts";
import { computed, nextTick, ref, useTemplateRef, watch } from "vue";
import { ALERT_HOLD_UNDER_MS, alertClock, isFailedAlert } from "../../models/alerts/alertDesk";
import { alertChoice, alertFocusAsked, alertFolded, alertWords, foldAlert, pickAlertChoice, writeAlertWords } from "../../models/alerts/alertDrafts";
import { useAlertDesk } from "../../models/alerts/useAlertDesk";
import { commandShortcut } from "../../workbench/commands/useCommands";

// The card an alert stands on, whole: the lane gives it only a frame (NotificationHost.vue). Read top to bottom it is the
// whole job: what happened and how long is left, its own words, the reply ready to send, the others to swap in, what
// happens if nobody does. It never takes the caret by itself: it stands over somebody's typing, where a stolen Enter
// would send words nobody chose. Its shortcut goes to the box, and Enter there sends.

const t = useT();
const { front, waiting, ahead, answer, putAway } = useAlertDesk();

const open = computed(() => front.value !== undefined && isOpenAlert(front.value));
const failed = computed(() => front.value !== undefined && isFailedAlert(front.value));
const now = useNow(open);
const clock = computed(() => (front.value === undefined ? undefined : alertClock(front.value, now.value + ahead.value)));
const minute = useNow(open, 60_000);
const age = computed(() => {
    const at = front.value?.source?.at;
    return at === undefined ? undefined : timeAgo(at, { now: minute.value + ahead.value });
});

const folded = computed(() => open.value && front.value !== undefined && alertFolded(front.value));
const fold = (next: boolean): void => {
    if (front.value !== undefined) {
        foldAlert(front.value, next);
    }
};

// Paragraphs a line apart: the blank lines between them would be a third of what the card shows.
const quote = computed(() => front.value?.source?.quote?.replaceAll(/\n{2,}/gu, `\n`));

/* THE WORDS. */

// Typing as the time runs out asks once for a little more of it: whoever raised this may act the moment it lapses.
const asked = new Set<string>();
const keepOpen = (alert: Alert): void => {
    if (clock.value === undefined || clock.value.over || clock.value.leftMs > ALERT_HOLD_UNDER_MS || asked.has(alert.id)) {
        return;
    }
    asked.add(alert.id);
    // allow(silent-catch): refused means it just ended, which the card is about to say by itself
    void answer(alert.id, { kind: `hold` }).catch(() => undefined);
};

const text = computed({
    get: () => (front.value === undefined ? `` : alertWords(front.value)),
    set: (words: string) => {
        if (front.value !== undefined) {
            writeAlertWords(front.value, words);
            keepOpen(front.value);
        }
    },
});
const others = computed(() => {
    const alert = front.value;
    return alert === undefined ? [] : alert.choices.filter((choice) => choice.id !== alertChoice(alert)).map(({ id }) => ({ id, text: alertWords(alert, id) }));
});
// Said only once it matters: within a few words of the limit, or past it.
const NEAR_LIMIT = 30;
const room = computed(() => (front.value?.limit === undefined ? undefined : front.value.limit - text.value.length));

const box = useTemplateRef<HTMLTextAreaElement>(`box`);
const caretToEnd = async (): Promise<void> => {
    await nextTick();
    box.value?.focus();
    box.value?.setSelectionRange(text.value.length, text.value.length);
};
watch([box, text], () => growTextarea(box.value), { flush: `post` });
watch(alertFocusAsked, caretToEnd);
const pick = (choice: string): void => {
    if (front.value !== undefined) {
        pickAlertChoice(front.value, choice);
        void caretToEnd();
    }
};

/* THE ANSWER. */

const refused = ref<{ readonly id: string; readonly words: string }>();
const refusal = computed(() => (refused.value?.id === front.value?.id ? refused.value?.words : undefined));
let answering = false;
const reply = async (alert: Alert, said: AlertAnswer): Promise<void> => {
    // A second Enter before the first has answered would be told the alert is over, over the reader's own reply.
    if (answering) {
        return;
    }
    answering = true;
    refused.value = undefined;
    try {
        await answer(alert.id, said);
    } catch (error) {
        refused.value = { id: alert.id, words: errorMessage(error) };
    } finally {
        answering = false;
    }
};
const sendable = computed(() => text.value.trim() !== `` && (room.value ?? 0) >= 0 && clock.value?.over !== true);
const send = async (): Promise<void> => {
    if (front.value !== undefined && open.value && sendable.value) {
        await reply(front.value, { kind: `send`, choice: alertChoice(front.value), text: text.value.trim() });
    }
};
const skip = async (): Promise<void> => {
    if (front.value !== undefined) {
        await reply(front.value, { kind: `skip` });
    }
};
const onKey = (event: KeyboardEvent): void => {
    if (composingKey(event)) {
        return;
    }
    if (event.key === `Enter` && !event.shiftKey) {
        event.preventDefault();
        void send();
    }
};

/* WHAT DID NOT GO OUT: the person's own words, handed back with the way to where they belong. */

const { copied, copy } = useCopied();
const copyAndOpen = async (): Promise<void> => {
    await copy(front.value?.answer?.text ?? ``);
    if (front.value?.source?.url !== undefined) {
        window.open(front.value.source.url, `_blank`, `noopener`);
    }
};

const shortcut = computed(() => commandShortcut(`alerts.goTo`));
</script>

<template>
    <div v-if="front && clock" class="group/alert flex flex-col">
        <div class="flex min-h-0 flex-col gap-2.5 p-3" @keydown.esc.stop="open && fold(true)">
            <!-- What happened, and how long is left. -->
            <div class="flex items-center gap-2">
                <BrandMark plain :size="16" :name="front.title" :logo="front.source?.logo" icon="bell" />
                <p class="flex min-w-0 flex-1 items-baseline gap-2">
                    <span class="line-clamp-2 break-words text-sm font-medium text-content">{{ front.title }}</span>
                    <component
                        :is="front.source?.url ? `a` : `span`"
                        v-if="age && !folded"
                        :href="front.source?.url"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="flex shrink-0 items-baseline gap-1 text-2xs text-subtle"
                        :class="front.source?.url && `transition-colors hover:text-content`"
                    >
                        {{ age }}
                        <Icon v-if="front.source?.url" name="external-link" :aria-label="t(`ui.action.open`)" />
                    </component>
                </p>
                <span v-if="waiting > 1 && open" class="shrink-0 text-2xs text-muted">{{ t(`alerts.card.more`, { count: waiting - 1 }, waiting - 1) }}</span>
                <template v-if="open">
                    <kbd v-if="shortcut" class="ui-keycap group-focus-within/alert:hidden max-md:hidden pointer-coarse:hidden">{{ shortcut }}</kbd>
                    <span class="shrink-0 text-sm font-medium tabular-nums" :class="clock.late ? `text-warning` : `text-content`" role="timer" :aria-label="t(`alerts.card.timeLeft`)">{{
                        clock.text
                    }}</span>
                    <button
                        type="button"
                        :class="ui.iconButton(`-my-1`)"
                        :aria-label="folded ? t(`alerts.card.unfold`) : t(`alerts.card.fold`)"
                        :aria-expanded="!folded"
                        @click="fold(!folded)"
                    >
                        <Icon :name="folded ? `chevron-up` : `chevron-down`" class="text-xs" />
                    </button>
                </template>
                <Icon v-else-if="!failed" name="spinner" spin class="shrink-0 text-xs text-primary-600" :aria-label="t(`alerts.card.sending`)" />
                <button v-else type="button" :class="ui.iconButton(`-my-1`)" :aria-label="t(`ui.action.dismiss`)" @click="putAway(front.id)">
                    <Icon name="times" class="text-xs" />
                </button>
            </div>

            <template v-if="open && !folded">
                <!-- Its own words, and the way to it. -->
                <component
                    :is="front.source.url ? `a` : `div`"
                    v-if="front.source?.quote"
                    :href="front.source.url"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="block border-l-2 border-line-strong pl-2.5 text-xs text-muted"
                    :class="front.source.url && `transition-colors hover:border-primary-600 hover:text-content`"
                >
                    <span class="line-clamp-4 whitespace-pre-line break-words">{{ quote }}</span>
                </component>

                <textarea
                    ref="box"
                    v-model="text"
                    rows="1"
                    :aria-label="t(`alerts.card.words`)"
                    :class="ui.input({ size: `sm` }, `max-h-40 w-full resize-none overflow-y-auto`)"
                    @keydown="onKey"
                />
                <!-- The others, a press away: one swaps places with the words in the box. -->
                <div v-if="others.length > 0" class="-mt-1.5 flex flex-col">
                    <button
                        v-for="other in others"
                        :key="other.id"
                        type="button"
                        class="cursor-pointer rounded-md px-2.5 py-1 text-left text-xs text-muted transition-colors hover:bg-overlay hover:text-content"
                        @click="pick(other.id)"
                    >
                        <span class="line-clamp-2 break-words">{{ other.text }}</span>
                    </button>
                </div>

                <p v-if="refusal" role="alert" class="break-words text-2xs text-danger">{{ refusal }}</p>
                <div class="flex items-center gap-1">
                    <p class="min-w-0 flex-1 break-words text-2xs text-muted">{{ t(`alerts.card.otherwise`, { what: front.otherwise }) }}</p>
                    <span v-if="room !== undefined && room <= NEAR_LIMIT" class="shrink-0 px-1 text-2xs tabular-nums" :class="room < 0 ? `text-danger` : `text-muted`">{{
                        room
                    }}</span>
                    <Button size="small" tier="quiet" :label="t(`ui.action.skip`)" @click="skip" />
                    <Button size="small" tier="accent" :label="front.action" :disabled="!sendable" @click="send" />
                </div>
            </template>

            <p v-if="!open" class="line-clamp-3 break-words border-l-2 border-line-strong pl-2.5 text-xs" :class="failed ? `select-text text-content` : `text-muted`">
                {{ front.answer?.text }}
            </p>
            <div v-if="failed" class="flex items-center gap-1">
                <p class="flex min-w-0 flex-1 items-baseline gap-1.5 break-words text-2xs text-warning">
                    <Icon name="exclamation-circle" aria-hidden="true" />
                    <span class="min-w-0">{{ front.outcome?.words }}</span>
                </p>
                <Button
                    size="small"
                    tier="accent"
                    :label="copied ? t(`ui.action.copied`) : front.source?.url ? t(`alerts.card.copyAndOpen`) : t(`ui.action.copy`)"
                    @click="copyAndOpen"
                />
            </div>
        </div>
        <!-- Its time, running out along the card's own edge. -->
        <div v-if="open" class="h-0.5 shrink-0 bg-line" aria-hidden="true">
            <div class="alert-clock h-full" :class="clock.late ? `bg-warning` : `bg-primary-600`" :style="{ width: `${clock.part * 100}%` }" />
        </div>
    </div>
</template>

<style scoped>
/* The clock ticks once a second; the bar runs between the ticks. */
.alert-clock {
    transition: width 1s linear;
}
:root[data-motion="reduced"] .alert-clock {
    transition: none;
}
</style>
