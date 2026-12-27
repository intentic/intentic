<!-- A copy, under way or over. Under way: how far, what is moving now, and what it needs. Over: what is left for the
     person first, each with its press, then what came, folded. -->
<script setup lang="ts">
import type { CopyJob, CopyJobItem } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { Button, Meter, RowGroup, RowNote } from "@intentic/ui";
import { formatBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { jobGoing, jobPercent, jobView } from "../../../models/copies/copyJob";
import type { Copies } from "./useCopies";
import CopyJobRow from "./CopyJobRow.vue";

const { job, copies, opens } = defineProps<{
    job: CopyJob;
    copies: Copies;
    /** Whether an app the copy made is here to be opened, by its key. */
    opens: (key: string) => boolean;
}>();
const emit = defineEmits<{ open: [item: CopyJobItem] }>();

const t = useT();
const view = computed(() => jobView(job));
const going = computed(() => jobGoing(job));
const percent = computed(() => jobPercent(job));
const travelled = computed(() =>
    job.progress.total === undefined || job.progress.total === 0
        ? undefined
        : t(`sandbox.copy.travelled`, { done: formatBytes(job.progress.done), total: formatBytes(job.progress.total) }),
);

const canOpen = (item: CopyJobItem): boolean => item.phase === `done` && item.app !== undefined && opens(item.app);
const acting = (item: CopyJobItem): `retry` | `undo` | undefined =>
    copies.pressing(`retry/${item.id}`) ? `retry` : copies.pressing(`undo/${item.id}`) ? `undo` : undefined;

const title = computed(() =>
    going.value ? t(`sandbox.copy.copyingFrom`, { name: job.from.name }) : t(`sandbox.copy.copiedFrom`, { name: job.from.name }),
);
const ended = computed(() => {
    const came = view.value.done.length + view.value.left.length;
    if (job.phase === `cancelled`) {
        return came === 0 ? t(`sandbox.copy.stoppedNone`) : t(`sandbox.copy.stopped`, { count: came }, came);
    }
    return came === 0 ? t(`sandbox.copy.cameNone`) : t(`sandbox.copy.came`, { count: came }, came);
});

const waitingOpen = ref(false);
// Few enough to read at a glance are not folded away: a press that only shows two names is one too many.
const FOLDED = 4;
const doneOpen = ref(false);
const doneShown = computed(() => doneOpen.value || (!going.value && view.value.done.length <= FOLDED));
</script>

<template>
    <RowGroup :label="title" data-copy-job>
        <template v-if="!going" #actions>
            <Button v-if="view.failed.length > 1" tier="boring" size="small" :loading="copies.pressing(`retry/`)" @click="copies.retry(job)">{{
                t(`sandbox.copy.retryAll`)
            }}</Button>
            <Button tier="quiet" size="small" :loading="copies.pressing(`dismiss`)" @click="copies.putAway()">{{ t(`sandbox.copy.putAway`) }}</Button>
        </template>

        <RowNote v-if="going" variant="block">
            <div class="flex flex-col gap-2.5">
                <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-xs tabular-nums">
                    <span class="text-content">{{ t(`sandbox.copy.ofThings`, { settled: view.settled, count: view.total }, view.total) }}</span>
                    <span v-if="travelled" class="text-muted">{{ travelled }}</span>
                </div>
                <Meter
                    :value="percent / 100"
                    size="md"
                    :tone="job.phase === `paused` ? `muted` : `accent`"
                    :label="title"
                    :valuetext="`${percent}%`"
                />
                <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                    <span class="min-w-0 flex-1 basis-56 text-2xs text-muted">{{
                        job.phase === `paused` ? t(`sandbox.copy.paused`, { name: job.from.name }) : t(`sandbox.copy.goesOn`)
                    }}</span>
                    <span class="flex items-center gap-2">
                        <Button
                            v-if="job.phase === `paused` && job.from.sandboxId !== undefined"
                            tier="boring"
                            size="small"
                            :loading="copies.pressing(`wake`)"
                            @click="copies.wakeSource(job.from.sandboxId)"
                            >{{ t(`sandbox.copy.wake`) }}</Button
                        >
                        <Button tier="quiet" size="small" :loading="copies.pressing(`cancel/`)" @click="copies.cancel(job)">{{
                            t(`sandbox.copy.stop`)
                        }}</Button>
                    </span>
                </div>
            </div>
        </RowNote>
        <RowNote v-else :icon="job.phase === `cancelled` ? undefined : `check-circle`" tone="success">{{ ended }}</RowNote>

        <CopyJobRow v-for="item in view.active" :key="item.id" :item="item" />
        <CopyJobRow
            v-for="item in [...view.failed, ...view.left]"
            :key="item.id"
            :item="item"
            :opens="canOpen(item)"
            :acting="acting(item)"
            @retry="copies.retry(job, [item.id])"
            @undo="copies.undo(job, [item.id])"
            @open="emit(`open`, item)"
        />

        <template v-if="view.done.length > 0">
            <RowNote
                v-if="going || view.done.length > FOLDED"
                variant="action"
                :icon="doneShown ? `chevron-down` : `chevron-right`"
                @click="doneOpen = !doneOpen"
            >
                {{
                    going
                        ? t(`sandbox.copy.doneSoFar`, { count: view.done.length }, view.done.length)
                        : t(`sandbox.copy.nothingLeftToDo`, { count: view.done.length }, view.done.length)
                }}
            </RowNote>
            <CopyJobRow
                v-for="item in doneShown ? view.done : []"
                :key="item.id"
                :item="item"
                :opens="canOpen(item)"
                :acting="acting(item)"
                @undo="copies.undo(job, [item.id])"
                @open="emit(`open`, item)"
            />
        </template>
        <template v-if="view.waiting.length > 0">
            <RowNote variant="action" :icon="waitingOpen ? `chevron-down` : `chevron-right`" @click="waitingOpen = !waitingOpen">
                {{ t(`sandbox.copy.waiting`, { count: view.waiting.length }, view.waiting.length) }}
            </RowNote>
            <CopyJobRow v-for="item in waitingOpen ? view.waiting : []" :key="item.id" :item="item" />
        </template>
        <CopyJobRow v-for="item in view.out" :key="item.id" :item="item" />
    </RowGroup>
</template>
