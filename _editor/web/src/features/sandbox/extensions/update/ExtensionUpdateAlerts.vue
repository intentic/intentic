<script setup lang="ts">
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { Button, Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import { useOperation } from "../../../../workbench/operations/operations";
import { drawerScope, latestFailure } from "../extensionWork";
import { useExtensionUpdates } from "../useExtensionUpdates";
import { useUpdateOffer } from "./updateOffer";

// What the installed version's update lifecycle says that is wrong or owed, under the extension's card: a registry
// advisory, an update that came up wrong (with the way back), a rebuild the last update still needs, and a step that
// failed. The release on offer itself is in the card (ExtensionUpdateOffer).

const t = useT();

const { extension } = defineProps<{ extension: ExtensionSummary }>();

const { staging, applying, busy } = useUpdateOffer(() => extension);
const { revert: revertUpdate } = useExtensionUpdates();
const reverting = useOperation(() => `${drawerScope(extension.id)}/update/revert`);
const notice = computed(() => latestFailure([staging.operation.value, applying.operation.value, reverting.operation.value]));

// A new release on offer is a fresh question: what was said about the last one goes. A finished apply stays: what it
// reports (a rebuild still owed) outlives the offer it took.
watch(
    () => extension.update?.ref,
    () => {
        if (applying.failure.value !== undefined) {
            applying.dismiss();
        }
        reverting.dismiss();
    },
);

const unhealthy = computed(() => (extension.health?.state === `unhealthy` ? extension.health : undefined));
const rebuildNote = computed(() => applying.value.value?.rebuildNeeded === true);
const short = (ref_: string): string => ref_.slice(0, 7);

const revert = async (): Promise<void> => {
    if (busy.value) {
        return;
    }
    await reverting.run({
        what: t(`sandbox.extensionUpdateOffer.reverting`, { id: extension.id }),
        done: () => t(`sandbox.extensionUpdateOffer.reverted`, { id: extension.id }),
        failed: t(`sandbox.extensionUpdateOffer.didntWork`),
        task: () => revertUpdate(extension.id),
    });
};

const advisoryState = computed(() => {
    if (extension.advisory?.autoDisabled === true) {
        return t(`sandbox.extensionUpdateOffer.switchedOffAutomaticallySwitch`);
    }
    return extension.enabled ? t(`sandbox.extensionUpdateOffer.stillRunningBecauseAdvisory`) : t(`sandbox.extensionUpdateOffer.switchedOff`);
});
</script>

<template>
    <!-- Stays until the registry unblocks the listing: an advisory is a standing fact, not a notice to dismiss. -->
    <Notice v-if="extension.advisory" tone="danger" size="sm">
        <span class="block font-medium">{{ t(`sandbox.extensionUpdateOffer.blockedByRegistry`) }}</span>
        <span class="mt-0.5 block text-content">{{ extension.advisory.reason }}</span>
        <span class="mt-1 block text-muted">{{ advisoryState }}</span>
    </Notice>

    <!-- Healthy is silent; only a verdict worth acting on takes space here. -->
    <Notice v-if="unhealthy" tone="warning" size="sm">
        <span class="block font-medium">
            {{ unhealthy.autoReverted ? t(`sandbox.extensionUpdateOffer.updateCameUpWrong`) : t(`sandbox.extensionUpdateOffer.updateIsntHealthy`) }}
        </span>
        <span v-if="unhealthy.detail" class="mt-0.5 block text-content">{{ unhealthy.detail }}</span>
        <template v-if="unhealthy.autoReverted !== true && extension.previous" #actions>
            <Button
                tier="accent"
                size="small"
                tone="warning"
                :label="t(`sandbox.extensionUpdateOffer.revertTo`, { ref: short(extension.previous.ref) })"
                :loading="busy"
                @click="revert"
            >
                <template #icon><Icon name="undo" /></template>
            </Button>
        </template>
    </Notice>

    <Notice v-if="rebuildNote" tone="warning" size="sm">{{ t(`sandbox.extensionUpdateOffer.updateExtendsSandboxImage`) }}</Notice>
    <Notice v-if="notice" :of="notice" size="sm" />
</template>
