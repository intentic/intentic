<!-- How the extensions installed from a registry stay current, at the end of the group that holds them: whether a release is taken by itself (every install without an answer of its own follows it), and when the registry was last read. What waits for a person instead is on its own tile. Only a maintainer can flip it; everyone else reads it as words. -->
<script setup lang="ts">
import { timeAgo, ToggleSwitch, ui, vAction, vTooltip } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, useId } from "vue";
import { useExtensions } from "../../../models/extensions/useExtensions";
import { useOperation } from "../../../workbench/operations/operations";
import { SECTION } from "./extensionWork";
import { useExtensionUpdates } from "./useExtensionUpdates";

const t = useT();

const { manage } = defineProps<{
    /** Whether this reader may change it; below maintainer the line says where it stands, with no switch. */
    manage: boolean;
}>();

const { updateDefaults, updatesCheckedAt, checkUpdates } = useExtensions();
const { setUpdateDefaults } = useExtensionUpdates();
const automatic = computed(() => updateDefaults.value?.updates === `auto`);

// Both are the section's own work (extensionWork.ts), so a refusal is said in its notice region and outlives a remount.
// A setting's end is the switch itself, and a check's the time beside it, so neither raises a receipt.
const steer = useOperation(`${SECTION}/update-defaults`);
const busy = steer.busy;
const flip = (on: boolean): void => {
    void steer.run({
        what: t(`sandbox.sandboxExtensions.updateAutomatically`),
        failed: t(`sandbox.sandboxExtensions.couldntChangeAutomatic`),
        quiet: true,
        task: () => setUpdateDefaults(on ? `auto` : `notify`),
    });
};
const check = useOperation<unknown>(`${SECTION}/check`);
const checking = check.busy;
const checkNow = () =>
    check.run({
        what: t(`sandbox.sandboxExtensions.checkingUpdates`),
        quiet: true,
        failed: t(`sandbox.sandboxExtensions.couldNotCheckUpdates`),
        task: () => checkUpdates(),
    });
const id = useId();
</script>

<template>
    <div class="flex flex-wrap items-center justify-end gap-x-4 gap-y-1 text-2xs text-subtle">
        <!-- A flex line rather than text: its press is block-level, and would otherwise take a line of its own. -->
        <p v-if="manage" class="flex flex-wrap items-center gap-x-1">
            <!-- On a phone the press alone, so the line stays one. -->
            <span v-if="updatesCheckedAt !== undefined" class="max-sm:hidden">
                {{ t(`sandbox.sandboxExtensions.updatesChecked`) }} {{ timeAgo(Date.parse(updatesCheckedAt)) }} ·
            </span>
            <button type="button" :class="ui.textButton({ size: `xs` })" :disabled="checking" v-action="checkNow">
                {{ checking ? t(`sandbox.sandboxExtensions.checking`) : t(`sandbox.sandboxExtensions.checkNow`) }}
            </button>
        </p>
        <template v-if="updateDefaults !== undefined">
            <span v-if="manage" class="flex items-center gap-2">
                <label
                    :for="id"
                    v-tooltip.top="{
                        title: t(`sandbox.sandboxExtensions.updatesItself`),
                        note: t(`sandbox.sandboxExtensions.newPowersWait`),
                    }"
                    class="cursor-pointer text-muted"
                    >{{ t(`sandbox.sandboxExtensions.updateAutomatically`) }}</label
                >
                <ToggleSwitch :input-id="id" :model-value="automatic" :disabled="busy" class="ui-switch-sm shrink-0" @update:model-value="flip" />
            </span>
            <span v-else class="text-muted">
                {{ t(`sandbox.sandboxExtensions.updateAutomatically`) }} · {{ automatic ? t(`sandbox.autoUpdate.on`) : t(`sandbox.autoUpdate.off`) }}
            </span>
        </template>
    </div>
</template>
