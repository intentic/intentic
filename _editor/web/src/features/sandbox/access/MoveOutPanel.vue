<script setup lang="ts">
import type { BundleExport } from "@intentic/sandbox-contract/schemas/environment";
import type { DefinitionDiff, DefinitionExport, WorkspaceRemote } from "@intentic/sandbox-contract/state/definition";
import { Button, CopyButton, formatBytes, formatDateTime, type NoticeModel, NoticeStack, Row, RowNote, StatusBadge, ui, vAction } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { computed, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import { sandboxRaw } from "../../../client/sandbox/sandboxRaw";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { bundleDownloadUrl, useBundleExports } from "./useBundleExports";
import ExportBundleDialog from "./ExportBundleDialog.vue";
import SyncCopyRow from "./SyncCopyRow.vue";
import { useSyncStatus } from "../../../models/sandbox/devices/useSyncStatus";
import { workspaceRepoOf } from "../overview/workspaceRepo";
import { PUBLISH_ANCHOR } from "../../../models/sandbox/publishAnchor";
import { useOperation } from "../../../workbench/operations/operations";
import { useT } from "@intentic/ui/i18n";
import ProgressMeter from "../../../components/progress/ProgressMeter.vue";
import { queryClient } from "../../../lib/queryPersistence";
import { rpcPrefix } from "../../../lib/queryKeys";
import { invalidatePushedQueries } from "../../../lib/pushInvalidation";
import { here, page } from "../../../lib/routes/links";

// Body of <ExportCard>: everything that leaves this sandbox, at three fidelities (published workspace, with folder sync
// beside it as the other way to keep a copy; sandbox.toml document; bundle), in that order since publishing unlocks
// what a definition can carry and comparing writes nothing. Card chrome and the role check belong to <ExportCard>, not here.

// The workspace repo, the half a definition cannot supply for itself.
const t = useT();

const workspace = ref<WorkspaceRemote | undefined>(undefined);
const confirmingPublish = ref(false);
// Why the repo could not be read: a read on opening, not something the reader started, so it stays with the panel.
const workspaceError = ref<NoticeModel | undefined>(undefined);
// Publishing creates a repository and pushes the whole workspace, so it is the sandbox's run, not the panel's: the
// panel opened again mid-push holds the button, and then shows where it went.
const publishOp = useOperation<WorkspaceRemote>(`access/move-out/publish`);
const publishing = publishOp.busy;
const publishError = publishOp.failure;
// How long the push has run, under its row: a whole workspace takes from seconds to minutes, and the panel opened again
// mid-push has no confirm step left to explain the held button.
const publishWait = publishOp.meter;

// Read up front, not behind a button: publish status decides if a downloaded definition carries real content.
const published = computed(() => (workspace.value?.remote === undefined ? undefined : workspaceRepoOf(workspace.value.remote)));
const host = computed(() => workspace.value?.hosts[0]);

const loadWorkspace = async (): Promise<void> => {
    workspaceError.value = undefined;
    try {
        workspace.value = await sandboxRpc.definition.workspace();
    } catch (error) {
        workspaceError.value = noticeFrom(error, t(`sandbox.moveOutPanel.couldntReadWorkspaceRepo`));
    }
};

// Read once the sandbox answers, not on opening: opened while it woke, the read went to a sandbox not yet up, said
// "Could not read the workspace repo" and never asked again, though the sandbox answered seconds later (2026-12-03).
const { reachable } = useSandbox();
const { status: syncStatus } = useSyncStatus();
watch(
    reachable,
    (answering) => {
        if (answering && workspace.value === undefined) {
            void loadWorkspace();
        }
    },
    { immediate: true },
);

// A publish that lands is the repo as it now stands, whichever mount of the panel is up when it does.
watch(
    () => publishOp.value.value,
    (result) => {
        if (result !== undefined) {
            workspace.value = { remote: result.remote, branch: result.branch, hosts: workspace.value?.hosts ?? [] };
        }
    },
    { immediate: true },
);

// Confirmed, not one-click: publishing creates a repository on someone's account and pushes to it.
const publish = async (): Promise<void> => {
    if (publishing.value) {
        return;
    }
    const hosts = workspace.value?.hosts ?? [];
    const outcome = await publishOp.run({
        what: t(`sandbox.moveOutPanel.publishingWorkspace`),
        failed: t(`sandbox.moveOutPanel.couldntPublishWorkspace`),
        task: async () => {
            const result = await sandboxRpc.definition.publishWorkspace({});
            return { remote: result.remote, branch: result.branch, hosts };
        },
    });
    if (outcome?.state === `done`) {
        confirmingPublish.value = false;
        void invalidatePushedQueries(queryClient, { queryKey: rpcPrefix(`git.remoteRepos`) });
    }
};

// The document. Small text, so unlike a bundle it downloads through an object URL rather than a ticket; the run hands
// the download to the browser whether or not the panel is still open, and what it left out is shown beside it.
const deriveOp = useOperation<DefinitionExport>(`access/move-out/definition`);
const deriving = deriveOp.busy;
const deriveError = deriveOp.failure;
const derived = deriveOp.value;
const downloadDefinition = async (): Promise<void> => {
    await deriveOp.run({
        what: t(`sandbox.moveOutPanel.downloadSandboxToml`),
        failed: t(`sandbox.moveOutPanel.couldntDeriveDefinition`),
        quiet: true,
        task: async () => {
            const answer = await sandboxRpc.definition.view();
            const url = URL.createObjectURL(new Blob([answer.toml], { type: `application/toml` }));
            const anchor = document.createElement(`a`);
            anchor.href = url;
            anchor.download = `sandbox.toml`;
            anchor.click();
            URL.revokeObjectURL(url);
            return answer;
        },
    });
};

// The bundle
// Export state derives from the export directory (useBundleExports), surviving a refresh or view switch.
const { exports, packing, start, remove, error: listError } = useBundleExports();
const listNotice = computed<NoticeModel | undefined>(() =>
    listError.value === undefined
        ? undefined
        : { tone: `danger`, title: t(`sandbox.moveOutPanel.couldntListSandboxsBundles`), detail: listError.value },
);

// Starting an export, and asking for a download ticket, are each a quick ask whose end shows in the list the export
// directory backs (useBundleExports); one run between them, as before, so a refusal is kept for the panel opened again.
const startOp = useOperation(`access/move-out/export`);
const starting = startOp.busy;
const startError = startOp.failure;

// Panel holds only whether the dialog is open; the answer belongs to <ExportBundleDialog>. Closed on the start landing,
// so a failed start leaves the dialog up with the notice, not a reset button.
const exporting = ref(false);
const startExport = async (secrets: boolean): Promise<void> => {
    const outcome = await startOp.run({
        what: t(`sandbox.moveOutPanel.exportRunning`),
        failed: t(`sandbox.moveOutPanel.couldntStartExport`),
        quiet: true,
        task: () => start(secrets),
    });
    if (outcome?.state === `done`) {
        exporting.value = false;
    }
};

// Navigates to the URL so the browser's own download manager takes over; a multi-GB bundle never passes through this
// tab's memory, and closing the tab doesn't cancel it.
const download = async (entry: BundleExport): Promise<void> => {
    await startOp.run({
        what: t(`sandbox.moveOutPanel.downloadExport`),
        failed: t(`sandbox.moveOutPanel.couldntStartDownload`),
        quiet: true,
        task: async () => {
            window.location.href = await bundleDownloadUrl(entry.name);
        },
    });
};

// The read. The comparison is of a file the reader picked, which nothing can read back, so the answer is the run's:
// the panel opened again mid-compare finds it still going and then its differences.
const compareOp = useOperation<DefinitionDiff>(`access/move-out/compare`);
const comparing = compareOp.busy;
const diffError = compareOp.failure;
const diff = compareOp.value;
const chooseCompare = ref<HTMLInputElement>();
const compare = async (event: Event): Promise<void> => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ``;
    if (file === undefined || comparing.value) {
        return;
    }
    await compareOp.run({
        what: t(`sandbox.moveOutPanel.compareSandboxToml`),
        failed: t(`sandbox.moveOutPanel.couldntCompareDefinition`),
        quiet: true,
        task: async () => await sandboxRaw(`POST /definition/diff`, { input: await file.text() }),
    });
};

// Every refusal and failure in one block at the card's foot; the block is drawn only while one of them stands.
const notices = computed(() => [startError.value, deriveError.value, diffError.value, workspaceError.value, publishError.value, listNotice.value]);
</script>

<template>
    <!-- Rows of <ExportCard>'s group, not a group of their own: a group laid in a block of another group's card drew its
         hairlines inset by the block's padding and stacked that padding over the rows' own (2026-12-16). Each list is the
         card's rows; what is not a row (the buttons, a report's label, a refusal) is a <RowNote> between them. -->
    <!-- Publishing controls wait until the repository state is known. -->
    <template v-if="workspace !== undefined">
        <Row v-if="published !== undefined" :icon="published.icon">
            <template #title
                ><span class="block truncate font-mono text-2xs">{{ published.project }}</span></template
            >
            <template v-if="workspace?.branch !== undefined" #meta>
                <span class="inline-flex items-center gap-1"><Icon name="fork" />{{ workspace.branch }}</span>
            </template>
            <template #control>
                <a
                    v-if="published.browseUrl !== undefined"
                    :href="published.browseUrl"
                    target="_blank"
                    rel="noopener"
                    :class="ui.iconButton()"
                    :aria-label="t(`sandbox.moveOutPanel.openWorkspaceRepository`)"
                    v-tooltip.top="t(`sandbox.moveOutPanel.openRepository`)"
                >
                    <Icon name="external-link" class="text-sm" />
                </a>
                <CopyButton
                    :text="workspace?.remote ?? ``"
                    :aria-label="t(`sandbox.moveOutPanel.copyCloneUrl`)"
                    v-tooltip.top="t(`sandbox.moveOutPanel.copyUrl`)"
                />
            </template>
        </Row>

        <!-- The description is what blocks the button, so a greyed-out control never needs a press to explain itself. -->
        <!-- The anchor "No repository to push this work to" lands on; without an account the way to one is linked here. -->
        <Row v-else :id="PUBLISH_ANCHOR" icon="cloud-upload" :title="t(`sandbox.moveOutPanel.notPublished`)">
            <template #description>
                <i18n-t v-if="host === undefined" keypath="sandbox.moveOutPanel.connectGithubGitlabAccount" tag="span" scope="global">
                    <template #github
                        ><RouterLink :to="here(page.capabilities(`github`))" :class="ui.textButton({ size: `xs`, flush: true }, `inline`)"
                            >GitHub</RouterLink
                        ></template
                    >
                    <template #gitlab
                        ><RouterLink :to="here(page.capabilities(`gitlab`))" :class="ui.textButton({ size: `xs`, flush: true }, `inline`)"
                            >GitLab</RouterLink
                        ></template
                    >
                </i18n-t>
                <template v-else>{{ t(`ui.action.publish`) }} <span class="font-mono">/work</span>.</template>
            </template>
            <template #control>
                <Button
                    v-if="!confirmingPublish"
                    :label="t(`ui.action.publish`)"
                    size="small"
                    tier="boring"
                    :disabled="host === undefined"
                    :loading="publishing"
                    @click="confirmingPublish = true"
                />
                <template v-else>
                    <Button tier="accent" :label="t(`ui.action.publish`)" size="small" :loading="publishing" @click="publish" />
                    <Button :label="t(`ui.action.cancel`)" size="small" tier="quiet" @click="confirmingPublish = false" />
                </template>
            </template>
            <!-- Shown only at the confirm moment, not as standing prose; once pressed, how long the push has run. -->
            <template v-if="confirmingPublish || publishWait" #below>
                <ProgressMeter
                    v-if="publishWait"
                    :progress="publishWait"
                    :what="t(`sandbox.moveOutPanel.publishingNote`)"
                    :details="publishOp.lines.value"
                />
                <i18n-t v-else keypath="sandbox.moveOutPanel.createsPrivateRepository" tag="p" class="text-2xs text-subtle" scope="global">
                    <template #host>{{ host }}</template>
                    <template #work><span class="font-mono">/work</span></template>
                    <template #env><span class="font-mono">.env</span></template>
                </i18n-t>
            </template>
        </Row>
        <!-- Its group is <ExportCard>'s, one component up, which row-tiers.mjs cannot see from here: the tier said once. -->
        <SyncCopyRow :status="syncStatus" density="compact" />
    </template>

    <!-- The bundles already packed, beside the other copies of this sandbox; download and delete share one compact icon. -->
    <Row v-for="entry in exports" :key="entry.name" icon="box">
        <template #title
            ><span class="block truncate font-mono text-2xs">{{ entry.name }}</span></template
        >
        <template #description>
            <template v-if="entry.status === 'packing'">{{ t(`sandbox.moveOutPanel.packingFar`, { bytes: formatBytes(entry.bytes) }) }}</template>
            <template v-else-if="entry.status === 'failed'">{{ entry.error ?? t(`sandbox.moveOutPanel.exportFailed`) }}</template>
            <template v-else>{{ formatBytes(entry.bytes) }} · {{ formatDateTime(entry.createdAt) }}</template>
        </template>
        <template #meta>
            <StatusBadge v-if="entry.secrets && entry.status === 'ready'" variant="warning" :label="t(`sandbox.moveOutPanel.secrets`)" size="xs" />
            <StatusBadge v-if="entry.status === 'packing'" variant="info" icon="spinner" spin :label="t(`sandbox.moveOutPanel.packing`)" size="xs" />
            <StatusBadge v-else-if="entry.status === 'failed'" variant="danger" :label="t(`sandbox.moveOutPanel.failed`)" size="xs" />
        </template>
        <template #control>
            <button
                v-if="entry.status === 'ready'"
                type="button"
                :class="ui.iconButton()"
                :aria-label="t(`sandbox.moveOutPanel.downloadExport`)"
                v-tooltip.top="t(`ui.action.download`)"
                v-action="() => download(entry)"
            >
                <Icon name="download" class="text-sm" />
            </button>
            <button
                v-if="entry.status !== 'packing'"
                type="button"
                :class="ui.iconButton({ tone: `danger` })"
                :aria-label="t(`sandbox.moveOutPanel.deleteExport`)"
                v-tooltip.top="t(`ui.action.delete`)"
                @click="remove(entry.name)"
            >
                <Icon name="trash" class="text-sm" />
            </button>
        </template>
    </Row>

    <!-- Publishable and private export choices remain visible together. -->
    <RowNote variant="block">
        <div class="flex flex-wrap items-center gap-2">
            <Button tier="boring" :label="t(`sandbox.moveOutPanel.downloadSandboxToml`)" size="small" :loading="deriving" @click="downloadDefinition">
                <template #icon><Icon name="download" /></template>
            </Button>
            <!-- Disabled while one pack runs; two concurrent packs would only halve each other's speed, and the daemon 409s anyway. -->
            <Button
                :label="packing ? t(`sandbox.moveOutPanel.exportRunning`) : t(`sandbox.moveOutPanel.exportEnvironment`)"
                size="small"
                tier="boring"
                :disabled="packing !== undefined"
                @click="exporting = true"
            >
                <template #icon><Icon name="box" /></template>
            </Button>
            <Button
                :label="t(`sandbox.moveOutPanel.compareSandboxToml`)"
                size="small"
                tier="quiet"
                :loading="comparing"
                @click="chooseCompare?.click()"
            />
            <input ref="chooseCompare" type="file" accept=".toml,text/plain,application/toml" class="hidden" @change="compare" />
        </div>
        <ExportBundleDialog :open="exporting" :busy="starting" @cancel="exporting = false" @confirm="startExport" />
    </RowNote>

    <!-- What the export could not express, said beside the file it just handed over. -->
    <template v-if="derived !== undefined && derived.omitted.length > 0">
        <RowNote icon="file">{{ t(`sandbox.moveOutPanel.notInDocument`) }}</RowNote>
        <Row v-for="entry in derived.omitted" :key="entry.subject" :title="entry.subject" :description="entry.detail" />
    </template>

    <!-- Agreement gets a sentence, not an empty box: "no differences" is itself the answer this check exists to give. -->
    <template v-if="diff !== undefined">
        <RowNote v-if="diff.differences.length === 0" variant="block">
            <StatusBadge variant="success" :label="t(`sandbox.moveOutPanel.inAgreement`)" />
        </RowNote>
        <template v-else>
            <RowNote icon="diff">{{ t(`sandbox.moveOutPanel.differences`) }}</RowNote>
            <Row
                v-for="difference in diff.differences"
                :key="difference.subject + difference.detail"
                :title="difference.subject"
                :description="difference.detail"
            />
        </template>
    </template>

    <RowNote v-if="notices.some((notice) => notice !== undefined)" variant="block"><NoticeStack :of="notices" /></RowNote>
</template>
