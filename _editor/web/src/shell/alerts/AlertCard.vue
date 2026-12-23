<script setup lang="ts">
import { Avatar, BrandMark, Button, formatElapsed, Icon, ProgressRing, ui, useCopied } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { composingKey } from "@intentic/ui/keys";
import { errorMessage } from "@intentic/base/errors";
import { type Alert, type AlertAnswer, isOpenAlert } from "@intentic/sandbox-contract/schemas/alerts";
import { computed, ref } from "vue";
import { useAuth } from "../../client/auth/useAuth";
import { ALERT_HOLD_UNDER_MS, ALERT_SECONDS_UNDER_MS, alertClock, isFailedAlert } from "../../models/alerts/alertDesk";
import { alertChoice, alertFolded, alertWords, foldAlert, writeAlertWords } from "../../models/alerts/alertDrafts";
import { useAlertDesk } from "../../models/alerts/useAlertDesk";
import { commandShortcut } from "../../workbench/commands/useCommands";
import { ALERT_GRID } from "./alertGrid";
import AlertReplies from "./AlertReplies.vue";
import AlertScroll from "./AlertScroll.vue";
import AlertSource from "./AlertSource.vue";

// The card an alert stands on, whole: the lane gives it only a frame (NotificationHost.vue). It reads as the thread it is
// about to become: what somebody wrote (AlertSource.vue), the reply ready to send under it with the others to pick from
// (AlertReplies.vue), then one line that says how long there is and what happens after. Sent, it is the same thread with
// the reader's own words standing in it. It never takes the caret by itself: it stands over somebody's typing, where a
// stolen Enter would send words nobody chose. Its shortcut goes to the box, and Enter there sends.

const t = useT();
const { user } = useAuth();
const { front, waiting, ahead, answer, putAway } = useAlertDesk();

const open = computed(() => front.value !== undefined && isOpenAlert(front.value));
const failed = computed(() => front.value !== undefined && isFailedAlert(front.value));
const now = useNow(open);
const clock = computed(() => (front.value === undefined ? undefined : alertClock(front.value, now.value + ahead.value)));
const minute = useNow(true, 60_000);

const folded = computed(() => open.value && front.value !== undefined && alertFolded(front.value));
const fold = (next: boolean): void => {
    if (front.value !== undefined) {
        foldAlert(front.value, next);
    }
};

// Whole minutes while there are some to spare: a count of seconds pulls at the eye for a quarter of an hour.
const left = computed(() => {
    const { leftMs, text: exact } = clock.value ?? { leftMs: 0, text: `` };
    return leftMs > ALERT_SECONDS_UNDER_MS ? formatElapsed(Math.ceil(leftMs / 60_000) * 60) : exact;
});
const face = computed(() => {
    const as = front.value?.as;
    return as === undefined ? { name: user.value?.name ?? ``, src: user.value?.image ?? undefined } : { name: as.name, src: as.avatar };
});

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
// Said only once it matters: within a few words of the limit, or past it.
const NEAR_LIMIT = 30;
const room = computed(() => (front.value?.limit === undefined ? undefined : front.value.limit - text.value.length));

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
    <button
        v-if="front && clock && folded"
        type="button"
        class="flex w-full cursor-pointer items-center gap-2.5 px-3 py-2.5 text-left transition-colors hover:bg-overlay"
        aria-expanded="false"
        :aria-label="t(`alerts.card.unfold`)"
        @click="fold(false)"
    >
        <Avatar v-if="front.source?.author" :size="24" :name="front.source.author.name" :src="front.source.author.avatar" />
        <BrandMark v-else :size="24" :name="front.title" :logo="front.source?.logo" icon="bell" />
        <span class="min-w-0 flex-1 truncate text-xs text-muted">
            <span class="font-medium text-content">{{ front.source?.author?.name ?? front.title }}</span>
            {{ front.source?.quote }}
        </span>
        <span class="flex shrink-0 items-center gap-1.5 text-xs font-medium tabular-nums" :class="clock.late ? `text-warning` : `text-content`">
            <ProgressRing :value="clock.part * 100" :class="clock.late ? undefined : `text-primary-600`" />
            {{ left }}
        </span>
        <Icon name="chevron-up" class="shrink-0 text-xs text-muted" />
    </button>

    <div v-else-if="front && clock" class="group/alert flex min-h-0 flex-col" @keydown.esc.stop="open && fold(true)">
        <AlertScroll class="px-3.5 pt-3.5">
            <AlertSource :key="front.id" :alert="front" :now="minute + ahead" :brief="!open">
                <template #controls>
                    <span v-if="waiting > 1 && open" class="shrink-0 text-xs text-muted">{{
                        t(`alerts.card.more`, { count: waiting - 1 }, waiting - 1)
                    }}</span>
                    <kbd v-if="open && shortcut" class="ui-keycap shrink-0 group-focus-within/alert:hidden max-md:hidden pointer-coarse:hidden">{{
                        shortcut
                    }}</kbd>
                    <button
                        v-if="open"
                        type="button"
                        :class="ui.iconButton(`-mr-1`)"
                        :aria-label="t(`alerts.card.fold`)"
                        aria-expanded="true"
                        @click="fold(true)"
                    >
                        <Icon name="chevron-down" class="text-xs" />
                    </button>
                    <button
                        v-else-if="failed"
                        type="button"
                        :class="ui.iconButton(`-mr-1`)"
                        :aria-label="t(`ui.action.dismiss`)"
                        @click="putAway(front.id)"
                    >
                        <Icon name="times" class="text-xs" />
                    </button>
                </template>
            </AlertSource>
        </AlertScroll>

        <div class="shrink-0 px-3.5 pb-3">
            <AlertReplies v-if="open" :key="front.id" v-model="text" :alert="front" :face="face" @key="onKey" />
            <!-- What went out, or did not: the reader's own words, under their own face and in full. -->
            <div v-else :class="ALERT_GRID">
                <span class="flex justify-center" aria-hidden="true"><Avatar class="self-start" :size="28" :name="face.name" :src="face.src" /></span>
                <p class="max-h-40 overflow-y-auto py-1 text-sm wrap-break-word whitespace-pre-line text-content select-text">
                    {{ front.answer?.text }}
                </p>
            </div>

            <div class="mt-2.5 items-center" :class="ALERT_GRID">
                <span class="flex justify-center">
                    <ProgressRing v-if="open" :value="clock.part * 100" :size="16" :class="clock.late ? `text-warning` : `text-primary-600`" />
                    <Icon v-else-if="failed" name="exclamation-circle" class="text-warning" aria-hidden="true" />
                    <Icon v-else name="spinner" spin class="text-primary-600" aria-hidden="true" />
                </span>
                <div class="flex min-w-0 items-center gap-1">
                    <p v-if="open" class="min-w-0 flex-1 text-xs wrap-break-word text-muted">
                        <span role="timer" class="font-medium tabular-nums" :class="clock.late ? `text-warning` : `text-content`">{{
                            t(`alerts.card.left`, { time: left })
                        }}</span>
                        {{ t(`alerts.card.then`, { what: front.otherwise }) }}
                    </p>
                    <p v-else class="min-w-0 flex-1 text-xs wrap-break-word" :class="failed ? `text-warning` : `text-muted`" role="status">
                        {{ failed ? front.outcome?.words : t(`alerts.card.sending`) }}
                    </p>
                    <template v-if="open">
                        <span
                            v-if="room !== undefined && room <= NEAR_LIMIT"
                            class="shrink-0 px-1 text-xs tabular-nums"
                            :class="room < 0 ? `text-danger` : `text-muted`"
                            >{{ room }}</span
                        >
                        <Button size="small" tier="quiet" :label="t(`ui.action.skip`)" @click="skip" />
                        <Button size="small" tier="accent" :label="front.action" :disabled="!sendable" @click="send" />
                    </template>
                    <Button
                        v-else-if="failed"
                        size="small"
                        tier="accent"
                        :label="copied ? t(`ui.action.copied`) : front.source?.url ? t(`alerts.card.copyAndOpen`) : t(`ui.action.copy`)"
                        @click="copyAndOpen"
                    />
                </div>
                <p v-if="refusal" role="alert" class="col-start-2 mt-1 text-xs wrap-break-word text-danger">{{ refusal }}</p>
            </div>
        </div>
    </div>
</template>
