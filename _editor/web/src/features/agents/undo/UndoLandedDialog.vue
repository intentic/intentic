<!-- Taking a conversation's landed work back out (models/fleet/presses/undoLanded.ts): what goes, by name, before it goes.
     It opens on the newest update alone, which is the one just tried; every one of them is a press away. -->
<script setup lang="ts">
import type { AgentUndoResult } from "@intentic/sandbox-contract/schemas/agent-undo";
import { Await, ConfirmDialog, Notice, SegmentedControl, SkeletonRows } from "@intentic/ui";
import { formatAge, formatDateTime } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { useAudience } from "../../../app/useAudience";
import { plainSubject } from "../../../models/changes/merged/mergedTimeline";
import { foreignOwnerAt } from "../../../models/fleet/presses/foreignPress";
import { closeUndoLanded, sharedWith, type UndoLandedAsk, undoRefusal, undoRun, type UndoReach, undoWork, updatesFor } from "../../../models/fleet/presses/undoLanded";
import { useOperation } from "../../../workbench/operations/operations";
import { useVocabulary } from "../../../workbench/views/vocabulary";

const { ask } = defineProps<{ ask: UndoLandedAsk }>();

const t = useT();
const { maker } = useAudience();
const words = useVocabulary();

// Read anew on every opening: a list from before the last land would name an update that is no longer the newest.
const { query, loaded } = useSandboxQuery(
    { ...rpcQuery(`agents.landedUpdates`, { id: ask.id }, { at: ask.sandboxId, unpersisted: true }), staleTime: 0, gcTime: 0 },
    ask.sandboxId,
);
const updates = computed(() => query.data.value?.updates ?? []);
const reach = ref<UndoReach>(`latest`);
const going = computed(() => updatesFor(updates.value, reach.value));
const reaches = computed(() => [
    { value: `latest` as const, label: t(`agents.undoLanded.latest`) },
    { value: `all` as const, label: t(`agents.undoLanded.all`, { count: updates.value.length }) },
]);

const owner = foreignOwnerAt(ask.id, ask.sandboxId);
const others = computed(() => sharedWith(going.value));
// A developer is told history gains a commit rather than losing one; to everyone else their files are what changes.
const description = computed(() => {
    const again = { again: words.value.landAgain };
    return !maker.value && going.value.some((update) => update.committed) ? t(`agents.undoLanded.byCommit`, again) : t(`agents.undoLanded.fromFiles`, again);
});

const work = useOperation<AgentUndoResult>(() => undoWork(ask.id, ask.sandboxId));
const refused = computed(() => work.failure.value?.detail ?? work.failure.value?.title ?? undoRefusal(work.value.value));
const run = async (): Promise<void> => {
    const ended = await work.run(undoRun(ask, going.value));
    if (ended?.value?.undone === true) {
        closeUndoLanded();
        return;
    }
    // Refused, or the list had moved: what can go now is asked again, under the words saying why it did not.
    void query.refetch();
};
const putAway = (): void => {
    if (!work.busy.value) {
        work.dismiss();
    }
    closeUndoLanded();
};
</script>

<template>
    <ConfirmDialog
        open
        :header="t(`agents.undoLanded.header`)"
        :description="description"
        :confirm-label="t(`ui.action.undo`)"
        confirm-icon="undo"
        :confirm-disabled="going.length === 0"
        :loading="work.busy.value"
        @cancel="putAway"
        @confirm="run"
    >
        <Await :of="loaded" swift room>
            <template #fallback><SkeletonRows :rows="1" meta /></template>
            <p v-if="updates.length === 0" class="text-sm text-muted">{{ t(`agents.undoLanded.nothing`) }}</p>
            <div v-else class="flex min-w-0 flex-col gap-3">
                <SegmentedControl v-if="updates.length > 1" v-model="reach" :options="reaches" class="self-start" />
                <ul class="flex max-h-60 flex-col gap-1.5 overflow-y-auto">
                    <li v-for="update in going" :key="update.key" class="flex min-w-0 items-baseline gap-3 text-sm">
                        <span class="min-w-0 flex-1 truncate" v-tooltip.top.overflow="plainSubject(update.title)">{{ plainSubject(update.title) }}</span>
                        <span class="shrink-0 text-xs text-subtle">
                            {{ t(`agents.undoLanded.files`, { count: update.files }, update.files) }} ·
                            <time :datetime="new Date(update.at).toISOString()" v-tooltip.top="formatDateTime(update.at)">{{ formatAge(update.at) }}</time>
                        </span>
                    </li>
                </ul>
            </div>
        </Await>
        <Notice v-if="owner !== undefined" tone="info" class="mt-3">{{ t(`agents.undoLanded.theirs`, { name: owner.name }) }}</Notice>
        <Notice v-if="others !== undefined" tone="warning" class="mt-3">{{ t(`agents.undoLanded.shared`, { others }) }}</Notice>
        <Notice v-if="refused !== undefined" tone="warning" class="mt-3">{{ refused }}</Notice>
    </ConfirmDialog>
</template>
