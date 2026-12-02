<!-- A COMPUTER'S CAMERAS, AS THIS SANDBOX MAY SEE THROUGH THEM (2026-12-02), the sibling of its Sound section: every camera
     the sandbox lists for it, granted or not, each marked while it is watched now and by how many here, from the sandbox's
     watch. The owner and maintainers open a camera that can be seen to preview it (never started by itself: it lights the
     camera), take a snapshot, and set its controls, and start a watching session on it. Whether the sandbox may see is the
     computer's card's to say (`seeCamera`), beside its other permissions, and is not repeated here as a switch: a camera
     whose switch is off says so, and links to that card. Under the cameras, the computer's watching sessions, running and
     kept, each with its Stop for anyone here and its kept frames for those who may see them. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import type { Camera, WatchingSession } from "@intentic/sandbox-contract/schemas/camera";
import { Button, Icon, InfoHint, RowGroup, RowNote } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import { RouterLink } from "vue-router";
import { useSandboxScope } from "../../../../client/sandbox/scope/useSandboxScope";
import { useTier } from "../../../../client/sandbox/useTier";
import { useCapabilities } from "../../../../models/capabilities/useCapabilities";
import { useCameras } from "../../../../models/sandbox/camera/cameraList";
import { camerasOf, readersOn, refNames, sessionsOf, watchingRunning } from "../../../../models/sandbox/camera/seeing";
import { useWatching } from "../../../../models/sandbox/camera/watchingWatch";
import { hostEntry } from "../../../../models/sandbox/devices/deviceFacts";
import { capabilityRoute } from "../../../../models/sandbox/devices/deviceLinks";
import type { MachineRow } from "../../../../models/sandbox/devices/deviceRows";
import CameraRow from "./CameraRow.vue";
import WatchingSessions from "./WatchingSessions.vue";

const { machine } = defineProps<{ machine: MachineRow }>();

const t = useT();
const { canShip, isGuest } = useTier();
const scope = useSandboxScope();

// The names the sandbox sees this computer by: its connections, and its card.
const names = computed(
    () => new Set(machine.environments.flatMap((environment) => [environment.device.hostId, environment.device.card].filter((name) => name !== undefined))),
);
const served = computed(() => !isGuest.value && scope.supportsRoute(`camera.cameras`) && names.value.size > 0);
const query = useCameras(served);
const all = computed(() => query.data.value?.cameras ?? []);
const cameras = computed(() => camerasOf(all.value, names.value));

const frame = useWatching();
const sessions = computed(() => sessionsOf(frame.value?.sessions ?? [], names.value));
// The sessions watching a camera now, by its own ref or as its computer's default.
const runningOn = (camera: Camera): WatchingSession[] => sessions.value.filter((session) => watchingRunning(session) && refNames(session.camera, camera, all.value));

// The computer's card form, where its camera switch lives: a maintainer's link only, since below that the form is
// read-only and each camera already says what is off.
const cardDevice = computed(() => machine.environments.find((environment) => environment.device.card !== undefined)?.device);
const card = computed(() => {
    const device = cardDevice.value;
    const entry = hostEntry(device?.platform);
    return canShip.value && device?.card !== undefined && entry !== undefined ? capabilityRoute(entry, { edit: device.card }) : undefined;
});

// Read again when a camera opens or closes, a session starts or stops (the watch's frame, less the frames a session
// keeps, which change nothing listed), or the camera switch flips on the card, rather than at the next slow read.
const { capabilities } = useCapabilities();
const switched = computed(() => String(capabilities.value.find((entry) => entry.id === cardDevice.value?.card)?.config?.[`seeCamera`]));
const opened = computed(() => {
    const live = (frame.value?.live ?? []).map((entry) => `${entry.ref}=${String(entry.readers)}`);
    const running = (frame.value?.sessions ?? []).filter((session) => watchingRunning(session)).map((session) => session.id);
    return [...live, ...running].join(`,`);
});
watch([opened, switched], () => {
    if (served.value && !query.isFetching.value) {
        void query.refetch();
    }
});

const title = computed(() => t(`sandbox.deviceCamera.title`));
</script>

<template>
    <RowGroup v-if="served" :label="title">
        <template #info>
            <InfoHint :label="t(`sandbox.dataProtection.about`, { name: title })">
                <span class="block text-xs text-content">{{ t(`sandbox.deviceCamera.info`) }}</span>
            </InfoHint>
        </template>
        <template v-if="card" #actions>
            <Button :as="RouterLink" :to="card" size="small" tier="quiet" :label="t(`sandbox.deviceSound.permissions`)">
                <template #icon><Icon name="arrow-up-right" /></template>
            </Button>
        </template>
        <RowNote v-if="query.error.value" tone="danger">{{ errorMessage(query.error.value) }}</RowNote>
        <RowNote v-else-if="query.data.value === undefined">{{ t(`sandbox.deviceSound.checking`) }}</RowNote>
        <RowNote v-else-if="cameras.length === 0" variant="empty">{{ t(`sandbox.deviceCamera.empty`) }}</RowNote>
        <CameraRow
            v-for="camera in cameras"
            :key="camera.ref"
            :camera="camera"
            :readers="readersOn(camera, all, frame)"
            :sessions="runningOn(camera)"
            :card="card"
        />
    </RowGroup>
    <WatchingSessions v-if="served && sessions.length > 0" :sessions="sessions" :machine-key="machine.key" />
</template>
