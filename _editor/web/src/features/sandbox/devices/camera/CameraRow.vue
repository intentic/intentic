<!-- One camera of a computer, as the sandbox lists it (schemas/camera.ts Camera): what it is, and either why it cannot be
     seen (the card switch that is off, in the sandbox's words, with the way to that card for those who can turn it on; or
     why the computer cannot open it), or that it is watched now and by how many here. The owner and maintainers open a
     camera that can be seen into its view (CameraView.vue: the preview, a snapshot, its controls) and start a watching
     session on it (WatchStart.vue); its running sessions are listed, with their Stops, under the cameras. -->
<script setup lang="ts">
import type { Camera, WatchingSession } from "@intentic/sandbox-contract/schemas/camera";
import { Button, DisclosureRow, Icon, StatusBadge, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import { useTier } from "../../../../client/sandbox/useTier";
import { ownPreviews } from "../../../../models/sandbox/camera/cameraPreview";
import CameraView from "./CameraView.vue";
import WatchStart from "./WatchStart.vue";

const {
    camera,
    readers,
    sessions,
    card,
} = defineProps<{
    camera: Camera;
    /** How many read it here now (sessions, previews, programs). */
    readers: number;
    /** The sessions watching it now. */
    sessions: readonly WatchingSession[];
    /** The computer's card form, for a camera whose switch is off; undefined below a maintainer. */
    card: string | undefined;
}>();

const t = useT();
const { canShip } = useTier();
const { mobile } = useDevice();
const seeable = computed(() => camera.granted && camera.available);
const openable = computed(() => canShip.value && seeable.value);
const open = ref(false);

const FACING = {
    front: `sandbox.deviceCamera.front`,
    back: `sandbox.deviceCamera.back`,
    external: `sandbox.deviceCamera.external`,
    unknown: undefined,
} as const satisfies Record<Camera[`facing`], string | undefined>;

// What it is when nothing else needs saying: where it points, and the largest picture it takes.
const facts = computed(() => {
    const facing = FACING[camera.facing];
    const largest = (camera.formats ?? []).toSorted((a, b) => b.width * b.height - a.width * a.height)[0];
    return [...(facing === undefined ? [] : [t(facing)]), ...(largest === undefined ? [] : [`${String(largest.width)}×${String(largest.height)}`])].join(` · `);
});
// Who watches it now: its sessions, this window's preview of it, then anything else here reading it.
const previewing = computed(() => ownPreviews.value.filter((preview) => preview.ref === camera.ref).length);
const watched = computed(() => {
    const others = Math.max(0, readers - sessions.length - previewing.value);
    return [
        ...(sessions.length === 0 ? [] : [t(`sandbox.deviceCamera.sessions`, { count: sessions.length }, sessions.length)]),
        ...(previewing.value === 0 ? [] : [t(`sandbox.watching.yourPreview`)]),
        ...(others === 0 ? [] : [t(`sandbox.watching.raw`, { count: others }, others)]),
    ].join(` · `);
});
const description = computed(() => {
    if (!seeable.value) {
        return camera.reason;
    }
    // A phone's row is its name and its light: who watches is listed under the cameras, and its picture's size is in its view.
    if (mobile.value) {
        return undefined;
    }
    return readers > 0 || previewing.value > 0 ? watched.value : facts.value;
});

const starting = ref(false);
const watchButton = ref<{ $el?: unknown }>();
const anchor = computed(() => (watchButton.value?.$el instanceof HTMLElement ? watchButton.value.$el : undefined));
// The light of a session here is on the session's own row under the cameras, so a phone keeps this one for somebody looking
// through the camera's view, and leaves the kind of camera to its name.
const live = computed(() => previewing.value > 0 || (!mobile.value && readers > 0));
const infrared = computed(() => !mobile.value && camera.kind === `infrared`);
</script>

<template>
    <DisclosureRow v-model:open="open" body="drawer" icon="camera" :disabled="!openable" :toggle-label="camera.label" :one-line="mobile">
        <template #title><span class="block" :class="mobile ? `truncate` : ``">{{ camera.label }}</span></template>
        <template v-if="description" #description>{{ description }}</template>
        <template v-if="live || infrared" #meta>
            <StatusBadge v-if="infrared" variant="neutral" size="xs" :label="t(`sandbox.deviceCamera.infrared`)" class="shrink-0" />
            <!-- The on-air light: danger's own mark is a cross, which would read as a failure. -->
            <StatusBadge v-if="live" variant="danger" icon="circle-fill" size="xs" :label="t(`sandbox.watching.live`)" class="shrink-0" />
        </template>
        <template v-if="(!camera.granted && card) || openable" #control>
            <div class="flex shrink-0 items-center gap-1">
                <Button v-if="!camera.granted && card" :as="RouterLink" :to="card" size="small" tier="quiet" :label="t(`sandbox.deviceSound.turnOn`)">
                    <template #icon><Icon name="arrow-up-right" /></template>
                </Button>
                <Button v-if="openable" ref="watchButton" size="small" tier="boring" :label="t(`sandbox.deviceCamera.watch`)" @click="starting = true">
                    <template #icon><Icon name="eye" /></template>
                </Button>
            </div>
        </template>
        <template #below>
            <CameraView v-if="open && openable" :camera="camera" />
        </template>
    </DisclosureRow>
    <WatchStart v-if="openable" v-model="starting" :camera="camera" :anchor="anchor" />
</template>
