<script setup lang="ts">
import { CAPABILITY_CATALOG, localModelGb } from "@intentic/capability-catalog";
import { useLoaded } from "@intentic/extension-api";
import { humanizeModelId } from "@intentic/sandbox-contract/models/model-label";
import type { LocalModelFitResponse } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { Await, Button, Icon, RowNote, SkeletonRows, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, ref, watch } from "vue";
import { RouterLink, useRouter } from "vue-router";
import HintLanes from "../../../components/hint/HintLanes.vue";
import { here, page } from "../../../lib/routes/links";
import { suggestName } from "../../../models/capabilities/tiles";
import { useCapabilities } from "../../../models/capabilities/useCapabilities";
import { usePageAdvanced } from "../../../parts/sandbox/pageDetail";
import { useOperation } from "../../../workbench/operations/operations";
import { LOCAL_ADD, readyEndpoint } from "./local/localModelWatch";
import { decidedJobs, entryRunning, type LaneRung, laneRungs, roomFor } from "./local/localRungs";
import { type DiscardAsk, MODEL_DISCARD } from "./local/modelDiscard";
import ModelDiscard from "./local/ModelDiscard.vue";
import ConnectionRow from "./rows/ConnectionRow.vue";
import RowMore from "./rows/RowMore.vue";

// WHAT THIS MACHINE CAN DO FOR FREE, the first rows of the Local models panel (LocalModelsPanel): a row a job, at most two of
// them, each the one model recommended for it here or the one the reader took (localRungs' `laneRungs`). Drawn as every
// provider's accounts are (rows/ConnectionRow.vue): the job's name, the model and its download under it, where it stands,
// then one press and a ⋯. What a row costs in memory is only said in Advanced, where the machine's memory is drawn
// (local/LocalStorage.vue): only a model that fits is offered, so the figure decides nothing for whoever presses.
//
// A row that has been taken reports instead of offering: the add writes a manifest entry in seconds and the model then
// downloads and loads for minutes, so the press that looks finished is the start of the wait, not the end of it.
//
// 2026-12-29: it was a memory meter, then rows of weights with a gauge, two sizes, a licence and three ticked jobs each,
// and the owner found it "bloated with information" and "far from simple" even in Simple.

const t = useT();
const router = useRouter();
const advanced = usePageAdvanced();

const { fit } = defineProps<{ fit: LocalModelFitResponse | undefined }>();
const emit = defineEmits<{
    /** A chat model just started serving: what a chat calls it, and its name. */
    ready: [provider: string, label: string];
    chat: [provider: string];
}>();
// Nothing is offered before the machine has answered: until its measurement is in, the lane waits.
const measured = useLoaded(() => ({ data: fit, error: undefined, fetching: fit === undefined, wanted: true }));

const { capabilities, add } = useCapabilities();
const card = CAPABILITY_CATALOG.find((entry) => entry.id === `localmodel`)!;
const installedFor = (model: string): CapabilitySummary | undefined => entryRunning(capabilities.value ?? [], model);

const rungs = computed(() => (fit === undefined ? { coding: [], decisions: [] } : laneRungs(fit, installedFor)));
// Two models taken for one job are told apart by their own names.
const titleOf = (rung: LaneRung): string => (rungs.value[rung.key].length > 1 ? rung.label : rung.job);
const labelOf = (model: string): string =>
    fit?.options.find((option) => option.model === model)?.label ?? fit?.decisions?.find((option) => option.model === model)?.label ?? humanizeModelId(model);

// Kept in the operations ledger rather than here: the add writes the entry and starts the server whether or not this panel
// stays open, and coming back mid-add has to show it under way rather than offer a row whose second press would write a
// second entry. One at a time, since the machine holds one server slot; the run's tag is the model it adds, and its value
// that model once the add returned.
const adding = useOperation(LOCAL_ADD());
const discarding = useOperation<void>(MODEL_DISCARD);
const busy = computed(() => adding.busy.value || discarding.busy.value);
const startingNow = (model: string): boolean => adding.busy.value && adding.operation.value?.tag === model;
// Why the last press on a row came to nothing, in the daemon's own words.
const refusalFor = (model: string): string | undefined => {
    const failure =
        adding.operation.value?.tag === model
            ? adding.failure.value
            : discarding.operation.value?.tag === model
              ? discarding.failure.value
              : undefined;
    return failure?.detail ?? failure?.title;
};

// Only the hand-off to the chat button belongs to this panel. The session follows the start even with no panel.
watch(readyEndpoint, (provider) => {
    if (provider !== undefined) {
        const entry = (capabilities.value ?? []).find(({ id }) => provider === `endpoint/${id}`);
        emit(`ready`, provider, labelOf(String(entry?.config[`model`] ?? provider)));
    }
});

// A model already taken is started again under its own entry, as it was set up; a new one is filed under a name of its own.
const start = async ({ model, label, context, chats, installed }: LaneRung): Promise<void> => {
    if (busy.value) {
        return;
    }
    const id = installed?.id ?? suggestName(card, (capabilities.value ?? []).filter((entry) => entry.kind === `localmodel`), label);
    const config = (installed?.config as Record<string, string> | undefined) ?? (context === `` ? { model } : { model, context });
    await adding.run({
        // The follower puts this away when the server finishes loading.
        keep: true,
        what: t(`connect.localModelLane.starting`, { label }),
        tag: model,
        done: () => t(`connect.localModelLane.loading`, { label }),
        failed: t(`connect.localModelLane.couldntStart`, { label }),
        task: async () => {
            await add({ id, kind: `localmodel`, config });
            return { model, label, chat: chats };
        },
    });
};

interface Standing {
    readonly state: `connected` | `blocked` | `missing` | `unknown`;
    readonly status?: string;
    readonly busy?: boolean;
    readonly tone?: `warning` | `success`;
}
const standingOf = ({ model, stage }: LaneRung): Standing => {
    if (startingNow(model)) {
        return { state: `unknown`, status: t(`ui.status.starting`), busy: true };
    }
    switch (stage.kind) {
        case `ready`:
            return { state: `connected`, status: t(`connect.localModelLane.ready`), tone: `success` };
        case `asleep`:
            return { state: `connected`, status: t(`connect.localModelLane.asleep`) };
        case `coming`:
            return {
                state: `unknown`,
                status: stage.percent === undefined ? t(`ui.status.starting`) : t(`connect.localModelLane.downloading`, { percent: stage.percent }),
                busy: true,
            };
        case `failed`:
            return { state: `blocked`, status: stage.stopped ? t(`connect.localModelLane.statusStopped`) : t(`connect.localModelLane.statusFailed`), tone: `warning` };
        case `offered`:
            return { state: `missing` };
    }
};
const presses = ({ model, stage }: LaneRung): boolean => !startingNow(model) && (stage.kind === `offered` || stage.kind === `failed`);
// What the press does first: bring gigabytes here, or start what is on this machine already.
const pressWord = ({ stage, held }: LaneRung): string =>
    stage.kind === `failed` ? t(`ui.action.tryAgain`) : held ? t(`ui.action.start`) : t(`ui.action.download`);
const whyOf = ({ model, stage }: LaneRung): string | undefined => (startingNow(model) ? undefined : (refusalFor(model) ?? (stage.kind === `failed` ? stage.why : undefined)));

// Which model does it; then what the press downloads, for as long as it is a press. A line too long for a phone breaks
// between facts, never inside a model's name.
const factsOf = ({ label, installed, size, speed }: LaneRung): string =>
    (installed === undefined ? [label, size] : advanced.value && speed !== undefined ? [label, speed] : [label])
        .map((fact) => fact.replaceAll(` `, `\u00A0`))
        .join(` · `);

const asked = ref<DiscardAsk>();
const moreOf = (rung: LaneRung): MenuItem[] => {
    const { installed, model, label, size, stage, held } = rung;
    const items: MenuItem[] = [];
    if (installed !== undefined && rung.chats && (stage.kind === `ready` || stage.kind === `asleep`)) {
        items.push({ label: t(`connect.connect.startChatting`), icon: `comments`, command: () => emit(`chat`, `endpoint/${installed.id}`) });
    }
    if (installed !== undefined) {
        items.push({ label: t(`connect.localModelLane.openSettings`), icon: `sliders-h`, command: () => void router.push(here(page.capabilities(`localmodel`))) });
    }
    if (installed !== undefined || held) {
        items.push({
            label: installed === undefined ? t(`connect.localModelLane.deleteDownload`) : t(`connect.localModelLane.remove`),
            icon: `trash`,
            danger: true,
            disabled: busy.value,
            command: () => (asked.value = { model, label, size, entry: installed }),
        });
    }
    return items;
};
</script>

<template>
    <div>
        <!-- A skeleton beats an offer we would have to take back: the lane as this machine last drew it, once it has been seen. -->
        <Await :of="measured" imprint="connect.local-model" :label="t(`connect.localModelLane.measuring`)">
            <template #fallback><SkeletonRows :rows="2" description control /></template>
            <template #default="{ data: ready }">
                <!-- Its parts divided as the rows of the card it sits in. -->
                <div class="divide-y divide-line-subtle">
                    <!-- llama-server is baked into the standard image, so this is the dev-run and core-image case, not the usual one. -->
                    <RowNote v-if="!ready.serverReady" icon="box" tone="warning">
                        {{ t(`connect.localModelLane.needsRebuild`) }}
                        <RouterLink :to="here(page.sandboxSettings(`environment`))" :class="ui.textButton({ size: `xs` }, `ml-1`)">{{ t(`sandbox.words.environment`) }}</RouterLink>
                    </RowNote>
                    <template v-else>
                        <ConnectionRow v-if="rungs.coding.length === 0" density="compact" icon="comments" state="missing" :title="t(`connect.localModelLane.chats`)" data-local-no-coding>
                            <template #facts>
                                {{ t(`connect.localModelLane.noRoom`, { free: localModelGb(roomFor(ready) ?? ready.memoryBytes) }) }}
                            </template>
                        </ConnectionRow>

                        <ConnectionRow
                            v-for="rung in [...rungs.coding, ...rungs.decisions]"
                            :key="rung.model"
                            density="compact"
                            :icon="rung.icon"
                            :title="titleOf(rung)"
                            :state="standingOf(rung).state"
                            :status="standingOf(rung).status"
                            :status-busy="standingOf(rung).busy"
                            :tone="standingOf(rung).tone"
                            :data-local-model="rung.key"
                            indent
                        >
                            <!-- What a model that writes no text is for, which its name alone cannot say. -->
                            <template v-if="rung.key === `decisions`" #hint>
                                <HintLanes :title="t(`connect.localModelLane.decisionsHint`)" :lanes="[{ apart: true, steps: decidedJobs() }]" />
                            </template>
                            <!-- The terms a download comes under stand where it is offered. -->
                            <template #facts>
                                {{ factsOf(rung) }}
                                <template v-if="rung.installed === undefined && rung.licence">
                                    · <a :href="rung.licence.url" target="_blank" rel="noopener" class="hover:text-content hover:underline">{{ rung.licence.words }}</a>
                                </template>
                            </template>
                            <template #control>
                                <Button
                                    v-if="presses(rung)"
                                    :tier="rung.stage.kind === `failed` ? `accent` : `boring`"
                                    size="small"
                                    :label="pressWord(rung)"
                                    :aria-label="`${pressWord(rung)}: ${rung.label}`"
                                    :disabled="busy"
                                    :data-local-model-start="rung.key"
                                    @click="start(rung)"
                                />
                                <RowMore
                                    v-if="moreOf(rung).length > 0"
                                    :items="moreOf(rung)"
                                    :name="rung.label"
                                    :busy="discarding.busy.value && discarding.operation.value?.tag === rung.model"
                                />
                            </template>
                            <!-- Only what needs a second look: why it did not start, or what a model set up too small is good for. -->
                            <template v-if="whyOf(rung) || (rung.installed && rung.tooSmall)" #below>
                                <p v-if="whyOf(rung)" class="px-[calc(0.25rem+1px)] text-2xs text-content">{{ whyOf(rung) }}</p>
                                <p v-if="rung.installed && rung.tooSmall" class="px-[calc(0.25rem+1px)] text-2xs text-muted">
                                    {{ rung.tooSmall }}
                                    <!-- Served and helper-only: where it earns its keep is a settings list, not a chat, so that is where this points. -->
                                    <RouterLink
                                        v-if="rung.stage.kind === `ready` || rung.stage.kind === `asleep`"
                                        :to="here(page.sandboxSettings(`agent`, { hash: `models` }))"
                                        :class="ui.textButton({ size: `xs` }, `ml-1`)"
                                        >{{ t(`connect.localModelLane.useForQuickJobs`) }}<Icon name="arrow-right" class="text-2xs"
                                    /></RouterLink>
                                </p>
                            </template>
                        </ConnectionRow>
                    </template>
                </div>
            </template>
        </Await>

        <ModelDiscard v-model="asked" />
    </div>
</template>
