<script setup lang="ts">
import type { ShownChange, ShownChanges } from "@intentic/extension-api";
import { Await, Button, ChangeStatusMark, DiffStat, EmptyState, Modal, Notice, ui, useDevice, useNarrow } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, ref, useId } from "vue";
import { useSandboxQuery } from "../../../../client/sandbox/useSandboxQuery";
import { sandboxKey } from "../../../../app/storage/activeSandbox";
import ChangeRowName from "../../../../components/ChangeRowName.vue";
import DiffFileBar from "../../../../components/DiffFileBar.vue";
import { UNPERSISTED } from "../../../../lib/queryPersistence";
import { here, page } from "../../../../lib/routes/links";
import { addedIn } from "../../../../models/workspace/changes/changeWeight";
import { useWorkspaceTabs } from "../../../../models/workspace/tabs/useWorkspaceTabs";
import ReviewStat from "../../../../parts/workspace/ReviewStat.vue";
import { navigation } from "../../../../workbench/navigation/navigation";
import { diffPaneKey } from "../../viewers/diffPaneKey";
import { useEditorFor } from "../../viewers/diffReady";
import DiffToolbar from "../../viewers/DiffToolbar.vue";
import FileDiffPane from "../../viewers/FileDiffPane.vue";

// Changed files read over the page that asked for them: the list, and the picked file in the same toolbar and pane every
// other review draws, so a diff reads one way wherever it is opened. Putting it away leaves the page as it was.

const t = useT();
const { mobile } = useDevice();

const { changes } = defineProps<{ changes: ShownChanges }>();
const emit = defineEmits<{ gone: [] }>();

const open = ref(true);
const titleId = useId();

const root = ref<HTMLElement>();
// Below this width (rem) a list beside a diff leaves neither readable: the diff takes the room, stepped through file by
// file. The same measure the agent's review folds its list at.
const LIST_MIN_REM = 45;
const narrow = useNarrow(root, LIST_MIN_REM);
const listed = computed(() => !mobile.value && !narrow.value && changes.files.length > 1);

const total = computed(() => ({
    additions: changes.files.reduce((sum, file) => sum + (file.additions ?? 0), 0),
    deletions: changes.files.reduce((sum, file) => sum + (file.deletions ?? 0), 0),
}));
const heaviest = computed(() => Math.max(0, ...changes.files.map((file) => addedIn({ additions: file.additions ?? 0, deletions: file.deletions ?? 0 }))));

const at = ref(
    Math.max(
        0,
        changes.files.findIndex((file) => file.path === changes.open),
    ),
);
const picked = computed<ShownChange | undefined>(() => changes.files[at.value]);
const step = (delta: 1 | -1): void => {
    at.value = Math.min(changes.files.length - 1, Math.max(0, at.value + delta));
};
// The arrows walk the list as they do every other, the row they reach read as it is reached.
const list = ref<HTMLElement>();
const walk = async (delta: 1 | -1): Promise<void> => {
    step(delta);
    await nextTick();
    list.value?.querySelector<HTMLElement>(`[aria-current]`)?.focus();
};

useEditorFor(() => picked.value?.path);
const { loaded } = useSandboxQuery({
    queryKey: computed(() => sandboxKey(`shown-changes`, UNPERSISTED, changes.key, changes.scope, picked.value?.path ?? ``)),
    queryFn: () => {
        const file = picked.value;
        return file === undefined ? Promise.reject(new Error(`no file is picked`)) : changes.read(file);
    },
    enabled: computed(() => picked.value !== undefined),
    // `key` names one change for good, so a file read under it is never read twice.
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
});
const body = computed(() => (loaded.value.state === `ready` ? loaded.value.data : undefined));

// The same diff as a tab of the editor, beside the files it is about.
const openInWorkspace = (): void => {
    const file = picked.value;
    if (file === undefined || body.value === undefined) {
        return;
    }
    const { path, status, additions, deletions } = file;
    useWorkspaceTabs().openDiff({ key: changes.key, scope: changes.scope, label: path, status, path, additions, deletions, ...body.value }, `keep`);
    open.value = false;
    void navigation().push(here(page.workspace()));
};
</script>

<template>
    <Modal v-model:open="open" size="full" :chrome="false" :scroll="false" :labelled-by="titleId" @hide="emit(`gone`)">
        <div ref="root" class="flex min-h-0 flex-1 flex-col">
            <header class="flex items-center gap-3 border-b border-line py-2.5 pr-2.5 pl-4">
                <h2 :id="titleId" class="min-w-0 flex-1 truncate text-sm font-medium" v-tooltip.bottom.overflow="changes.title">{{ changes.title }}</h2>
                <span class="flex shrink-0 items-baseline gap-2 text-xs text-muted max-md:hidden">
                    {{ t(`workspace.shownChanges.files`, { count: changes.files.length }, changes.files.length) }}
                    <DiffStat :additions="total.additions" :deletions="total.deletions" />
                </span>
                <button
                    type="button"
                    :class="ui.iconButton({ size: mobile ? `lg` : `md` })"
                    :aria-label="t(`workspace.shownChanges.close`)"
                    v-tooltip.bottom="t(`workspace.shownChanges.close`)"
                    @click="open = false"
                >
                    <Icon name="times" />
                </button>
            </header>
            <div class="flex min-h-0 flex-1">
                <nav
                    v-if="listed"
                    ref="list"
                    class="w-72 shrink-0 overflow-y-auto border-r border-line p-1.5"
                    :aria-label="t(`workspace.shownChanges.list`)"
                    @keydown.down.prevent="walk(1)"
                    @keydown.up.prevent="walk(-1)"
                >
                    <button
                        v-for="(file, index) in changes.files"
                        :key="file.path"
                        type="button"
                        class="ui-row-select flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left"
                        :class="{ 'ui-row-select-on': index === at }"
                        :aria-current="index === at || undefined"
                        @click="at = index"
                    >
                        <ChangeStatusMark :status="file.status" />
                        <ChangeRowName :path="file.path" :label="file.path" :named="false" />
                        <ReviewStat :additions="file.additions" :deletions="file.deletions" :of="heaviest" />
                    </button>
                </nav>
                <section v-if="picked" class="flex min-h-0 min-w-0 flex-1 flex-col">
                    <DiffToolbar :path="picked.path" :status="picked.status" :additions="picked.additions" :deletions="picked.deletions" :from="picked.from">
                        <template v-if="!mobile && changes.files.length > 1" #actions>
                            <span class="flex shrink-0 items-center rounded-md bg-overlay/60">
                                <button
                                    type="button"
                                    :class="ui.iconButton(`disabled:opacity-40`)"
                                    :disabled="at === 0"
                                    :aria-label="t(`agents.agentReviewPanel.previousFile`)"
                                    v-tooltip.bottom="t(`agents.agentReviewPanel.previousFile`)"
                                    @click="step(-1)"
                                >
                                    <Icon name="chevron-up" class="text-2xs" />
                                </button>
                                <button
                                    type="button"
                                    :class="ui.iconButton(`disabled:opacity-40`)"
                                    :disabled="at === changes.files.length - 1"
                                    :aria-label="t(`agents.agentReviewPanel.nextFile`)"
                                    v-tooltip.bottom="t(`agents.agentReviewPanel.nextFile`)"
                                    @click="step(1)"
                                >
                                    <Icon name="chevron-down" class="text-2xs" />
                                </button>
                            </span>
                        </template>
                        <template v-if="!mobile" #settings="{ item, label }">
                            <button type="button" :class="item" :disabled="body === undefined" @click="openInWorkspace">
                                <span :class="label">{{ t(`agents.agentReviewPanel.openDiffInWorkspace`) }}</span>
                                <Icon name="external-link" class="text-2xs text-subtle" />
                            </button>
                        </template>
                    </DiffToolbar>
                    <!-- On a phone a sideways touch reads the code, never turns the page (pager/swipeYields.ts). -->
                    <div class="min-h-0 flex-1" :data-own-swipe="mobile ? `` : undefined">
                        <Await :of="loaded" swift :label="t(`workspace.diffSkeleton.readingFile`)">
                            <template #fallback>
                                <p class="flex items-center gap-1.5 px-4 py-2 text-2xs text-subtle" role="status" aria-busy="true">
                                    <Icon name="spinner" spin class="shrink-0 text-2xs" aria-hidden="true" />{{ t(`workspace.diffSkeleton.readingFile`) }}
                                </p>
                            </template>
                            <template #failed="{ error, retry }"><Notice tone="danger" class="m-2" :retry>{{ error }}</Notice></template>
                            <template #default="{ data: sides }">
                                <!-- Only named as binary, with nowhere here to read its bytes from: the page it came from has them. -->
                                <EmptyState v-if="sides.binary" :title="t(`workspace.shownChanges.binary`)" class="h-full">
                                    <template v-if="changes.source" #actions>
                                        <Button as="a" :href="changes.source.url" target="_blank" rel="noopener noreferrer" size="small" tier="boring">
                                            <Icon name="external-link" />{{ changes.source.label }}
                                        </Button>
                                    </template>
                                </EmptyState>
                                <div v-else class="h-full">
                                    <FileDiffPane
                                        :key="diffPaneKey(picked.path, picked.path, sides)"
                                        :path="picked.path"
                                        :before="sides.before"
                                        :after="sides.after"
                                        :partial="sides.partial"
                                    />
                                </div>
                            </template>
                        </Await>
                    </div>
                    <DiffFileBar v-if="mobile" :index="at" :total="changes.files.length" @step="step" />
                </section>
            </div>
        </div>
    </Modal>
</template>
