<!-- ONE CAMERA, OPENED ON ITS COMPUTER'S PAGE (CameraRow.vue's drawer), for the owner and maintainers: its live preview,
     which the person starts and stops and which never starts by itself (it lights the camera on the computer for as long
     as it runs), a snapshot of one settled frame to keep, and its controls beside them (CameraControls.vue). The picture
     on a wide page, the controls in a column at its side; on a narrow one, the controls under it. -->
<script setup lang="ts">
import type { Camera } from "@intentic/sandbox-contract/schemas/camera";
import { errorMessage } from "@intentic/base/errors";
import { Button, Icon, Notice } from "@intentic/ui";
import { noticeOf, useNow } from "@intentic/ui/async";
import { formatElapsed, formatTime } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, onScopeDispose, ref, shallowRef } from "vue";
import { downloadAddress } from "../../../../app/environments/nativeApp";
import { cameraApi } from "../../../../models/sandbox/camera/cameraApi";
import { type PreviewView, useCameraPreview } from "../../../../models/sandbox/camera/cameraPreview";
import CameraControls from "./CameraControls.vue";

const { camera } = defineProps<{ camera: Camera }>();

const t = useT();
const preview = useCameraPreview(
    () => camera.ref,
    () => camera.label,
);
const view = computed(() => preview.view.value);
const live = computed(() => view.value.kind === `opening` || view.value.kind === `live`);

// A picture that stopped coming: the person at the computer paused it, or the camera stalls in the dark. Said after a
// few seconds without one, over the last picture.
const STALE_MS = 4_000;
const now = useNow(live, 1_000);
const staleFor = computed(() => {
    const shown = view.value;
    return shown.kind === `live` && shown.url !== undefined && now.value - shown.receivedAt > STALE_MS ? (now.value - shown.receivedAt) / 1000 : undefined;
});

// The last snapshot: its picture, when it was taken, and the name it downloads under.
interface Still {
    readonly url: string;
    readonly at: number;
    readonly name: string;
}
const still = shallowRef<Still>();
const snapping = ref(false);
const failure = ref<string | undefined>();
const letStillGo = (): void => {
    if (still.value !== undefined) {
        URL.revokeObjectURL(still.value.url);
    }
    still.value = undefined;
};
const snapshot = async (): Promise<void> => {
    if (snapping.value) {
        return;
    }
    snapping.value = true;
    failure.value = undefined;
    try {
        const blob = await cameraApi.snapshot(camera.ref);
        letStillGo();
        const at = Date.now();
        const stamp = new Date(at).toISOString().replaceAll(`:`, `-`).replace(/\.\d+Z$/u, `Z`);
        still.value = { url: URL.createObjectURL(blob), at, name: `${camera.device}-${camera.camera}-${stamp}.jpg` };
    } catch (error) {
        failure.value = errorMessage(error);
    } finally {
        snapping.value = false;
    }
};
onScopeDispose(letStillGo);

// What the frame shows: the live picture while the preview runs, else the last snapshot, else nothing yet.
const picture = computed(() => {
    const shown = view.value;
    if (shown.kind === `live` && shown.url !== undefined) {
        return shown.url;
    }
    return live.value ? undefined : still.value?.url;
});
// What the empty frame says, by the preview's state.
const IDLE = {
    off: `sandbox.deviceCamera.previewOff`,
    opening: `sandbox.deviceCamera.opening`,
    live: `sandbox.deviceCamera.opening`,
    ended: `sandbox.deviceCamera.ended`,
    failed: `sandbox.deviceCamera.previewOff`,
} as const satisfies Record<PreviewView[`kind`], string>;
const idleWords = computed(() => t(IDLE[view.value.kind]));
</script>

<template>
    <div class="@container">
        <div class="flex flex-col gap-4 @2xl:flex-row">
            <div class="flex min-w-0 flex-1 flex-col gap-2">
                <div class="relative aspect-video w-full overflow-hidden rounded-md bg-overlay">
                    <img v-if="picture" :src="picture" :alt="camera.label" class="absolute inset-0 h-full w-full object-contain" />
                    <div v-else class="absolute inset-0 flex flex-col items-center justify-center gap-1 p-4 text-center">
                        <Icon v-if="view.kind === `opening`" name="spinner" spin class="text-lg text-subtle" />
                        <Icon v-else name="camera" class="text-lg text-subtle" />
                        <span class="text-sm text-muted">{{ idleWords }}</span>
                        <span v-if="!live" class="max-w-xs text-2xs text-subtle">{{ t(`sandbox.deviceCamera.lightNote`) }}</span>
                    </div>
                    <!-- Solid under it, since a badge's tint is lost on a picture. -->
                    <span v-if="view.kind === `live`" class="absolute left-2 top-2 flex items-center gap-1 rounded-sm bg-canvas/85 px-1.5 py-0.5 text-2xs font-medium text-danger">
                        <span class="h-1.5 w-1.5 rounded-full bg-danger" aria-hidden="true"></span>{{ t(`sandbox.deviceCamera.liveBadge`) }}
                    </span>
                    <span v-if="staleFor !== undefined" class="absolute inset-x-2 bottom-2 rounded-sm bg-canvas/80 px-2 py-1 text-center text-2xs text-content">
                        {{ t(`sandbox.deviceCamera.stale`, { time: formatElapsed(staleFor) }) }}
                    </span>
                </div>
                <Notice v-if="view.kind === `failed`" :of="noticeOf(view.error)" />
                <Notice v-if="failure" :of="noticeOf(failure)" />
                <div class="flex flex-wrap items-center gap-2">
                    <Button v-if="live" size="small" tier="boring" :label="t(`sandbox.deviceCamera.stopPreview`)" @click="preview.stop()">
                        <template #icon><Icon name="stop" /></template>
                    </Button>
                    <Button v-else size="small" tier="boring" :label="t(`sandbox.deviceCamera.startPreview`)" @click="preview.start()">
                        <template #icon><Icon name="play" /></template>
                    </Button>
                    <Button size="small" tier="boring" :label="t(`sandbox.deviceCamera.snapshot`)" :loading="snapping" :disabled="snapping" @click="snapshot">
                        <template #icon><Icon name="camera" /></template>
                    </Button>
                    <span v-if="still" class="ml-auto flex min-w-0 items-center gap-2 text-2xs text-subtle">
                        <img v-if="live" :src="still.url" alt="" class="h-6 w-auto rounded-xs" />
                        <span class="truncate">{{ t(`sandbox.deviceCamera.snapshotAt`, { time: formatTime(still.at) }) }}</span>
                        <Button as="a" :href="downloadAddress(still.url, still.name)" :download="still.name" size="small" tier="quiet" :label="t(`sandbox.deviceCamera.download`)">
                            <template #icon><Icon name="download" /></template>
                        </Button>
                    </span>
                </div>
            </div>
            <CameraControls :camera="camera" class="@2xl:w-72 @2xl:shrink-0" />
        </div>
    </div>
</template>
