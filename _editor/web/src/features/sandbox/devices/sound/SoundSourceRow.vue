<!-- One source of a computer's sound, as the sandbox lists it (schemas/audio.ts AudioSource): what it is, and either why it
     cannot be heard (the card switch that is off, said in the sandbox's words, with the way to that card for those who can
     turn it on), or that it is being heard now, by a session (who started it, for how long, its Stop and its transcript)
     or by a program here. The owner and maintainers start a session on a source that can be heard. A source that follows
     the default output or microphone is titled so, with the device it follows now under it; one output or microphone by
     name is marked when it is the default (2026-12-02). -->
<script setup lang="ts">
import type { AudioSource, ListeningSession } from "@intentic/sandbox-contract/schemas/audio";
import { Button, Icon, Row, StatusBadge, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import { useTier } from "../../../../client/sandbox/useTier";
import { followsDefault, sourceIcon } from "../../../../models/sandbox/audio/hearing";
import { transcriptRoute } from "../../../../models/sandbox/devices/deviceLinks";
import SessionLine from "../../audio/SessionLine.vue";
import ListenStart from "./ListenStart.vue";

const {
    source,
    session,
    readers,
    card,
    machineKey,
    stopping = false,
} = defineProps<{
    source: AudioSource;
    /** The session running on it, if one is. */
    session: ListeningSession | undefined;
    /** How many programs here read it raw, besides any session. */
    readers: number;
    /** The computer's card form, for a source whose switch is off; undefined below a maintainer. */
    card: string | undefined;
    machineKey: string;
    /** Its session's Stop is on its way. */
    stopping?: boolean;
}>();
const emit = defineEmits<{ stop: [id: string] }>();

const t = useT();
const { canShip } = useTier();
const { mobile } = useDevice();
const heard = computed(() => session !== undefined || readers > 0);
const following = computed(() => followsDefault(source));
const title = computed(() => {
    if (!following.value) {
        return source.label;
    }
    return t(source.kind === `mic` ? `sandbox.deviceSound.defaultMic` : `sandbox.deviceSound.defaultOutput`);
});
const startable = computed(() => canShip.value && source.granted && source.available && session === undefined);

const starting = ref(false);
const listenButton = ref<{ $el?: unknown }>();
const anchor = computed(() => (listenButton.value?.$el instanceof HTMLElement ? listenButton.value.$el : undefined));
</script>

<template>
    <!-- On a phone Listen stays beside the name, and what runs has its light and its presses on a line under it. -->
    <Row :icon="sourceIcon(source.kind)" :controls="mobile && session ? `under` : undefined" :one-line="mobile">
        <template #title><span class="block" :class="mobile ? `truncate` : ``">{{ title }}</span></template>
        <template v-if="session || !source.available || readers > 0 || following" #description>
            <SessionLine v-if="session" :session="session" :brief="mobile" />
            <template v-else-if="!source.available">{{ source.reason }}</template>
            <template v-else-if="readers > 0">{{ t(`sandbox.listening.raw`, { count: readers }, readers) }}</template>
            <template v-else>{{ source.label }}</template>
        </template>
        <template v-if="heard || source.isDefault" #meta>
            <StatusBadge v-if="source.isDefault" variant="neutral" size="xs" :label="t(`sandbox.deviceSound.isDefault`)" class="shrink-0" />
            <!-- The on-air light: danger's own mark is a cross, which would read as a failure. -->
            <StatusBadge v-if="heard" variant="danger" icon="circle-fill" size="xs" :label="t(`sandbox.deviceSound.live`)" class="shrink-0" />
        </template>
        <template #control>
            <div class="flex shrink-0 items-center gap-1">
                <Button
                    v-if="!source.granted && card"
                    :as="RouterLink"
                    :to="card"
                    size="small"
                    tier="quiet"
                    :label="t(`sandbox.deviceSound.turnOn`)"
                >
                    <template #icon><Icon name="arrow-up-right" /></template>
                </Button>
                <Button
                    v-if="session && canShip"
                    :as="RouterLink"
                    :to="transcriptRoute(session.id, machineKey)"
                    size="small"
                    tier="quiet"
                    :label="t(`sandbox.listening.transcript`)"
                />
                <Button
                    v-if="session"
                    size="small"
                    tier="quiet"
                    :label="t(`sandbox.listening.stop`)"
                    :loading="stopping"
                    :disabled="stopping"
                    @click="emit(`stop`, session.id)"
                >
                    <template #icon><Icon name="stop" /></template>
                </Button>
                <Button v-if="startable" ref="listenButton" size="small" tier="boring" :label="t(`sandbox.deviceSound.listen`)" @click="starting = true">
                    <template #icon><Icon name="waveform" /></template>
                </Button>
            </div>
        </template>
    </Row>
    <ListenStart v-if="startable" v-model="starting" :source="source" :anchor="anchor" />
</template>
