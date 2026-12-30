<script setup lang="ts">
import { modelPinKey } from "@intentic/sandbox-contract/models/model-pins";
import { CloudVoiceProviderSchema, type VoiceSettings, VoiceSettingsSchema } from "@intentic/sandbox-contract/schemas/voice";
import { Notice, Row, RowGroup, RowNote, ToggleSwitch, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, useId, watchEffect } from "vue";
import { rpcQuery } from "../../../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { useSandboxQuery } from "../../../../client/sandbox/useSandboxQuery";
import { SPEECH_VOICES } from "../../../../lib/queryKeys";
import { queryClient } from "../../../../lib/queryPersistence";
import { demandCatalog, endpointProviders, otherModels, providerDisplayLabel } from "../../../../models/providers/providerCatalog";
import { useSandboxSettings } from "../../../../models/sandbox/useSandboxSettings";
import {
    connectionsMaking,
    PROVIDER_NAMES,
    speakerValue,
    speedChoices,
    withCloudField,
    withConnectedVoice,
    withDictation,
    withSpeaker,
} from "./agentVoice";
import VoiceRow from "./VoiceRow.vue";
import DetailSwitch from "../../../../parts/sandbox/DetailSwitch.vue";
import { useDetailLevel } from "../../../../parts/sandbox/detailLevel";
import HintLanes from "../../../../components/hint/HintLanes.vue";

// How the agent's replies are spoken (SandboxSettings.voice, schemas/voice.ts): whether a hands-free turn is answered
// out loud, which voice speaks each language, and a speech provider of the owner's own. The daemon reads these on every
// utterance (speech/voice/voice.ts), so a change is heard on the next sentence; the choices themselves come from
// GET /speech/voices, which says what this sandbox can speak with and whether the provider's key resolves. A role may have
// voices of its own over these, beside the name it answers to (roles/speaks/RoleByVoice.vue).

const t = useT();
// Simple is what hands-free needs: whether it answers out loud, how fast and in which voice.
// Advanced adds talking over it and speech away from this sandbox, which Simple still shows once any is set, so a
// provider speaking for every language, or hearing what is dictated, is never hidden by the simpler view.
const level = useDetailLevel(`voice`, [`agent-speech-provider`]);
const advanced = computed(() => level.value === `advanced`);

const { settings, save, refusal } = useSandboxSettings();
const voice = computed((): VoiceSettings => settings.value?.voice ?? VoiceSettingsSchema.parse({}));
const ready = computed(() => settings.value !== undefined);

const { query: voicesRead } = useSandboxQuery({
    queryKey: SPEECH_VOICES.of(),
    queryFn: () => sandboxRpc.speech.voices(),
});
const view = computed(() => voicesRead.data.value);
const refreshVoices = (): void => void queryClient.invalidateQueries({ queryKey: SPEECH_VOICES.of() });

// The voice settings travel as one object, so every control writes the whole of it back. Through the settings'
// own save rather than `patch`, for the one thing patch cannot say: when the write has landed, which is when the
// voices read can tell whether the provider's key resolves.
const saveVoice = (next: VoiceSettings): void => {
    if (settings.value === undefined || next === voice.value) {
        return;
    }
    save.mutate({ voice: next }, { onSettled: refreshVoices });
};

const selectValue = (event: Event): string | undefined => (event.target instanceof HTMLSelectElement ? event.target.value : undefined);

const setSpeed = (event: Event): void => {
    const speed = Number(selectValue(event));
    if (Number.isFinite(speed) && speed >= 0.5 && speed <= 2) {
        saveVoice({ ...voice.value, speed });
    }
};
const speeds = computed(() => speedChoices(voice.value.speed));

// ---- speech away from this sandbox ----

// What a connection serves is on its list, which this page may be the first to read.
watchEffect(() => {
    for (const { id } of endpointProviders.value) {
        demandCatalog(id);
    }
});
const cloud = computed(() => voice.value.cloud);
const connection = computed(() => voice.value.connection);
const dictation = computed(() => voice.value.dictation);
const away = computed(() => cloud.value !== undefined || connection.value !== undefined || dictation.value !== undefined);

const connections = computed(() => endpointProviders.value.map(({ id }) => ({ id, label: providerDisplayLabel(id) })));
const speaking = computed(() => connectionsMaking(`speech`, connections.value, otherModels.value, connection.value));
const hearing = computed(() => connectionsMaking(`transcription`, connections.value, otherModels.value, dictation.value));
const services = CloudVoiceProviderSchema.options.map((provider) => ({ value: provider, label: PROVIDER_NAMES[provider] }));

const setSpeaker = (event: Event): void => {
    const chosen = selectValue(event);
    if (chosen !== undefined) {
        saveVoice(withSpeaker(voice.value, chosen));
    }
};
const setDictation = (event: Event): void => {
    const chosen = selectValue(event);
    if (chosen !== undefined) {
        saveVoice(withDictation(voice.value, chosen));
    }
};

// What the daemon found of the connection the settings name; a read from before a change speaks for the old one.
const connectionRead = computed(() => {
    const read = view.value?.connection;
    const set = connection.value;
    return read === undefined || set === undefined || modelPinKey(read) !== modelPinKey(set) ? undefined : read;
});
const dictationRead = computed(() => {
    const read = view.value?.dictation;
    const set = dictation.value;
    return read === undefined || set === undefined || modelPinKey(read) !== modelPinKey(set) ? undefined : read;
});
const connectedVoiceList = useId();
const commitConnectedVoice = (event: Event): void => {
    if (event.target instanceof HTMLInputElement) {
        saveVoice(withConnectedVoice(voice.value, event.target.value));
    }
};
// Who the words go to, by the name the select showed.
const speakerName = computed(() =>
    connection.value !== undefined ? providerDisplayLabel(connection.value.provider) : cloud.value === undefined ? undefined : PROVIDER_NAMES[cloud.value.provider],
);

// ---- a service asked with a key of its own ----

// Written when the field is left, not per keystroke; the field is put back to what was kept, so an emptied secret name
// shows the one still in force.
const commitCloud =
    (field: `secret` | `model` | `voice`) =>
    (event: Event): void => {
        const input = event.target;
        if (!(input instanceof HTMLInputElement)) {
            return;
        }
        const next = withCloudField(voice.value, field, input.value);
        input.value = next.cloud?.[field] ?? ``;
        saveVoice(next);
    };
const commitSecret = commitCloud(`secret`);
const commitModel = commitCloud(`model`);
const commitCloudVoice = commitCloud(`voice`);

// The names the Secrets page lists that hold a value someone set, offered as the field is typed in; read only while a
// provider is connected, since the inventory is a fan-out over every store.
const { query: inventoryRead } = useSandboxQuery({ ...rpcQuery(`secrets.inventory`), enabled: computed(() => cloud.value !== undefined) });
const secretNames = computed(() =>
    (inventoryRead.data.value?.entries ?? [])
        .filter((entry) => entry.kind === `env` && entry.status !== `missing`)
        .map((entry) => entry.key)
        .toSorted(),
);
const secretList = useId();

// Said only once the voices read speaks for the provider the settings name; a read from before the change would
// answer for the old one.
const keyFound = computed(() => {
    const read = view.value?.cloud;
    return read === undefined || read.provider !== cloud.value?.provider ? undefined : read.ready;
});
</script>

<template>
    <!-- Its sections stacked here at the page's rhythm, so whatever mounts it cannot leave two headers touching. -->
    <div class="flex flex-col gap-6">
        <RowGroup data-setting="agent-voice" :label="t(`sandbox.agentVoice.group`)">
            <template #actions><DetailSwitch v-model="level" :label="t(`sandbox.agentVoice.group`)" /></template>
            <Row icon="volume-up" :title="t(`sandbox.agentVoice.replies`)">
                <template #control>
                    <ToggleSwitch
                        :model-value="voice.replies"
                        :disabled="!ready"
                        :aria-label="t(`sandbox.agentVoice.replies`)"
                        @update:model-value="(value: boolean) => saveVoice({ ...voice, replies: value })"
                    />
                </template>
            </Row>

            <!-- Off by default: a laptop's speakers without echo cancellation feed its own voice back as the person's. -->
            <Row v-if="advanced" icon="microphone" :title="t(`sandbox.agentVoice.interrupt`)">
                <template #hint>
                    <HintLanes
                        :title="t(`sandbox.agentVoice.interruptHint.title`)"
                        :lanes="[
                            {
                                name: t(`sandbox.agentVoice.interruptHint.headphones`),
                                steps: [
                                    { icon: `microphone`, text: t(`sandbox.agentVoice.interruptHint.hearsYou`) },
                                    { icon: `stop`, text: t(`sandbox.agentVoice.interruptHint.stops`), tone: `good` },
                                ],
                            },
                            {
                                name: t(`sandbox.agentVoice.interruptHint.speakers`),
                                steps: [
                                    { icon: `volume-up`, text: t(`sandbox.agentVoice.interruptHint.hearsItself`) },
                                    { icon: `stop`, text: t(`sandbox.agentVoice.interruptHint.cutsOut`), tone: `faded` },
                                ],
                            },
                        ]"
                    />
                </template>
                <template #control>
                    <ToggleSwitch
                        :model-value="voice.interrupt"
                        :disabled="!ready"
                        :aria-label="t(`sandbox.agentVoice.interrupt`)"
                        @update:model-value="(value: boolean) => saveVoice({ ...voice, interrupt: value })"
                    />
                </template>
            </Row>

            <Row icon="sliders-h" :title="t(`sandbox.agentVoice.speed`)">
                <template #control>
                    <select
                        class="ui-field-box ui-field-sm w-24"
                        :aria-label="t(`sandbox.agentVoice.speed`)"
                        :value="String(voice.speed)"
                        :disabled="!ready"
                        @change="setSpeed"
                    >
                        <option v-for="speed in speeds" :key="speed.value" :value="speed.value">{{ speed.label }}</option>
                    </select>
                </template>
            </Row>

            <VoiceRow :speaking="voice" :disabled="!ready" @pick="(voices) => saveVoice({ ...voice, voices })" />
            <RowNote v-if="view?.provisioned === false" icon="exclamation-triangle" tone="warning">{{
                t(`sandbox.agentVoice.unprovisioned`)
            }}</RowNote>
            <RowNote v-if="refusal !== undefined" variant="block"><Notice :of="refusal" /></RowNote>
        </RowGroup>

        <!-- Speech off this sandbox: a model on one of its connections, or a service with a key of its own. -->
        <RowGroup v-if="advanced || away" data-setting="agent-speech-provider" :label="t(`sandbox.agentVoice.providerGroup`)">
            <Row icon="volume-up" :title="t(`sandbox.agentVoice.provider`)">
                <template #control>
                    <select
                        class="ui-field-box ui-field-sm w-60"
                        :aria-label="t(`sandbox.agentVoice.provider`)"
                        :value="speakerValue(voice)"
                        :disabled="!ready"
                        @change="setSpeaker"
                    >
                        <option value="">{{ t(`sandbox.agentVoice.thisSandbox`) }}</option>
                        <optgroup v-for="group in speaking" :key="group.provider" :label="group.label">
                            <option v-for="model in group.models" :key="model.value" :value="model.value">{{ model.label }}</option>
                        </optgroup>
                        <optgroup :label="t(`sandbox.agentVoice.services`)">
                            <option v-for="service in services" :key="service.value" :value="service.value">{{ service.label }}</option>
                        </optgroup>
                    </select>
                </template>
            </Row>
            <template v-if="connection !== undefined">
                <RowNote v-if="connectionRead?.ready === false" icon="exclamation-triangle" tone="warning">{{
                    t(`sandbox.agentVoice.connectionGone`, { provider: speakerName ?? `` })
                }}</RowNote>
                <Row icon="waveform" :title="t(`sandbox.agentVoice.voice`)">
                    <template #control>
                        <input
                            type="text"
                            autocomplete="off"
                            spellcheck="false"
                            :list="connectedVoiceList"
                            :placeholder="connectionRead?.voices[0] ?? t(`sandbox.agentVoice.cloudVoicePlaceholder`)"
                            :aria-label="t(`sandbox.agentVoice.voice`)"
                            :class="ui.input({ size: `sm` }, `w-60`)"
                            :value="connection.voice"
                            :disabled="!ready"
                            @change="commitConnectedVoice"
                        />
                        <datalist :id="connectedVoiceList">
                            <option v-for="name in connectionRead?.voices ?? []" :key="name" :value="name" />
                        </datalist>
                    </template>
                </Row>
            </template>
            <template v-if="cloud !== undefined">
                <Row icon="key" :title="t(`sandbox.agentVoice.secret`)">
                    <template #control>
                        <input
                            type="text"
                            autocomplete="off"
                            spellcheck="false"
                            :list="secretList"
                            :aria-label="t(`sandbox.agentVoice.secret`)"
                            :class="ui.input({ size: `sm` }, `w-56 font-mono`)"
                            :value="cloud.secret"
                            :disabled="!ready"
                            @change="commitSecret"
                        />
                        <datalist :id="secretList">
                            <option v-for="name in secretNames" :key="name" :value="name" />
                        </datalist>
                    </template>
                </Row>
                <RowNote v-if="keyFound === true" icon="check-circle" tone="success">{{ t(`sandbox.agentVoice.keyFound`) }}</RowNote>
                <RowNote v-else-if="keyFound === false" icon="exclamation-triangle" tone="warning">{{ t(`sandbox.agentVoice.keyMissing`) }}</RowNote>
                <Row icon="cpu" :title="t(`sandbox.agentVoice.model`)">
                    <template #control>
                        <input
                            type="text"
                            autocomplete="off"
                            spellcheck="false"
                            :placeholder="t(`sandbox.agentVoice.modelPlaceholder`)"
                            :aria-label="t(`sandbox.agentVoice.model`)"
                            :class="ui.input({ size: `sm` }, `w-56 font-mono`)"
                            :value="cloud.model"
                            :disabled="!ready"
                            @change="commitModel"
                        />
                    </template>
                </Row>
                <Row icon="waveform" :title="t(`sandbox.agentVoice.cloudVoice`)">
                    <template #control>
                        <input
                            type="text"
                            autocomplete="off"
                            spellcheck="false"
                            :placeholder="t(`sandbox.agentVoice.cloudVoicePlaceholder`)"
                            :aria-label="t(`sandbox.agentVoice.cloudVoice`)"
                            :class="ui.input({ size: `sm` }, `w-56 font-mono`)"
                            :value="cloud.voice"
                            :disabled="!ready"
                            @change="commitCloudVoice"
                        />
                    </template>
                </Row>
            </template>
            <RowNote v-if="speakerName !== undefined" icon="info-circle">{{ t(`sandbox.agentVoice.sentTo`, { provider: speakerName }) }}</RowNote>

            <!-- Only where a connection can hear: with none, this sandbox's own model is the only answer. -->
            <Row v-if="hearing.length > 0" icon="microphone" :title="t(`sandbox.agentVoice.dictation`)">
                <template #hint>
                    <HintLanes
                        :title="t(`sandbox.agentVoice.dictationHint.title`)"
                        :lanes="[
                            {
                                steps: [
                                    { icon: `microphone`, text: t(`sandbox.agentVoice.dictationHint.names`) },
                                    { icon: `box`, text: t(`sandbox.agentVoice.thisSandbox`) },
                                ],
                            },
                            {
                                steps: [
                                    { icon: `align-left`, text: t(`sandbox.agentVoice.dictationHint.youSay`) },
                                    { icon: `sparkles`, text: t(`sandbox.agentVoice.dictationHint.picked`) },
                                ],
                            },
                        ]"
                    />
                </template>
                <template #control>
                    <select
                        class="ui-field-box ui-field-sm w-60"
                        :aria-label="t(`sandbox.agentVoice.dictation`)"
                        :value="dictation === undefined ? `` : modelPinKey(dictation)"
                        :disabled="!ready"
                        @change="setDictation"
                    >
                        <option value="">{{ t(`sandbox.agentVoice.thisSandbox`) }}</option>
                        <optgroup v-for="group in hearing" :key="group.provider" :label="group.label">
                            <option v-for="model in group.models" :key="model.value" :value="model.value">{{ model.label }}</option>
                        </optgroup>
                    </select>
                </template>
            </Row>
            <RowNote v-if="dictationRead?.state === `kept`" icon="shield" tone="warning">{{ t(`sandbox.agentVoice.dictationKept`) }}</RowNote>
            <RowNote v-else-if="dictationRead?.state === `gone`" icon="exclamation-triangle" tone="warning">{{
                t(`sandbox.agentVoice.connectionGone`, { provider: dictationRead.label })
            }}</RowNote>
            <RowNote v-else-if="dictationRead?.error !== undefined" icon="exclamation-triangle" tone="warning">{{
                t(`sandbox.agentVoice.dictationFailed`, { reason: dictationRead.error })
            }}</RowNote>
        </RowGroup>
    </div>
</template>
