<!-- A COMPUTER'S SOUND, AS THIS SANDBOX MAY HEAR IT (2026-12-01): every source the sandbox lists for it (what its default
     output plays and its default microphone, then each output and microphone by name with the default marked, and each
     program playing sound, where its agent names them), granted or not, the ones being heard now marked
     live from the sandbox's watch, with each session's Stop for anyone here and a Listen for the owner and maintainers.
     Whether the sandbox may hear a source is the computer's card's to say (hearOutput, hearMic), beside its other
     permissions, and is not repeated here as switches: a source whose switch is off says which, and links to that card. -->
<script setup lang="ts">
import { Button, Icon, Row, RowNote, useDevice } from "@intentic/ui";
import { errorMessage } from "@intentic/base/errors";
import { useT } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import { RouterLink } from "vue-router";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { useTier } from "../../../../client/sandbox/useTier";
import { useCapabilities } from "../../../../models/capabilities/useCapabilities";
import { useAudioSources } from "../../../../models/sandbox/audio/audioSources";
import { sessionsByRef, sourceIcon, sourcesOf } from "../../../../models/sandbox/audio/hearing";
import { useListening } from "../../../../models/sandbox/audio/listeningWatch";
import type { MachineRow } from "../../../../models/sandbox/devices/deviceRows";
import { useSessionStop } from "../../audio/sessionStop";
import { machineCard, machineCardForm, machineNames } from "../machineEnvironments";
import { phoneSound } from "../mobile/phoneLines";
import PartGroup from "../PartGroup.vue";
import SoundExplainer from "./SoundExplainer.vue";
import SoundSourceRow from "./SoundSourceRow.vue";

const { machine } = defineProps<{ machine: MachineRow }>();

const t = useT();
const { canShip, isGuest } = useTier();

const names = computed(() => machineNames(machine));
const served = computed(() => !isGuest.value && supportsRoute(`audio.sources`) && names.value.size > 0);
const query = useAudioSources(served);
const sources = computed(() => sourcesOf(query.data.value?.sources ?? [], names.value));

const frame = useListening();
const sessions = computed(() => sessionsByRef(frame.value));
// Programs here reading a source raw, besides the session on it.
const readersOf = (ref: string): number => {
    const live = frame.value?.live.find((entry) => entry.ref === ref)?.readers ?? 0;
    return Math.max(0, live - (sessions.value.has(ref) ? 1 : 0));
};

// The computer's card form, where its hearing switches live: a maintainer's link only, since below that the form is
// read-only and each source already says what is off.
const card = computed(() => (canShip.value ? machineCardForm(machine) : undefined));

// Read again when a session starts or stops (the watch's frame) or a hearing switch flips on the card, rather than at
// the next slow read.
const { capabilities } = useCapabilities();
const switches = computed(() => {
    const config = capabilities.value.find((entry) => entry.id === machineCard(machine))?.config;
    return `${String(config?.[`hearOutput`])}/${String(config?.[`hearMic`])}`;
});
watch([frame, switches], () => {
    if (served.value && !query.isFetching.value) {
        void query.refetch();
    }
});

const { stopping, failure, stop } = useSessionStop();
const stoppingOn = (ref: string): boolean => {
    const session = sessions.value.get(ref);
    return session !== undefined && stopping.value.has(session.id);
};
const title = computed(() => t(`sandbox.deviceSound.title`));

// A phone lists what can be heard, what is heard now first, and says each kind it may not hear once: a computer with four
// microphones said the same sentence about its card four times.
const { mobile } = useDevice();
const phone = computed(() => (mobile.value ? phoneSound(sources.value, (ref) => sessions.value.has(ref) || readersOf(ref) > 0) : undefined));
const listed = computed(() => phone.value?.shown ?? sources.value);
const kindWord = (kind: (typeof sources.value)[number][`kind`]): string => t(kind === `mic` ? `sandbox.listening.mic` : `sandbox.listening.output`);
</script>

<template>
    <PartGroup v-if="served" :label="title" :machine="machine.label">
        <template #info>
            <SoundExplainer :label="t(`sandbox.dataProtection.about`, { name: title })" />
        </template>
        <template v-if="card" #actions>
            <Button :as="RouterLink" :to="card" size="small" tier="quiet" :label="t(`sandbox.deviceSound.permissions`)">
                <template #icon><Icon name="arrow-up-right" /></template>
            </Button>
        </template>
        <RowNote v-if="failure" tone="danger">{{ failure }}</RowNote>
        <RowNote v-if="query.error.value" tone="danger">{{ errorMessage(query.error.value) }}</RowNote>
        <RowNote v-else-if="query.data.value === undefined">{{ t(`sandbox.deviceSound.checking`) }}</RowNote>
        <RowNote v-else-if="sources.length === 0" variant="empty">{{ t(`sandbox.deviceSound.empty`) }}</RowNote>
        <SoundSourceRow
            v-for="source in listed"
            :key="source.ref"
            :source="source"
            :session="sessions.get(source.ref)"
            :readers="readersOf(source.ref)"
            :card="card"
            :machine-key="machine.key"
            :stopping="stoppingOn(source.ref)"
            @stop="stop"
        />
        <Row v-for="kind in phone?.off ?? []" :key="kind" :icon="sourceIcon(kind)" :title="kindWord(kind)">
            <template v-if="card" #control>
                <Button :as="RouterLink" :to="card" size="small" tier="quiet" :label="t(`sandbox.deviceSound.turnOn`)">
                    <template #icon><Icon name="arrow-up-right" /></template>
                </Button>
            </template>
            <template v-else #meta><span class="first-letter:uppercase">{{ t(`sandbox.deviceRows.offShort`) }}</span></template>
        </Row>
    </PartGroup>
</template>
