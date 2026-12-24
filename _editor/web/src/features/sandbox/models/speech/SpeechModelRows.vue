<script setup lang="ts">
import type { SpeechModelInfo } from "@intentic/sandbox-contract/schemas/speech";
import { Await, basePx, ConfirmDialog, formatBytes, Icon, Row, RowGroup, SkeletonRows, StatusBadge, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import { rpcQuery } from "../../../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../../../client/sandbox/useSandboxQuery";
import { useTier } from "../../../../client/sandbox/useTier";
import { rpcKey, SPEECH_VOICES } from "../../../../lib/queryKeys";
import { queryClient } from "../../../../lib/queryPersistence";
import { here, page } from "../../../../lib/routes/links";
import { useOperation } from "../../../../workbench/operations/operations";
import { speechModelLine, speechModelRemovable, speechModelStatus, USE_ICON } from "./speechModels";

// The Voice group of the Local models panel: the models this sandbox hears and speaks with. Each is fetched by whatever
// first needs it and set up nowhere, so a row says where the download stands and gives it back; which voice speaks, and
// whether a connection does the hearing or the speaking instead, is chosen in Agent ▸ Tools ▸ Voice.

const t = useT();
const { canShip } = useTier();

const { query, loaded } = useSandboxQuery({ ...rpcQuery(`speech.models`), enabled: computed(() => supportsRoute(`speech.models`)) });
// Nothing is listed on a machine with no speech runtime: there is no group to draw then.
const shown = computed(() => supportsRoute(`speech.models`) && query.data.value?.models.length !== 0);

const voiceSettings = computed(() => here(page.sandboxSettings(`agent`, { query: { section: `tools` }, hash: `setting-agent-voice` })));

// Kept in the operations ledger like the lane's own removals, tagged by model, so a refusal is said under its row.
const removing = useOperation<void>(`models/speech/remove`);
const removingModel = (model: SpeechModelInfo): boolean => removing.busy.value && removing.operation.value?.tag === model.id;
const refusal = (model: SpeechModelInfo): string | undefined => {
    const failure = removing.operation.value?.tag === model.id ? removing.failure.value : undefined;
    return failure?.detail ?? failure?.title;
};
const problem = (model: SpeechModelInfo): string | undefined => refusal(model) ?? model.error;

const asked = ref<SpeechModelInfo>();
const remove = async (): Promise<void> => {
    const model = asked.value;
    asked.value = undefined;
    if (model === undefined || removing.busy.value) {
        return;
    }
    const label = model.name;
    await removing.run({
        what: t(`connect.localModelLane.removing`, { label }),
        tag: model.id,
        done: () => t(`connect.localModelLane.removed`, { label }),
        failed: t(`connect.localModelLane.couldntRemove`, { label }),
        task: async () => {
            queryClient.setQueryData(rpcKey(`speech.models`), await sandboxRpc.speech.removeModel({ model: model.id }));
            // The voice settings say which voices are here and which still download.
            void queryClient.invalidateQueries({ queryKey: SPEECH_VOICES.of() });
        },
    });
};
</script>

<template>
    <RowGroup v-if="shown" :label="t(`connect.speechModels.group`)" data-local-group="voice">
        <template v-if="canShip" #actions>
            <RouterLink :to="voiceSettings" :class="ui.textButton()">{{ t(`connect.speechModels.settings`) }}</RouterLink>
        </template>
        <Await :of="loaded" imprint="connect.speech-models">
            <template #fallback>
                <SkeletonRows :rows="2" description control />
            </template>
            <template #default="{ data }">
                <div class="divide-y divide-line-subtle">
                    <Row
                        v-for="model in data.models"
                        :key="model.id"
                        :data-speech-model="model.id"
                        indent
                    >
                        <!-- The mark in the dot column of the lists above it, and the name where every model's there starts (LocalModelLane). -->
                        <template #lead="{ mark }">
                            <span class="flex shrink-0 items-center justify-center text-muted" :style="{ width: basePx(mark) }"><Icon :name="USE_ICON[model.use]" /></span>
                        </template>
                        <template #title>
                            <span class="block min-w-0 truncate px-[calc(0.25rem+1px)]">{{ model.name }}</span>
                        </template>
                        <template #description>
                            <span class="block px-[calc(0.25rem+1px)]">{{ speechModelLine(model) }}</span>
                        </template>
                        <template #meta>
                            <span class="flex items-center gap-1 tabular-nums"><Icon v-if="model.state === `absent`" name="download" />{{ formatBytes(model.bytes) }}</span>
                        </template>
                        <template #control>
                            <div class="flex min-w-[6.5rem] items-center justify-end gap-1">
                                <StatusBadge
                                    v-if="speechModelStatus(model)"
                                    v-bind="speechModelStatus(model)!"
                                    :spin="model.state === `downloading`"
                                    size="xs"
                                />
                                <!-- Its place is kept on a row with nothing to give back, so the sizes stand at one x down the list. -->
                                <span v-if="!speechModelRemovable(model)" :class="ui.iconButton(`invisible`)" aria-hidden="true"><Icon name="trash" class="text-sm" /></span>
                                <button
                                    v-else
                                    type="button"
                                    :class="ui.iconButton()"
                                    :aria-label="t(`connect.localModelLane.removeModel`, { label: model.name })"
                                    v-tooltip.top="t(`connect.localModelLane.delete`)"
                                    :disabled="removing.busy.value"
                                    :data-speech-model-remove="model.id"
                                    @click="asked = model"
                                >
                                    <Icon :name="removingModel(model) ? `spinner` : `trash`" :spin="removingModel(model)" class="text-sm" />
                                </button>
                            </div>
                        </template>
                        <template v-if="problem(model)" #below>
                            <p class="flex items-start gap-1.5 text-2xs text-danger">
                                <Icon name="exclamation-circle" class="shrink-0 text-2xs" /><span class="min-w-0">{{ problem(model) }}</span>
                            </p>
                        </template>
                    </Row>
                </div>
            </template>
        </Await>

        <ConfirmDialog
            :open="asked !== undefined"
            :header="t(`connect.localModelLane.deleteHeader`, { label: asked?.name ?? `` })"
            :description="t(`connect.speechModels.deleteBody`, { size: formatBytes(asked?.bytes) })"
            :confirm-label="t(`connect.localModelLane.delete`)"
            confirm-icon="trash"
            destructive
            @cancel="asked = undefined"
            @confirm="remove"
        />
    </RowGroup>
</template>
