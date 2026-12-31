<script setup lang="ts">
import type { SpeechModelInfo } from "@intentic/sandbox-contract/schemas/speech";
import { Await, ConfirmDialog, formatBytes, SkeletonRows } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import { rpcQuery } from "../../../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../../../client/sandbox/useSandboxQuery";
import { useTier } from "../../../../client/sandbox/useTier";
import { rpcKey, SPEECH_VOICES } from "../../../../lib/queryKeys";
import { queryClient } from "../../../../lib/queryPersistence";
import { here, page } from "../../../../lib/routes/links";
import { useOperation } from "../../../../workbench/operations/operations";
import ConnectionRow from "../rows/ConnectionRow.vue";
import RowMore from "../rows/RowMore.vue";
import { speechModelLine, speechModelRemovable, speechModelStatus, USE_ICON } from "./speechModels";

// The models this sandbox hears and speaks with, as rows of the Local models panel's Advanced half (local/LocalStorage.vue).
// Each is fetched by whatever first needs it and set up nowhere, so a row says where the download stands and gives it back;
// which voice speaks, and whether a connection does the hearing or the speaking instead, is chosen in Agent ▸ Tools ▸ Voices and Speech providers.

const t = useT();
const router = useRouter();
const { canShip } = useTier();

const { query, loaded } = useSandboxQuery({ ...rpcQuery(`speech.models`), enabled: computed(() => supportsRoute(`speech.models`)) });
// Nothing is listed on a machine with no speech runtime: there is nothing to draw then.
const shown = computed(() => supportsRoute(`speech.models`) && query.data.value?.models.length !== 0);

const voiceSettings = computed(() => here(page.sandboxSettings(`agent`, { query: { section: `tools` }, hash: `setting-agent-voices` })));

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

const moreOf = (model: SpeechModelInfo): MenuItem[] => [
    ...(canShip.value ? [{ label: t(`connect.speechModels.settings`), icon: `sliders-h`, command: () => void router.push(voiceSettings.value) }] : []),
    ...(speechModelRemovable(model)
        ? [{ label: t(`connect.localModelLane.deleteDownload`), icon: `trash`, danger: true, disabled: removing.busy.value, command: () => (asked.value = model) }]
        : []),
];
</script>

<template>
    <div v-if="shown">
        <Await :of="loaded" imprint="connect.speech-models">
            <template #fallback>
                <SkeletonRows :rows="2" description control />
            </template>
            <template #default="{ data }">
                <div class="divide-y divide-line-subtle">
                    <!-- Drawn inside LocalStorage's <RowGroup>, which this template cannot see: its tier, said here. -->
                    <ConnectionRow
                        v-for="model in data.models"
                        :key="model.id"
                        density="compact"
                        :icon="USE_ICON[model.use]"
                        :state="model.state === `absent` ? `missing` : `connected`"
                        :title="model.name"
                        v-bind="speechModelStatus(model)"
                        :data-speech-model="model.id"
                        indent
                    >
                        <template #facts>{{ speechModelLine(model) }}</template>
                        <template #control>
                            <RowMore v-if="moreOf(model).length > 0" :items="moreOf(model)" :name="model.name" :busy="removingModel(model)" />
                        </template>
                        <template v-if="problem(model)" #below>
                            <p class="px-[calc(0.25rem+1px)] text-2xs text-danger">{{ problem(model) }}</p>
                        </template>
                    </ConnectionRow>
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
    </div>
</template>
