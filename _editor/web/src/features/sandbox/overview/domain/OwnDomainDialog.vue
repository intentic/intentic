<!-- Setting a sandbox's own domain: the name, then the records to make for it and how far along it is, then removing it.
     Closed at any point, the rest goes on without it (useOwnDomain.ts). -->
<script setup lang="ts">
import { parseOwnDomain } from "@intentic/sandbox-contract/ids/own-domain";
import { Button, ConfirmDialog, Modal, Notice, StatusBadge, type StatusVariant, ui, useKeptForm } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import DomainRecords from "./DomainRecords.vue";
import type { useOwnDomain } from "./useOwnDomain";

const open = defineModel<boolean>("open", { required: true });
const { own } = defineProps<{ own: ReturnType<typeof useOwnDomain> }>();

const t = useT();
const { answer, domain, saving, checking, removing, save, check, remove } = own;

const { words: typed, clear: clearTyped } = useKeptForm(`overview.domain`, () => ``);
const refused = ref(false);
// Put away any other way, what is typed is there at the next opening.
const cancel = (): void => {
    clearTyped();
    refused.value = false;
    open.value = false;
};
const submit = async (): Promise<void> => {
    refused.value = parseOwnDomain(typed.value) === undefined;
    if (refused.value || saving.busy.value) {
        return;
    }
    await save(typed.value);
    if (saving.failure.value === undefined) {
        clearTyped();
    }
};

const standing = computed((): { readonly variant: StatusVariant; readonly label: string; readonly spin?: true } | undefined => {
    switch (domain.value?.state) {
        case `records`:
            return { variant: `warning`, label: t(`sandbox.ownDomain.stateRecords`) };
        case `certificate`:
            return { variant: `info`, label: t(`sandbox.ownDomain.stateCertificate`), spin: true };
        case `sandbox`:
            // One too old to answer there waits for its update, which the notice under it says.
            return { variant: `info`, label: t(`sandbox.ownDomain.stateSandbox`), ...(answer.value?.supported === true ? { spin: true } : {}) };
        case `live`:
            return { variant: `success`, label: t(`sandbox.ownDomain.stateLive`) };
        default:
            return undefined;
    }
});
// The CA's own words, while the order they refused is still what stands.
const orderError = computed(() => (domain.value?.state === `certificate` ? domain.value.orderError : undefined));

const confirming = ref(false);
const confirmRemove = async (): Promise<void> => {
    if (await remove()) {
        confirming.value = false;
    }
};
</script>

<template>
    <Modal
        v-model:open="open"
        size="md"
        :header="t(`sandbox.ownDomain.title`)"
        :description="domain === undefined ? t(`sandbox.ownDomain.lead`) : undefined"
    >
        <form v-if="domain === undefined" id="own-domain" class="flex flex-col gap-3" @submit.prevent="submit">
            <label class="ui-field">
                <span class="ui-field-label">{{ t(`sandbox.ownDomain.domain`) }}</span>
                <input
                    v-model="typed"
                    autofocus
                    type="text"
                    inputmode="url"
                    autocomplete="off"
                    autocapitalize="none"
                    spellcheck="false"
                    placeholder="dev.example.com"
                    :class="[ui.input(`font-mono`), refused ? `ui-field-error-box` : ``]"
                    @input="refused = false"
                />
                <span v-if="refused" class="ui-field-error"
                    ><Icon name="exclamation-triangle" class="text-2xs" /> {{ t(`sandbox.ownDomain.notADomain`) }}</span
                >
            </label>
            <Notice v-if="saving.failure.value" :of="saving.failure.value" />
        </form>
        <div v-else class="flex flex-col gap-4">
            <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <span class="min-w-0 font-mono text-sm text-content [overflow-wrap:anywhere]">{{ domain.domain }}</span>
                <StatusBadge
                    v-if="standing"
                    :variant="standing.variant"
                    :label="standing.label"
                    :spin="standing.spin"
                    :icon="standing.spin ? `spinner` : undefined"
                />
            </div>
            <Notice v-if="answer?.supported === false" tone="warning">{{ t(`sandbox.ownDomain.updateFirst`) }}</Notice>
            <Notice v-if="orderError" :of="{ tone: `danger`, title: t(`sandbox.ownDomain.orderRefused`), detail: orderError }" />
            <p v-if="domain.state === `records`" class="text-xs text-muted">{{ t(`sandbox.ownDomain.addRecords`) }}</p>
            <DomainRecords :records="domain.records" />
            <Notice v-if="checking.failure.value" :of="checking.failure.value" />
        </div>
        <template #footer>
            <template v-if="domain === undefined">
                <Button :label="t(`ui.action.cancel`)" tier="quiet" @click="cancel" />
                <Button type="submit" form="own-domain" tier="accent" :label="t(`sandbox.ownDomain.continue`)" :loading="saving.busy.value" />
            </template>
            <template v-else>
                <Button :label="t(`sandbox.ownDomain.remove`)" tier="quiet" tone="danger" class="mr-auto" @click="confirming = true" />
                <Button
                    v-if="domain.state !== `live`"
                    :label="t(`sandbox.ownDomain.check`)"
                    tier="boring"
                    :loading="checking.busy.value"
                    @click="check"
                />
                <Button :label="t(`ui.action.done`)" tier="accent" @click="open = false" />
            </template>
        </template>
    </Modal>
    <ConfirmDialog
        :open="confirming"
        :header="t(`sandbox.ownDomain.removeAsk`, { domain: domain?.domain ?? `` })"
        :description="t(`sandbox.ownDomain.removeCost`)"
        :confirm-label="t(`ui.action.remove`)"
        :loading="removing.busy.value"
        @cancel="confirming = false"
        @confirm="confirmRemove"
    >
        <Notice v-if="removing.failure.value" :of="removing.failure.value" />
    </ConfirmDialog>
</template>
