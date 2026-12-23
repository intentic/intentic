<script setup lang="ts">
import { CAPABILITY_CATALOG, localModelGb } from "@intentic/capability-catalog";
import { useLoaded } from "@intentic/extension-api";
import { humanizeModelId } from "@intentic/sandbox-contract/models/model-label";
import type { LocalModelFitResponse } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import { windowWord } from "@intentic/sandbox-contract/models/endpoints/window-rungs";
import { LOCAL_MODEL_WINDOW_DEFAULT, type CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { Await, basePx, Button, ConfirmDialog, Icon, Meter, Row, RowNote, SkeletonRows, StatusBadge, ui } from "@intentic/ui";
import { computed, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import { useOperation } from "../../../workbench/operations/operations";
import { useCapabilities } from "../../../models/capabilities/useCapabilities";
import { suggestName } from "../../../models/capabilities/tiles";
import { LOCAL_ADD, readyEndpoint } from "./local/localModelWatch";
import { deciderRung, DETAIL_ICON, DETAIL_TONE, DOT, rungDetail, rungStatus } from "./local/localRungs";
import { deleteLocalModelWeights } from "./useLocalModelFit";
import { useT } from "@intentic/ui/i18n";
import { here, page } from "../../../lib/routes/links";

// The machine the reader already owns, inside the Local models panel (LocalModelsPanel): the models this sandbox runs on
// its own CPU. Drawn rather than told, because every fact here is an amount compared with another amount:
//
// - The machine is ONE meter: what the sandbox's memory already holds, and the room left for a model (the free memory
//   the offers were sized against, measured in the sandbox, never assumed from a table).
// - Each rung is a row read left to right: its name, what it can do (chats, quick jobs) as a tick or a cross, then its
//   costs in columns that line up down the list (a gauge of how much of that room it takes while running, and its
//   download where there still is one), then its one press, or its state once taken.
// - "Can it chat" is worked out from the window it was priced at, not from its tier alone: a work model squeezed under
//   the window an agent turn needs is quick jobs only, and its row says what memory would change that, instead of a
//   pitch promising chats over a warning taking them back.
// - A decision model (contract models/endpoints/model-kinds.ts) is a rung of its own kind: it runs beside a chat model, writes
//   nothing, and does the jobs that pick one of a few answers, so those jobs are what its ticks name.
//
// A rung that has been taken reports instead of offering: the add writes a manifest entry in seconds and the server
// then loads for minutes, so the press that looks finished is the start of the wait, not the end of it.
//
// Drawn as rows of the panel's card, hairline-divided like the rows around it, never as cards of their own on that card.

const t = useT();

const { fit } = defineProps<{ fit: LocalModelFitResponse | undefined }>();
const emit = defineEmits<{ ready: [provider: string]; stopPrefetch: [] }>();
// Nothing is offered before the machine has answered: until its measurement is in, the lane waits.
const measured = useLoaded(() => ({ data: fit, error: undefined, fetching: fit === undefined, wanted: true }));

const { capabilities, add, remove } = useCapabilities();
const card = CAPABILITY_CATALOG.find((entry) => entry.id === `localmodel`)!;

const installed = computed(() => (capabilities.value ?? []).filter((entry) => entry.kind === `localmodel`));

// Adding is a stream of log frames; the last one is what the lane shows, since it is the line that says what happens
// next ("downloading in the background", "starting llama-server"). Kept in the operations ledger rather than here: the
// add writes the entry and starts the server whether or not this panel stays open, and coming back mid-add has to show
// it under way rather than offer a rung whose second press would write a second entry. One at a time, since the machine
// holds one server slot; the run's tag is the model it adds, and its value that model once the add returned.
const adding = useOperation(LOCAL_ADD());
const busy = computed(() => (adding.busy.value ? adding.operation.value?.tag : undefined));
const note = computed(() => adding.progress.value);
// The daemon's own words, as the lane has always said them; the receipt raised when it ends unwatched leads with ours.
const failure = computed(() => adding.failure.value?.detail ?? adding.failure.value?.title);

const gb = (bytes: number) => localModelGb(bytes);

const optionOf = (model: string | undefined) => fit?.options.find((option) => option.model === model);
const deciderOf = (model: string | undefined) => fit?.decisions?.find((option) => option.model === model);
// A model of either kind, for what both have: a name, and weights that cost a download and are given back.
const weightsOf = (model: string | undefined) => optionOf(model) ?? deciderOf(model);

// Matched on the weights, never on the entry's id: two entries naming one model are not two models, they are one
// server slot with a loser, so the second is a dead row in the model picker.
const installedFor = (model: string): CapabilitySummary | undefined => installed.value.find((entry) => entry.config[`model`] === model);

// The room a model may take and still run at full speed (the sandbox's free memory, plus whatever its own local model holds
// now, since a start stops it first): what both offers were sized against, and the track every rung's gauge is drawn on.
// Absent or zero is unmeasurable, so nothing is drawn against it.
const room = computed(() => (fit?.fullSpeedBytes === undefined || fit.fullSpeedBytes === 0 ? undefined : fit.fullSpeedBytes));

// What each offer costs, as cells that line up down the list rather than a sentence: the memory it holds while it runs
// (a share of the room, drawn) and the download only where there still is one. A taken rung's download is behind it,
// and so are weights already on disk.
interface Costs {
    readonly memory: string | undefined;
    readonly share: number | undefined;
    readonly download: string | undefined;
}
const costsOf = (model: string, context: string, taken: boolean): Costs | undefined => {
    const option = optionOf(model);
    if (option === undefined) {
        return undefined;
    }
    const total = option.windows.find((entry) => entry.tokens === Number(context))?.totalBytes;
    return {
        memory: total === undefined ? undefined : gb(total),
        share: total === undefined || room.value === undefined ? undefined : total / room.value,
        download: taken || option.held ? undefined : gb(option.weightsBytes),
    };
};

// The instant rung writes commit messages and titles and never runs a chat: the daemon refuses a turn on it and the
// picker does not offer it for one. A work rung priced under the window one agent turn needs is refused the same way,
// so it is quick jobs only too, whatever its tier promised. Neither is ever handed on as the model to chat with.
const quickJobsOnly = (model: string): boolean => optionOf(model)?.tier === `instant`;
const canChat = (model: string, context: string): boolean => !quickJobsOnly(model) && Number(context) >= Number(LOCAL_MODEL_WINDOW_DEFAULT);

// For a work rung that cannot chat: what the window a chat needs would take, said as the memory missing from the room,
// or as the window alone where the room is not known.
const chatShortfall = (model: string, context: string): string | undefined => {
    if (quickJobsOnly(model) || canChat(model, context)) {
        return undefined;
    }
    const window = windowWord(Number(LOCAL_MODEL_WINDOW_DEFAULT));
    const needs = optionOf(model)?.windows.find((entry) => entry.tokens === Number(LOCAL_MODEL_WINDOW_DEFAULT))?.totalBytes;
    return needs === undefined || room.value === undefined || needs <= room.value
        ? t(`connect.localModelLane.chatsNeedWindow`, { window })
        : t(`connect.localModelLane.chatsNeedMemory`, { window, memory: gb(needs - room.value) });
};

// Only the hand-off to the chat button belongs to this panel. The session follows the start even with no panel.
watch(readyEndpoint, (provider) => {
    if (provider !== undefined) {
        emit(`ready`, provider);
    }
});

const addModel = async (model: string, context: string): Promise<void> => {
    if (busy.value !== undefined || installedFor(model) !== undefined) {
        return;
    }
    const label = weightsOf(model)?.label ?? humanizeModelId(model);
    const id = suggestName(card, installed.value, weightsOf(model)?.label);
    const decides = deciderOf(model) !== undefined;
    const chat = !decides && canChat(model, context);
    // One decision model serves at a time, so the one this takes over from goes; its download stays.
    const replaced = decides ? installed.value.find((entry) => deciderOf(String(entry.config[`model`])) !== undefined) : undefined;
    await adding.run({
        // The follower puts this away when the server finishes loading.
        keep: true,
        what: t(`connect.localModelLane.starting`, { label }),
        tag: model,
        done: () => t(`connect.localModelLane.loading`, { label }),
        failed: t(`connect.localModelLane.couldntStart`, { label }),
        task: async (report) => {
            await add({ id, kind: `localmodel`, config: decides ? { model } : { model, context } }, (line) => {
                if (typeof line[`message`] === `string`) {
                    report.progress(line[`message`] as string);
                }
            });
            if (replaced !== undefined) {
                await remove.mutateAsync(replaced.id);
            }
            return { model, label, chat };
        },
    });
};

// TAKING ONE BACK. A model costs gigabytes of disk, and nothing used to give them back: a taken rung only reported, and
// removing its connection elsewhere kept the weights for the next start. Each rung with weights on disk has one way back
// beside its state or its button: a taken one is removed and its download deleted, one only downloaded (by an earlier
// editor's prefetch, or an entry removed elsewhere) has its download deleted. Confirmed first, naming what is lost.
// Kept in the ledger like the add, so a refusal is still there to read when the reader comes back.
const discarding = useOperation<void>(`models/local/discard`);
const discardFailure = computed(() => discarding.failure.value?.detail ?? discarding.failure.value?.title);
interface Discard {
    readonly model: string;
    readonly label: string;
    readonly size: string;
    readonly entry: CapabilitySummary | undefined;
}
const asked = ref<Discard>();
// Only a rung with something to give back has the press: an entry, or weights on disk.
const discardable = (model: string): boolean => installedFor(model) !== undefined || weightsOf(model)?.held === true;
// The press's own name, said by its tooltip and to a screen reader: which of the two it does.
const discardWords = (model: string): string =>
    installedFor(model) === undefined
        ? t(`connect.localModelLane.deleteDownload`)
        : t(`connect.localModelLane.removeModel`, { label: weightsOf(model)?.label ?? humanizeModelId(model) });
const ask = (model: string): void => {
    const option = weightsOf(model);
    asked.value = {
        model,
        label: option?.label ?? humanizeModelId(model),
        size: option === undefined ? `` : gb(option.weightsBytes),
        entry: installedFor(model),
    };
};
const askWords = computed(() => {
    const target = asked.value;
    if (target === undefined) {
        return undefined;
    }
    const { label, size } = target;
    return target.entry === undefined
        ? {
              header: t(`connect.localModelLane.deleteHeader`, { label }),
              body: t(`connect.localModelLane.deleteBody`, { size }),
              confirm: t(`connect.localModelLane.delete`),
          }
        : {
              header: t(`connect.localModelLane.removeHeader`, { label }),
              body: t(`connect.localModelLane.removeBody`, { size }),
              confirm: t(`connect.localModelLane.remove`),
          };
});
const discard = async (): Promise<void> => {
    const target = asked.value;
    asked.value = undefined;
    if (target === undefined || discarding.busy.value) {
        return;
    }
    const { label } = target;
    await discarding.run({
        what: t(`connect.localModelLane.removing`, { label }),
        tag: target.model,
        done: () => t(`connect.localModelLane.removed`, { label }),
        failed: t(`connect.localModelLane.couldntRemove`, { label }),
        task: async () => {
            if (target.entry !== undefined) {
                await remove.mutateAsync(target.entry.id);
            }
            await deleteLocalModelWeights(target.model);
        },
    });
};

// The machine as one meter: what the sandbox's memory already holds (the fill), and the room left for a model (the
// track). Without a measured room, its memory alone.
const machine = computed(() => {
    if (fit === undefined) {
        return undefined;
    }
    const total = gb(fit.memoryBytes);
    return room.value === undefined
        ? { total, used: undefined, free: undefined }
        : { total, used: Math.max(0, fit.memoryBytes - room.value) / Math.max(1, fit.memoryBytes), free: gb(room.value) };
});

// What a press on a rung said back, under that rung rather than at the foot of the list: the add's last log line while it
// runs, or why it failed, and why taking it back failed. Each run is tagged with its model, so it finds its row; one
// whose model is no longer offered here is said at the foot instead.
const runFor = (model: string): { note?: string; failure?: string } => ({
    note: adding.operation.value?.tag === model ? note.value : undefined,
    failure:
        (adding.operation.value?.tag === model ? failure.value : undefined) ??
        (discarding.operation.value?.tag === model ? discardFailure.value : undefined),
});
const unplaced = computed(() => {
    const offered = new Set(rows.value.map((rung) => rung.model));
    const adds = adding.operation.value?.tag;
    const discards = discarding.operation.value?.tag;
    return {
        note: adds !== undefined && offered.has(adds) ? undefined : note.value,
        failure: adds !== undefined && offered.has(adds) ? undefined : failure.value,
        discardFailure: discards !== undefined && offered.has(discards) ? undefined : discardFailure.value,
    };
});

// Whether a rung has anything for its second block; an empty one would still spend the row's gap.
const hasBelow = (rung: { warn: string | undefined; detail: unknown; quickJobs: boolean; model: string; installed: CapabilitySummary | undefined }): boolean =>
    rung.warn !== undefined ||
    rung.detail !== undefined ||
    runFor(rung.model).note !== undefined ||
    runFor(rung.model).failure !== undefined ||
    (rung.quickJobs && rung.installed?.status.state === `active`) ||
    (rung.installed === undefined && fit?.prefetch.state === `downloading` && fit.prefetch.model === rung.model);

const nothingFits = computed(() => fit !== undefined && fit.instant === undefined && fit.best === undefined && deciders.value.length === 0);
// Two offers that name the same model collapse into one: a small machine would otherwise be handed the same row twice.
const bestIsInstant = computed(() => fit?.best !== undefined && fit.best.model === fit.instant?.model);

// The decision models this machine has room for beside a chat model, and any already taken. A daemon from before them
// offers none.
const deciders = computed(() =>
    (fit?.decisions ?? [])
        .map((option) => deciderRung(option, installedFor(option.model), room.value))
        .filter((rung) => rung.installed !== undefined || rung.fits),
);

// The rungs in reading order, each carrying whatever entry already holds its weights so the row below decides between
// an offer and a report once, not twice.
const rungs = computed(() => {
    const offers: { key: `instant` | `best`; model: string; context: string; best: boolean }[] = [];
    if (fit?.instant !== undefined && !bestIsInstant.value) {
        offers.push({ key: `instant`, model: fit.instant.model, context: fit.instant.context, best: false });
    }
    if (fit?.best !== undefined) {
        offers.push({ key: `best`, model: fit.best.model, context: fit.best.context, best: true });
    }
    return offers.map((offer) => {
        const taken = installedFor(offer.model);
        const chats = canChat(offer.model, offer.context);
        return {
            ...offer,
            label: optionOf(offer.model)?.label ?? humanizeModelId(offer.model),
            // What it can do, as a tick or a cross each: the line a reader compares the two rungs by.
            jobs: [
                { key: `chats`, can: chats, label: t(`connect.localModelLane.jobChats`) },
                { key: `quick`, can: true, label: t(`connect.localModelLane.jobQuick`) },
            ],
            quickJobs: !chats,
            warn: chatShortfall(offer.model, offer.context),
            installed: taken,
            status: taken === undefined ? undefined : rungStatus(taken),
            detail: taken === undefined ? undefined : rungDetail(taken),
            costs: costsOf(offer.model, offer.context, taken !== undefined),
            speed: undefined,
            licence: undefined,
        };
    });
});
const rows = computed(() => [...rungs.value, ...deciders.value]);
</script>

<template>
    <div>
        <!-- A skeleton beats a number we would have to take back: the lane as this machine last drew it, once it has been
             seen; until then the words where the machine's memory will be said, over the models that fit it. -->
        <Await :of="measured" imprint="connect.local-model" :label="t(`connect.localModelLane.measuring`)">
            <template #fallback>
                <div role="status" aria-busy="true" class="divide-y divide-line-subtle">
                    <RowNote variant="block">
                        <p class="flex items-center gap-1.5 text-xs text-subtle"><Icon name="spinner" spin />{{ t(`connect.localModelLane.measuring`) }}</p>
                    </RowNote>
                    <SkeletonRows :rows="3" description control />
                </div>
            </template>
            <template #default="{ data: fit }">
                <!-- Its parts divided as the rows of the card it sits in. -->
                <div class="divide-y divide-line-subtle">
                    <!-- The machine: one meter, the fill what its memory already holds, the track the room a model may take. -->
                    <RowNote v-if="machine" v-slot="{ mark }" variant="block">
                        <div class="flex items-center gap-3 text-xs" data-local-memory>
                            <!-- In the rows' dot column, so the word starts where every model's name does. -->
                            <span class="flex shrink-0 items-center justify-center text-subtle" :style="{ width: basePx(mark) }"><Icon name="memory" /></span>
                            <span class="shrink-0 px-[calc(0.25rem+1px)] text-muted">{{ t(`connect.localModelLane.memory`) }}</span>
                            <!-- Two parts, not a meter's fill: what is held already in grey, and the room for a model in the very track
                                 every rung's gauge below is drawn on, so a gauge reads as that model set into this room. -->
                            <div
                                v-if="machine.used !== undefined"
                                role="meter"
                                class="flex h-2 min-w-12 max-w-md flex-1 gap-px overflow-hidden rounded-full"
                                :aria-label="t(`connect.localModelLane.memory`)"
                                aria-valuemin="0"
                                aria-valuemax="100"
                                :aria-valuenow="Math.round(machine.used * 100)"
                                :aria-valuetext="t(`connect.localModelLane.memoryFree`, { free: machine.free }) + ` ` + t(`connect.localModelLane.memoryOf`, { memory: machine.total })"
                                data-local-memory-bar
                            >
                                <span class="h-full shrink-0 bg-content/35" :style="{ width: `${Math.round(machine.used * 100)}%` }" />
                                <span class="h-full flex-1 bg-primary-600/15" />
                            </div>
                            <!-- Beside the bar it reads, not across the card from it: a wide pane caps the bar, not the gap. -->
                            <span class="shrink-0 tabular-nums">
                                <template v-if="machine.free !== undefined">
                                    <span class="text-content">{{ t(`connect.localModelLane.memoryFree`, { free: machine.free }) }}</span>
                                    {{ ` ` }}<span class="text-subtle">{{ t(`connect.localModelLane.memoryOf`, { memory: machine.total }) }}</span>
                                </template>
                                <span v-else class="text-content">{{ machine.total }}</span>
                            </span>
                        </div>
                    </RowNote>

                    <!-- llama-server is baked into the standard image, so this is the dev-run and core-image case, not the usual one. -->
                    <p v-if="!fit.serverReady" :class="ui.emptyState(`px-4 py-3.5 text-left`)">{{ t(`connect.localModelLane.needsRebuild`) }}</p>

                    <p v-else-if="nothingFits" :class="ui.emptyState(`px-4 py-3.5 text-left`)">
                        {{
                            fit.fullSpeedBytes === undefined
                                ? t(`connect.localModelLane.nothingFits`, { memory: gb(fit.memoryBytes) })
                                : t(`connect.localModelLane.nothingRunsWhole`, { free: gb(fit.fullSpeedBytes) })
                        }}
                    </p>

                    <Row v-for="rung in fit.serverReady ? rows : []" :key="rung.key" :data-local-model="rung.key" indent>
                        <template #lead="{ mark }">
                            <span class="flex shrink-0 items-center justify-center" :style="{ width: basePx(mark) }">
                                <span class="h-1.5 w-1.5 rounded-full" :class="rung.installed ? DOT[rung.installed.status.state] : `bg-content/25`" />
                            </span>
                        </template>
                        <!-- Name and jobs start where a connection row's do (past its rename box's border and padding), so a model added
                             from the capability card, listed under these, lines up with them. -->
                        <template #title>
                            <span class="flex min-w-0 flex-wrap items-baseline gap-x-3 px-[calc(0.25rem+1px)]">
                                <span class="min-w-0 truncate">{{ rung.label }}</span>
                                <a v-if="rung.licence" :href="rung.licence.url" target="_blank" rel="noopener" :class="ui.textButton({ size: `xs`, tone: `quiet` })">{{ rung.licence.words }}</a>
                            </span>
                        </template>
                        <!-- What it can do, a tick or a cross each, in the same order on every rung so the two compare at a glance; then the best fit's tag. -->
                        <template #description>
                            <span class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 px-[calc(0.25rem+1px)]">
                                <span
                                    v-for="job in rung.jobs"
                                    :key="job.key"
                                    class="inline-flex shrink-0 items-center gap-1"
                                    :class="job.can ? `text-content` : `text-subtle`"
                                    :data-job="job.key"
                                    :data-can="job.can"
                                >
                                    <Icon :name="job.can ? `check` : `times`" :class="job.can ? `text-success` : ``" />{{ job.label }}
                                </span>
                                <StatusBadge v-if="rung.best" variant="primary" :label="t(`connect.localModelLane.bestHere`)" size="xs" />
                                <span v-if="rung.speed" class="shrink-0 tabular-nums">{{ rung.speed }}</span>
                            </span>
                        </template>
                        <!-- Its costs in fixed columns, so the two rungs' memory and download stand under each other. Its window is not one of
                             them: what the window changes for a reader is whether it chats, which the ticks say. -->
                        <template v-if="rung.costs" #meta>
                            <span class="flex w-24 items-center gap-1.5">
                                <Meter
                                    v-if="rung.costs.share !== undefined"
                                    :value="rung.costs.share"
                                    class="w-10 shrink-0"
                                    :label="t(`connect.localModelLane.memoryWhileRunning`)"
                                    :valuetext="rung.costs.memory"
                                />
                                <span class="ml-auto text-content">{{ rung.costs.memory }}</span>
                            </span>
                            <span class="flex w-14 items-center justify-end gap-1">
                                <template v-if="rung.costs.download"><Icon name="download" />{{ rung.costs.download }}</template>
                            </span>
                        </template>
                        <template #control>
                            <!-- Taken: where it has got to, in place of a button whose second press would write a second entry and
                                 leave this one without the machine's single server slot. -->
                            <!-- One width whether it offers or reports it is ready, so a taken rung's costs stay in the columns of the
                                 rest. The wait between the two is wider for the moment it lasts. -->
                            <div class="flex min-w-[6.5rem] items-center justify-end gap-1">
                                <StatusBadge
                                    v-if="rung.status"
                                    :variant="rung.status.variant"
                                    :icon="rung.status.icon"
                                    :spin="rung.status.icon === `spinner`"
                                    :label="rung.status.label"
                                    size="xs"
                                />
                                <Button
                                    tier="boring"
                                    v-else
                                    size="small"
                                    :label="t(`ui.action.start`)"
                                    :aria-label="t(`connect.localModelLane.startModel`, { label: rung.label })"
                                    :loading="busy === rung.model"
                                    :disabled="busy !== undefined || discarding.busy.value"
                                    :data-local-model-start="rung.key"
                                    @click="addModel(rung.model, rung.context)"
                                />
                                <!-- The way back, beside the state it undoes: remove a taken model, or delete a download. Its place is kept
                                     on a rung with nothing to give back, so the columns of costs stand at one x down the list. -->
                                <span v-if="!discardable(rung.model)" :class="ui.iconButton(`invisible`)" aria-hidden="true"><Icon name="trash" class="text-sm" /></span>
                                <button
                                    v-else
                                    type="button"
                                    :class="ui.iconButton()"
                                    :aria-label="discardWords(rung.model)"
                                    v-tooltip.top="discardWords(rung.model)"
                                    :disabled="busy !== undefined || discarding.busy.value"
                                    :data-local-model-discard="rung.key"
                                    @click="ask(rung.model)"
                                >
                                    <Icon :name="discarding.busy.value && discarding.operation.value?.tag === rung.model ? `spinner` : `trash`" :spin="discarding.busy.value && discarding.operation.value?.tag === rung.model" class="text-sm" />
                                </button>
                            </div>
                        </template>
                        <!-- Only what needs a second look: what a chat would take, the daemon's own words, where to use it, a download running. -->
                        <template v-if="hasBelow(rung)" #below>
                            <div class="flex flex-col items-start gap-1.5">
                                <p v-if="rung.warn" class="flex items-start gap-1.5 text-2xs text-warning">
                                    <Icon name="exclamation-triangle" class="shrink-0 text-2xs" /><span>{{ rung.warn }}</span>
                                </p>
                                <!-- The add's own last line while it runs, in place of the entry's waiting word, which says less. -->
                                <p v-if="runFor(rung.model).note" class="flex items-start gap-1.5 text-2xs text-subtle">
                                    <Icon name="spinner" spin class="shrink-0 text-2xs" /><span class="min-w-0">{{ runFor(rung.model).note }}</span>
                                </p>
                                <p v-if="runFor(rung.model).failure" class="flex items-start gap-1.5 text-2xs text-danger">
                                    <Icon name="exclamation-circle" class="shrink-0 text-2xs" /><span class="min-w-0">{{ runFor(rung.model).failure }}</span>
                                </p>
                                <!-- The daemon's own words, on a line of their own, with the place its advice points at. -->
                                <p
                                    v-if="rung.detail && !(rung.detail.tone === `muted` && runFor(rung.model).note)"
                                    class="flex items-start gap-1.5 text-2xs"
                                    :class="DETAIL_TONE[rung.detail.tone]"
                                >
                                    <Icon
                                        :name="DETAIL_ICON[rung.detail.tone]"
                                        :spin="rung.detail.tone === `muted`"
                                        class="shrink-0 text-2xs"
                                    />
                                    <span class="min-w-0"
                                        >{{ rung.detail.text }}
                                        <RouterLink
                                            v-if="rung.detail.tone !== `muted`"
                                            :to="here(page.capabilities(`localmodel`))"
                                            :class="ui.textButton({ size: `xs` }, `ml-1`)"
                                            >{{ t(`connect.localModelLane.openSettings`) }}<Icon name="arrow-right" class="text-2xs"
                                        /></RouterLink>
                                    </span>
                                </p>
                                <!-- Served and helper-only: where it earns its keep is a settings list, not a chat, so that is where this points. -->
                                <RouterLink
                                    v-if="rung.quickJobs && rung.installed?.status.state === `active`"
                                    :to="here(page.sandboxSettings(`agent`, { hash: `models` }))"
                                    :class="ui.textButton({ size: `xs` })"
                                >
                                    {{ t(`connect.localModelLane.useForQuickJobs`) }}<Icon name="arrow-right" class="text-2xs" />
                                </RouterLink>

                                <!-- A prefetch still running (an older editor started it on a first visit) is said as a fact, with its
                                     own stop, never as a silent transfer. Gone once the rung is taken: the entry's own status reports the same bytes from then on. -->
                                <p
                                    v-if="!rung.installed && fit.prefetch.state === `downloading` && fit.prefetch.model === rung.model"
                                    class="flex items-center gap-1.5 text-2xs text-subtle"
                                >
                                    <Icon name="spinner" spin />
                                    <span class="min-w-0">{{
                                        fit.prefetch.totalBytes > 0
                                            ? t(`connect.localModelLane.gettingReady`, {
                                                  received: gb(fit.prefetch.receivedBytes),
                                                  total: gb(fit.prefetch.totalBytes),
                                              })
                                            : t(`connect.localModelLane.gettingReadyPlain`)
                                    }}</span>
                                    <!-- Leaves the part file: stopping is declining to wait, not throwing away what has arrived. -->
                                    <button
                                        type="button"
                                        :class="ui.textButton({ tone: `quiet`, size: `xs` }, `shrink-0`)"
                                        @click="emit(`stopPrefetch`)"
                                    >
                                        {{ t(`connect.localModelLane.stop`) }}
                                    </button>
                                </p>
                            </div>
                        </template>
                    </Row>

                    <!-- The add's last log line, or why it failed: only while there is one, never an empty row. -->
                    <RowNote v-if="unplaced.note || unplaced.failure || unplaced.discardFailure" variant="block">
                        <p v-if="unplaced.note" class="text-2xs text-subtle">{{ unplaced.note }}</p>
                        <p v-if="unplaced.failure" class="text-2xs text-danger">{{ unplaced.failure }}</p>
                        <p v-if="unplaced.discardFailure" class="text-2xs text-danger">{{ unplaced.discardFailure }}</p>
                    </RowNote>
                </div>
            </template>
        </Await>

        <ConfirmDialog
            :open="askWords !== undefined"
            :header="askWords?.header ?? ``"
            :description="askWords?.body"
            :confirm-label="askWords?.confirm ?? ``"
            confirm-icon="trash"
            destructive
            @cancel="asked = undefined"
            @confirm="discard"
        />
    </div>
</template>
