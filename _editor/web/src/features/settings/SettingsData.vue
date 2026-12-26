<script setup lang="ts">
import { Button, Notice, Row, RowGroup, ToggleSwitch } from "@intentic/ui";
import { computed, ref } from "vue";
import { analyticsAvailable, analyticsChoice, chooseAnalytics } from "../../app/analyticsConsent";
import { leaveAfterSignOut } from "../../app/environments/afterSignOut";
import { localHost } from "../../app/environments/localHost";
import { saveBlob } from "../../lib/files/saveBlob";
import { apiClient } from "../../lib/useApi";
import { page, toHome } from "../../lib/routes/links";
import { useAccount } from "../../client/auth/useAccount";
import { useDeviceAccounts } from "../../client/auth/deviceAccounts";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { useOperation } from "../../workbench/operations/operations";
import { useT } from "@intentic/ui/i18n";
import HintLanes from "../../components/hint/HintLanes.vue";
import ProgressMeter from "../../components/progress/ProgressMeter.vue";

const t = useT();

/* Data & privacy: GDPR self-service: export everything the platform stores about the account, or delete it. */

const { deleteAndContinue } = useDeviceAccounts();
const { sandboxes } = useSandbox();

// A desktop window on a folder knows only its folder, and deleting the account takes this account's access off every
// sandbox first (useAuth.ts `deleteAccount`). So there it is done from the workspace, which knows them all; the export
// is the platform's alone and works in place.
const { local } = useAccount();
// Every act on this page is the ledger's (operations.ts): the platform answers an export only once it has gathered every
// row, and a deletion only once access is off every sandbox, so a reader who looks elsewhere meanwhile comes back to the
// same press, or to how it ended. The hub row is marked by the ledger while either runs.
const handing = useOperation(`settings/data/workspace`);
const deleteInWorkspace = async (): Promise<void> => {
    removal.dismiss();
    await handing.run({
        what: t(`settings.settingsData.deleteInWorkspace`),
        failed: t(`settings.settingsData.workspaceNotOpened`),
        // The workspace window opening is the answer.
        quiet: true,
        task: () => localHost().openWorkspace(toHome(undefined, page.account(`data`))),
    });
};

// GDPR data export: download everything the platform stores about the account as JSON (me.export).
const exporting = useOperation(`account/data/export`);
const exportError = computed(() => exporting.failure.value);
// How long the platform has been gathering, under the row: it answers only once it has every row, which is not instant.
const exportWait = exporting.meter;
const exportData = async (): Promise<void> => {
    await exporting.run({
        // The platform gathers every row it holds about the account before it answers, so the row says so meanwhile.
        what: t(`settings.settingsData.gatheringData`),
        failed: t(`settings.settingsData.exportFailed`),
        done: () => t(`settings.settingsData.exportDownloaded`),
        task: async () => {
            const data = await apiClient.me.export();
            saveBlob(new Blob([JSON.stringify(data, undefined, 2)], { type: `application/json` }), `intentic-data-export.json`);
        },
    });
};

// GDPR account deletion: two-step inline confirm, then Better Auth deletes the user row
// (cascading sandboxes, sessions and grants) and we land back on the login page.
const confirmingDelete = ref(false);
const removal = useOperation(`account/data/delete`);
const deleting = removal.busy;
const deleteWait = removal.meter;
// The one line under the row: the deletion's own failure, or the workspace that would not open for it.
const deleteError = computed(() => {
    const failure = removal.failure.value ?? handing.failure.value;
    return failure === undefined ? undefined : (failure.detail ?? failure.title);
});
const confirmDelete = async (): Promise<void> => {
    await removal.run({
        what: t(`settings.settingsData.deletingAccount`),
        failed: t(`settings.settingsData.accountDeletionFailed`),
        // Ends where a sign-out ends (the login page; Home in the desktop app), which is the answer; or, with another
        // account still signed in on this browser, on Home as that account (client/auth/deviceAccounts.ts).
        quiet: true,
        task: async () => {
            if ((await deleteAndContinue(sandboxes.value)) === `signed-out`) {
                leaveAfterSignOut();
            }
        },
    });
};
</script>

<template>
    <div class="flex flex-col gap-6">
        <RowGroup v-if="analyticsAvailable()" data-setting="product-analytics" :label="t(`settings.analytics.title`)">
            <!-- allow(row-lines): what leaves the browser, in sight beside its switch -->
            <Row icon="shield" :title="t(`settings.analytics.title`)" :description="t(`settings.analytics.description`)">
                <template #control>
                    <ToggleSwitch :model-value="analyticsChoice === `allow`" @update:model-value="chooseAnalytics($event ? `allow` : `deny`)" />
                </template>
            </Row>
        </RowGroup>
        <RowGroup :label="t(`settings.settingsData.dataPrivacy`)">
            <Row data-setting="export-data" icon="download" :title="t(`settings.settingsData.exportMyData`)">
                <template #control>
                    <Button
                        :label="t(`settings.settingsData.export`)"
                        tier="boring"
                        size="small"
                        :loading="exporting.busy.value"
                        @click="exportData"
                    />
                </template>
                <template v-if="exportError || exportWait" #below>
                    <ProgressMeter v-if="exportWait" :progress="exportWait" :what="t(`settings.settingsData.exportingNote`)" />
                    <Notice v-else-if="exportError" :of="exportError" />
                </template>
            </Row>
            <!-- What goes is on the name, and said again in the question before anything does. -->
            <Row data-setting="delete-account" icon="trash" tone="danger" :title="t(`settings.settingsData.deleteAccount`)">
                <template #hint>
                    <HintLanes
                        :title="t(`settings.settingsData.deleteHint.title`)"
                        :lanes="[
                            {
                                apart: true,
                                steps: [
                                    { icon: `user`, text: t(`settings.settingsData.deleteHint.account`), tone: `faded` },
                                    { icon: `users`, text: t(`settings.settingsData.deleteHint.access`), tone: `faded` },
                                    { icon: `credit-card`, text: t(`settings.settingsData.deleteHint.plans`), tone: `faded` },
                                ],
                            },
                        ]"
                    />
                </template>
                <template #control>
                    <Button
                        tier="quiet"
                        v-if="local"
                        :label="t(`settings.settingsData.deleteInWorkspace`)"
                        tone="danger"
                        size="small"
                        :loading="handing.busy.value"
                        @click="deleteInWorkspace"
                    >
                        <template #icon><Icon name="arrow-up-right" /></template>
                    </Button>
                    <Button
                        tier="quiet"
                        v-else-if="!confirmingDelete && !deleting"
                        :label="t(`ui.action.delete`)"
                        tone="danger"
                        size="small"
                        @click="confirmingDelete = true"
                    />
                </template>
                <!-- Kept open while a deletion runs, for a reader who came back to it. -->
                <template v-if="confirmingDelete || deleting || deleteError" #below>
                    <!-- The question takes a line of its own on a phone rather than a column beside its answers. -->
                    <div v-if="confirmingDelete || deleting" class="flex flex-wrap items-center justify-end gap-2">
                        <span class="min-w-56 flex-1 text-2xs text-subtle">{{ t(`settings.settingsData.sureDeletesForGood`) }}</span>
                        <Button :label="t(`ui.action.cancel`)" tier="quiet" size="small" :disabled="deleting" @click="confirmingDelete = false" />
                        <Button
                            tier="accent"
                            :label="t(`settings.settingsData.deleteMyAccount`)"
                            tone="danger"
                            size="small"
                            :loading="deleting"
                            @click="confirmDelete"
                        />
                    </div>
                    <ProgressMeter v-if="deleteWait" :progress="deleteWait" :what="t(`settings.settingsData.deletingNote`)" class="mt-2" />
                    <p v-if="deleteError" class="mt-2 text-2xs text-danger">{{ deleteError }}</p>
                </template>
            </Row>
        </RowGroup>
    </div>
</template>
