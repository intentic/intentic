<script setup lang="ts">
import { type ShareReportBody, ShareReportReasonSchema } from "@intentic/api-contract/ingress/share-schemas";
import { useT } from "@intentic/ui/i18n";
import { ui } from "@intentic/ui/recipes";
import Checkbox from "@intentic/ui/src/components/forms/Checkbox.vue";
import ChoiceRows from "@intentic/ui/src/components/forms/ChoiceRows.vue";
import { computed, ref, useId, watch } from "vue";
import type { ShareSession } from "../session";
import PrimaryButton from "./PrimaryButton.vue";

// Reporting a shared page to Intentic. The platform holds only ciphertext, so a report can carry the link's key for
// its reviewers to see what they are asked to judge; that is the visitor's choice, ticked by default and said plainly.
// A native <dialog>: a sheet from the bottom on a phone, a centred box on a wider screen.

const { session } = defineProps<{ session: ShareSession }>();
const open = defineModel<boolean>("open", { default: false });
const t = useT();

type Reason = (typeof ShareReportReasonSchema.options)[number];
const REASONS: readonly Reason[] = ShareReportReasonSchema.options;

const dialog = ref<HTMLDialogElement>();
const reasonId = useId();
const reason = ref<Reason>();
const details = ref(``);
const email = ref(``);
const includeKey = ref(true);
const phase = ref<`form` | `sending` | `sent` | `failed`>(`form`);

watch(open, (shown) => {
    if (shown) {
        phase.value = `form`;
        dialog.value?.showModal();
    } else {
        dialog.value?.close();
    }
});

const canSend = computed(() => reason.value !== undefined && phase.value !== `sending`);

const send = async (): Promise<void> => {
    if (reason.value === undefined) {
        return;
    }
    phase.value = `sending`;
    const body: Omit<ShareReportBody, `secret`> = { reason: reason.value };
    if (details.value.trim() !== ``) {
        body.details = details.value.trim().slice(0, 2000);
    }
    if (email.value.trim() !== ``) {
        body.email = email.value.trim();
    }
    try {
        await session.report(body, includeKey.value);
        phase.value = `sent`;
        reason.value = undefined;
        details.value = ``;
    } catch {
        // the dialog says the report did not go and keeps what was typed for another try.
        phase.value = `failed`;
    }
};
</script>

<template>
    <dialog
        ref="dialog"
        class="report-dialog ui-dialog-surface m-0 mt-auto w-full max-w-none rounded-b-none p-0 backdrop:bg-(--ui-scrim) sm:m-auto sm:w-modal-sm sm:rounded-b-xl"
        :aria-label="t(`viewer.report.title`)"
        @close="open = false"
    >
        <div v-if="phase === `sent`" class="flex flex-col items-center gap-4 px-6 pt-8 pb-[max(2rem,env(safe-area-inset-bottom))] text-center">
            <Icon name="check-circle" class="text-3xl text-success" />
            <p class="text-xl font-semibold tracking-tight">{{ t(`viewer.report.sent`) }}</p>
            <button type="button" :class="ui.textButton({ tone: `quiet` })" @click="open = false">{{ t(`viewer.report.close`) }}</button>
        </div>
        <form v-else class="flex flex-col gap-4 px-5 pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]" @submit.prevent="send">
            <h2 class="text-xl font-semibold tracking-tight">{{ t(`viewer.report.title`) }}</h2>

            <div class="flex flex-col gap-1.5">
                <p :id="reasonId" class="text-xs text-muted">{{ t(`viewer.report.reason`) }}</p>
                <ChoiceRows
                    v-model="reason"
                    across="never"
                    :labelled-by="reasonId"
                    :options="REASONS.map((value) => ({ value, title: t(`viewer.report.reasons.${value}`) }))"
                />
            </div>

            <label class="flex flex-col gap-1.5">
                <span class="text-xs text-muted">{{ t(`viewer.report.details`) }} <span class="text-subtle">({{ t(`viewer.report.optional`) }})</span></span>
                <textarea v-model="details" rows="3" maxlength="2000" :class="[ui.input(), `resize-y`]" />
            </label>

            <label class="flex flex-col gap-1.5">
                <span class="text-xs text-muted">{{ t(`viewer.report.email`) }} <span class="text-subtle">({{ t(`viewer.report.optional`) }})</span></span>
                <input v-model="email" type="email" autocomplete="email" inputmode="email" :class="ui.input()" />
            </label>

            <label class="flex cursor-pointer items-start gap-3">
                <Checkbox v-model="includeKey" binary class="mt-0.5 shrink-0" />
                <span class="flex flex-col gap-0.5">
                    <span class="text-sm">{{ t(`viewer.report.includeKey`) }}</span>
                    <span class="text-xs text-subtle">{{ t(`viewer.report.includeKeyLine`) }}</span>
                </span>
            </label>

            <p v-if="phase === `failed`" role="alert" class="text-xs text-danger">{{ t(`viewer.report.failed`) }}</p>

            <div class="flex items-center justify-end gap-4">
                <button type="button" :class="ui.textButton({ tone: `quiet` })" @click="open = false">{{ t(`viewer.report.cancel`) }}</button>
                <PrimaryButton type="submit" :busy="phase === `sending`" :disabled="!canSend">{{ t(`viewer.report.send`) }}</PrimaryButton>
            </div>
        </form>
    </dialog>
</template>

<style>
/* A sheet on a phone: pinned to the bottom edge, as tall as it needs and no taller than the screen. */
.report-dialog {
    max-height: calc(100dvh - 2rem);
    overflow-y: auto;
}
</style>
