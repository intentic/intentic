<script setup lang="ts">
import { attestationText, type S2sThreadMessage } from "@intentic/sandbox-contract/schemas/s2s";
import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { Button, Notice, ui } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { formatBytes, formatClock } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, shallowRef } from "vue";
import { RouterLink } from "vue-router";
import { useTier } from "../../../client/sandbox/useTier";
import type { ByLine } from "../../../models/messages/conversations";
import { useMessagesApi } from "../../../models/messages/messagesApi";
import { vouchFacts } from "../../../models/messages/attestations";
import { deliveryMark } from "../../../models/messages/messagesView";
import AttestationMessage from "./AttestationMessage.vue";
import TakeFiles from "./TakeFiles.vue";

// ONE MESSAGE in a conversation: received ones on the reading edge, sent ones tinted on the far edge. In a conversation
// with one contact nobody's name is needed, so a sent run says only who here sent it when that was not the reader (an
// agent, linked to its conversation, or another person); a report, a key change or an attestation says what kind it is.
// The words are another sandbox's, drawn as plain text, never as markup. Files download one by one, and a received
// message's files can be copied into a folder of the workspace (a collaborator's, as the daemon floors the take). Under a
// sent one, its time and a mark of how it stands: a clock while it waits to be delivered, one tick once the contact's
// sandbox took it, two once the contact read it, and in words what went wrong when it was not delivered, with Send again
// for words alone (files are not kept to send twice).

const props = defineProps<{
    message: S2sThreadMessage;
    /** For one sent: the contact has read it, or one after it. */
    read: boolean;
    /** Who here sent the run it opens, when that is worth saying. */
    by: ByLine | undefined;
    contactName: string;
    /** The contact still takes messages, so one not delivered can be sent again. */
    canResend: boolean;
}>();
const emit = defineEmits<{ resent: [] }>();

const t = useT();
const api = useMessagesApi();
const { tier } = useTier();

const out = computed(() => props.message.direction === `out`);
const at = computed(() => formatClock(props.message.receivedAt ?? props.message.sentAt));
// What else than a message it is, by the kind's family: a report, a task's traffic, a contact's own, a key change, a receipt.
const kindWord = computed((): string | undefined => {
    switch (props.message.kind.split(`.`)[0]) {
        case `report`:
            return t(`sandbox.messages.kinds.report`);
        case `task`:
            return t(`sandbox.messages.kinds.task`);
        case `contact`:
            return t(`sandbox.messages.kinds.contact`);
        case `identity`:
            return t(`sandbox.messages.kinds.identity`);
        case `receipt`:
            return t(`sandbox.messages.kinds.receipt`);
        case `attestation`:
            return props.message.kind === `attestation.request` ? t(`sandbox.messages.kinds.attestationRequest`) : t(`sandbox.messages.kinds.attestation`);
        default:
            return undefined;
    }
});

const attestation = computed(() => props.message.kind.startsWith(`attestation.`));
// The words to draw: none for an attestation's line that only names its claims, which are drawn themselves.
const words = computed((): string => {
    const { claims, attestation: vouch, text } = props.message;
    const claimed = claims ?? (vouch === undefined ? undefined : vouchFacts(vouch)?.claims);
    return attestation.value && claimed !== undefined && text === attestationText(claimed) ? `` : text;
});

const mark = computed(() => deliveryMark(props.message));
// The state in words: always for one waiting or not delivered, which the reader may act on; as the ticks' label otherwise.
const deliveryWords = computed((): string | undefined => {
    const delivery = props.message.delivery;
    switch (mark.value) {
        case `queued`:
            return [t(`sandbox.messages.delivery.queued`), ...(delivery && delivery.attempts > 0 ? [t(`sandbox.messages.delivery.attempts`, { count: delivery.attempts }, delivery.attempts)] : [])].join(` · `);
        case `undelivered`:
            return [t(`sandbox.messages.delivery.undelivered`), ...(delivery?.reason === undefined ? [] : [delivery.reason])].join(` · `);
        case `sent`:
            return props.read ? t(`sandbox.messages.delivery.read`) : t(`sandbox.messages.delivery.sent`);
        default:
            return undefined;
    }
});

// One file, read whole into the tab and saved under its own name; the object URL held a beat past the click.
const HOLD_MS = 10_000;
const fetching = ref<string>();
const notice = shallowRef<ReturnType<typeof noticeFrom>>();
const download = async (name: string): Promise<void> => {
    fetching.value = name;
    notice.value = undefined;
    try {
        const url = URL.createObjectURL(await api.file(props.message.id, name));
        const anchor = document.createElement(`a`);
        anchor.href = url;
        anchor.download = name;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), HOLD_MS);
    } catch (error) {
        notice.value = noticeFrom(error, t(`sandbox.messages.thread.downloadFailed`, { name }));
    } finally {
        fetching.value = undefined;
    }
};

const takes = computed(() => !out.value && props.message.attachments.length > 0 && tierAtLeast(tier.value, `collaborator`));

// Words not delivered go again as a new message in the same thread; the one that failed stays, marked, as it happened.
const resendable = computed(() => mark.value === `undelivered` && props.canResend && props.message.kind === `message` && props.message.attachments.length === 0);
const resending = ref(false);
const resend = async (): Promise<void> => {
    if (resending.value) {
        return;
    }
    resending.value = true;
    notice.value = undefined;
    try {
        const outcome = await api.send({ to: props.message.contact, thread: props.message.thread, text: props.message.text, files: [] });
        if (outcome.state !== `queued`) {
            notice.value = { tone: `danger`, title: t(`sandbox.messages.composer.refused`), detail: outcome.reason };
            return;
        }
        emit(`resent`);
    } catch (error) {
        notice.value = noticeFrom(error, t(`sandbox.messages.composer.failed`));
    } finally {
        resending.value = false;
    }
};
</script>

<template>
    <article class="flex max-w-[85%] flex-col gap-1" :class="out ? `ml-auto items-end` : `mr-auto items-start`" :data-message="message.id" :data-direction="message.direction">
        <p v-if="by || message.as || kindWord" class="flex items-baseline gap-1.5 px-1 text-2xs text-subtle">
            <RouterLink v-if="by?.to" :to="by.to" class="font-medium text-muted hover:text-content hover:underline" data-by>{{ by.text }}</RouterLink>
            <span v-else-if="by" class="font-medium text-muted" data-by>{{ by.text }}</span>
            <span v-if="message.as">{{ t(`sandbox.messages.thread.as`, { person: message.as }) }}</span>
            <span v-if="kindWord" class="rounded bg-overlay px-1 text-muted">{{ kindWord }}</span>
        </p>
        <div class="flex flex-col gap-2 rounded-2xl px-3.5 py-2" :class="out ? `rounded-br-md bg-primary-tint` : `rounded-bl-md border border-line-subtle bg-card`">
            <p v-if="words" class="whitespace-pre-wrap break-words text-sm leading-relaxed text-content">{{ words }}</p>
            <AttestationMessage v-if="attestation" :message="message" :contact-name="contactName" />
            <ul v-if="message.attachments.length > 0" class="flex flex-wrap gap-1.5">
                <li v-for="file in message.attachments" :key="file.name">
                    <button
                        type="button"
                        :class="ui.chip({ size: `sm` }, `max-w-64`)"
                        :disabled="fetching !== undefined"
                        :aria-label="t(`sandbox.messages.thread.download`, { name: file.name })"
                        data-attachment
                        @click="download(file.name)"
                    >
                        <Icon :name="fetching === file.name ? `spinner` : `paperclip`" class="size-3.5 shrink-0 text-muted" :class="fetching === file.name ? `animate-spin` : ``" />
                        <span class="truncate">{{ file.name }}</span>
                        <span class="shrink-0 tabular-nums text-subtle">{{ formatBytes(file.size) }}</span>
                    </button>
                </li>
            </ul>
            <TakeFiles v-if="takes" :message="message.id" :contact-name="contactName" />
            <!-- Its time and how it stands, inside the bubble's corner as a chat app has them. -->
            <p class="-mt-1 flex items-center justify-end gap-1 text-2xs tabular-nums" :class="mark === `undelivered` ? `text-danger` : `text-subtle`" :data-delivery="read ? `read` : mark">
                <span v-if="mark === `queued` || mark === `undelivered`" class="text-left">{{ deliveryWords }}</span>
                <span>{{ at }}</span>
                <Icon v-if="mark === `undelivered`" name="exclamation-triangle" class="size-3" />
                <Icon v-else-if="mark === `queued`" name="clock" class="size-3" />
                <span v-else-if="mark === `sent`" v-tooltip.bottom="deliveryWords" class="inline-flex items-center" :class="read ? `text-primary` : ``" :aria-label="deliveryWords">
                    <Icon name="check" class="size-3" />
                    <Icon v-if="read" name="check" class="-ml-1.5 size-3" />
                </span>
            </p>
        </div>
        <Button v-if="resendable" :label="t(`sandbox.messages.chat.resend`)" size="small" tier="quiet" :loading="resending" data-resend @click="resend">
            <template #icon><Icon name="refresh" /></template>
        </Button>
        <Notice v-if="notice" :of="notice" />
    </article>
</template>
