<!-- Starting a watching session on one camera, anchored to its Watch press: how often to keep a frame (a timelapse; left
     empty, only changes), and whether to keep the frames where the picture changes too, at how much change. The session's
     time limit follows the sandbox's camera settings; an agent asks for that, and for being woken by a change, itself
     through its `camera` tools. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import type { Camera, WatchStartInput } from "@intentic/sandbox-contract/schemas/camera";
import { Button, Notice, ResponsiveOverlay, SegmentedControl, ui } from "@intentic/ui";
import { noticeOf } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useId, watch } from "vue";
import { useCameraApi } from "../../../../models/sandbox/camera/cameraApi";

const { camera, anchor } = defineProps<{ camera: Camera; anchor: HTMLElement | undefined }>();
const open = defineModel<boolean>({ required: true });

const t = useT();
const api = useCameraApi();
const fieldId = useId();
// Seconds between kept frames, as typed; empty keeps changes only.
const every = ref(`10`);
// How much of the picture must change for a frame to be kept besides: a person walking past, or the room's light.
const CHANGE = { off: undefined, movement: 0.02, big: 0.2 } as const;
const change = ref<keyof typeof CHANGE>(`movement`);
const changeOptions = computed(() => [
    { value: `off` as const, label: t(`sandbox.deviceCamera.changeOff`) },
    { value: `movement` as const, label: t(`sandbox.deviceCamera.changeMovement`) },
    { value: `big` as const, label: t(`sandbox.deviceCamera.changeBig`) },
]);
const starting = ref(false);
const failure = ref<string | undefined>();

watch(open, (now) => {
    if (now) {
        failure.value = undefined;
    }
});

// What the form asks for, or why it cannot be asked: a period out of range, or nothing to keep at all.
type Asked = { readonly kind: `ready`; readonly input: WatchStartInput } | { readonly kind: `refused`; readonly words: string };
const asked = computed((): Asked => {
    const typed = every.value.trim();
    const seconds = typed === `` ? undefined : Number(typed);
    if (seconds !== undefined && (!Number.isFinite(seconds) || seconds < 0.2 || seconds > 3600)) {
        return { kind: `refused`, words: t(`sandbox.deviceCamera.everyRange`) };
    }
    const onChange = CHANGE[change.value];
    if (seconds === undefined && onChange === undefined) {
        return { kind: `refused`, words: t(`sandbox.deviceCamera.keepSomething`) };
    }
    const input: WatchStartInput = { camera: camera.ref };
    if (seconds !== undefined) {
        input.everySeconds = seconds;
    }
    if (onChange !== undefined) {
        input.onChange = onChange;
    }
    return { kind: `ready`, input };
});

const start = async (): Promise<void> => {
    const now = asked.value;
    if (starting.value || now.kind !== `ready`) {
        return;
    }
    starting.value = true;
    failure.value = undefined;
    try {
        await api.start(now.input);
        open.value = false;
    } catch (error) {
        failure.value = errorMessage(error);
    } finally {
        starting.value = false;
    }
};
</script>

<template>
    <ResponsiveOverlay
        v-model="open"
        :anchor="anchor"
        side="bottom"
        cross="end"
        :header="t(`sandbox.deviceCamera.startHeader`, { name: `${camera.device} — ${camera.label}` })"
        titled
        padded
        panel-class="w-pop-sm"
    >
        <form class="flex flex-col gap-3" @submit.prevent="start">
            <label :for="fieldId" class="flex flex-col gap-1">
                <span class="text-xs font-medium text-content">{{ t(`sandbox.deviceCamera.every`) }}</span>
                <span class="flex items-center gap-2">
                    <input :id="fieldId" v-model="every" :class="ui.input({}, `w-24`)" inputmode="decimal" autocomplete="off" :placeholder="t(`sandbox.deviceCamera.everyNone`)" />
                    <span class="text-xs text-muted">{{ t(`sandbox.deviceCamera.seconds`) }}</span>
                </span>
            </label>
            <div class="flex flex-col gap-1">
                <span class="text-xs font-medium text-content">{{ t(`sandbox.deviceCamera.change`) }}</span>
                <SegmentedControl v-model="change" :options="changeOptions" />
            </div>
            <p class="text-2xs text-subtle">{{ t(`sandbox.deviceCamera.startNote`) }}</p>
            <Notice v-if="asked.kind === `refused`" :of="noticeOf(asked.words)" />
            <Notice v-if="failure" :of="noticeOf(failure)" />
            <div class="flex items-center justify-end gap-2 border-t border-line-subtle pt-3">
                <Button :label="t(`ui.action.cancel`)" size="small" tier="quiet" @click="open = false" />
                <Button
                    type="submit"
                    tier="accent"
                    size="small"
                    :label="t(`sandbox.deviceCamera.start`)"
                    :loading="starting"
                    :disabled="starting || asked.kind !== `ready`"
                />
            </div>
        </form>
    </ResponsiveOverlay>
</template>
