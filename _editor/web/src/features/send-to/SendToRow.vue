<!-- One place in "Send to…": pressed, it sends (or, for a contact, opens the line its words are typed on), and it says in
     its own place how far that is, why it did not go, or opens what arrived. -->
<script setup lang="ts">
import { Button, Icon, ProgressRing, Row, ui } from "@intentic/ui";
import { formatPercent } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { ref, useTemplateRef, watch } from "vue";
import type { Sending } from "../../models/send-to/sendFiles";

const {
    name,
    note,
    sending,
    writes = false,
    writing = false,
} = defineProps<{
    name: string;
    note?: string;
    sending: Sending | undefined;
    /** Words can go with it, so a press opens the line for them rather than sending. */
    writes?: boolean;
    writing?: boolean;
}>();
const emit = defineEmits<{ press: []; send: [text: string]; open: [there: NonNullable<Sending[`there`]>]; stop: [sending: Sending] }>();
defineSlots<{ face(): unknown }>();

const t = useT();

const text = ref(``);
const field = useTemplateRef<HTMLInputElement>(`field`);
watch(field, (shown) => shown?.focus({ preventScroll: true }), { flush: `post` });

const press = (): void => {
    if (sending === undefined || sending.state === `failed`) {
        emit(`press`);
    } else if (sending.there !== undefined) {
        emit(`open`, sending.there);
    }
};
const submit = (): void => {
    emit(`send`, text.value.trim());
    text.value = ``;
};
</script>

<template>
    <Row lead="face" header-button interactive one-line :header-expanded="writes ? writing : undefined" :title="name" indent @header-click="press">
        <template #lead>
            <span class="flex size-6 shrink-0 items-center justify-center overflow-hidden"><slot name="face" /></span>
        </template>
        <template #meta>
            <template v-if="sending?.state === `sending`">
                <span v-if="sending.percent !== undefined">{{ formatPercent(sending.percent, 0) }}</span>
                <ProgressRing v-if="sending.percent !== undefined" :value="sending.percent" class="text-link" />
                <Icon v-else name="spinner" spin class="text-link" />
            </template>
            <span v-else-if="sending === undefined && note" class="truncate">{{ note }}</span>
        </template>
        <template v-if="sending" #control>
            <button
                v-if="sending.state === `sending` && sending.job"
                type="button"
                :class="ui.iconButton({ size: `sm`, round: true })"
                :aria-label="t(`ui.action.stop`)"
                v-tooltip.bottom="t(`ui.action.stop`)"
                @click="emit(`stop`, sending)"
            >
                <Icon name="times" class="text-2xs" />
            </button>
            <template v-else-if="sending.state === `sent`">
                <Icon name="check" class="text-xs text-success" />
                <Button v-if="sending.there" tier="quiet" size="small" :label="t(`sendTo.openThere`)" @click="emit(`open`, sending.there)" />
            </template>
            <Button v-else-if="sending.state === `failed`" tier="quiet" size="small" :label="t(`ui.action.tryAgain`)" @click="emit(`press`)" />
        </template>
        <template v-if="writing || sending?.state === `failed`" #below>
            <p v-if="sending?.state === `failed` && !writing" class="pb-1 text-2xs text-danger" role="alert">
                {{ sending.error ?? t(`sendTo.failedPlain`) }}
            </p>
            <form v-if="writing" class="flex items-center gap-2 pb-1" @submit.prevent="submit">
                <input
                    ref="field"
                    v-model="text"
                    :class="ui.input({ size: `sm` }, `min-w-0 flex-1`)"
                    :placeholder="t(`sendTo.message`)"
                    :aria-label="t(`sendTo.message`)"
                    maxlength="4000"
                />
                <Button type="submit" tier="accent" size="small" :label="t(`ui.action.send`)" />
            </form>
        </template>
    </Row>
</template>
