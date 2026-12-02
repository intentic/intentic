<!-- A CAMERA'S CONTROLS, SET WHERE THEY ARE READ (CameraView.vue): zoom, focus, exposure and the rest the camera has, each
     as it stands with its own control (a slider for a range, a switch for on and off, a choice for a menu) and an Auto
     beside one the camera can set itself. A change goes to the camera through the daemon the moment it is let go, and the
     values shown are what the camera answers it stands at after (a camera rounds to its own steps, and setting a value
     turns its auto off), read again from it besides. Reset hands each back to the camera, or to its default. Reading or
     changing them opens the device on the computer, never its capture. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import type { Camera } from "@intentic/sandbox-contract/schemas/camera";
import type { DeviceCameraControl } from "@intentic/sandbox-contract/schemas/device-camera";
import { Button, Icon, Notice, Picker, ui } from "@intentic/ui";
import { noticeOf } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import ToggleSwitch from "primevue/toggleswitch";
import { computed, ref, shallowRef, useId, watch } from "vue";
import { useCameraApi } from "../../../../models/sandbox/camera/cameraApi";
import { useCameraControls } from "../../../../models/sandbox/camera/cameraList";
import { controlWords, rangeFill, resetSet } from "../../../../models/sandbox/camera/seeing";

const { camera } = defineProps<{ camera: Camera }>();

const t = useT();
const api = useCameraApi();
const uid = useId();
const query = useCameraControls(() => camera.ref, true);

// The controls as the camera last answered, from the listing until its own read lands.
const controls = shallowRef<readonly DeviceCameraControl[]>(camera.controls ?? []);
watch(
    () => query.data.value?.controls,
    (read) => {
        if (read !== undefined) {
            controls.value = read;
        }
    },
    { immediate: true },
);

// A slider's value while it is dragged, before it is let go and sent.
const drafts = ref<Record<string, number>>({});
const applying = shallowRef<ReadonlySet<string>>(new Set());
const failure = ref<string | undefined>();
const shownValue = (control: DeviceCameraControl): number => drafts.value[control.id] ?? control.value;

const apply = async (set: Record<string, number | `auto`>): Promise<void> => {
    const ids = Object.keys(set);
    failure.value = undefined;
    applying.value = new Set([...applying.value, ...ids]);
    try {
        controls.value = (await api.setControls({ camera: camera.ref, set })).controls;
    } catch (error) {
        failure.value = errorMessage(error);
    } finally {
        drafts.value = Object.fromEntries(Object.entries(drafts.value).filter(([id]) => !ids.includes(id)));
        applying.value = new Set([...applying.value].filter((id) => !ids.includes(id)));
        // What the camera stands at now, whether it took the change or not.
        void query.refetch();
    }
};

// A slider's position, read off the input the event came from.
const valueOf = (event: Event): number | undefined => (event.target instanceof HTMLInputElement ? Number(event.target.value) : undefined);
const draft = (control: DeviceCameraControl, event: Event): void => {
    const value = valueOf(event);
    if (value !== undefined) {
        drafts.value = { ...drafts.value, [control.id]: value };
    }
};
const commit = (control: DeviceCameraControl, event: Event): void => {
    const value = valueOf(event);
    if (value !== undefined) {
        void apply({ [control.id]: value });
    }
};
// Auto off keeps the value the camera last read, now held by hand.
const toggleAuto = (control: DeviceCameraControl): void => {
    void apply({ [control.id]: control.auto ? control.value : `auto` });
};
const menuOptions = (control: DeviceCameraControl) => (control.options ?? []).map((option) => ({ value: String(option.value), label: option.label }));

// Reset is offered only while something differs from where it would put it.
const changed = computed(() => controls.value.some((control) => (control.autoCapable ? !control.auto : control.value !== control.default)));
</script>

<template>
    <div class="flex flex-col gap-3">
        <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-medium text-content">{{ t(`sandbox.deviceCamera.controls`) }}</span>
            <Button
                v-if="controls.length > 0"
                size="small"
                tier="quiet"
                :label="t(`sandbox.deviceCamera.reset`)"
                :disabled="!changed || applying.size > 0"
                @click="apply(resetSet(controls))"
            >
                <template #icon><Icon name="undo" /></template>
            </Button>
        </div>
        <Notice v-if="failure" :of="noticeOf(failure)" />
        <p v-if="query.error.value && controls.length === 0" class="text-xs text-danger">{{ errorMessage(query.error.value) }}</p>
        <p v-else-if="controls.length === 0" class="text-xs text-subtle">
            {{ query.data.value === undefined ? t(`sandbox.deviceSound.checking`) : t(`sandbox.deviceCamera.noControls`) }}
        </p>
        <div v-for="control in controls" :key="control.id" class="flex flex-col gap-1">
            <div class="flex min-h-6 items-center gap-2 text-xs">
                <label :for="`${uid}-${control.id}`" class="min-w-0 flex-1 truncate text-muted" v-tooltip.overflow="control.label">{{ control.label }}</label>
                <Icon v-if="applying.has(control.id)" name="spinner" spin class="shrink-0 text-2xs text-subtle" />
                <span v-if="control.type === `range`" class="shrink-0 tabular-nums text-content">{{ controlWords(control, shownValue(control)) }}</span>
                <ToggleSwitch
                    v-else-if="control.type === `boolean`"
                    :input-id="`${uid}-${control.id}`"
                    class="ui-switch-sm shrink-0"
                    :model-value="control.value !== 0"
                    @update:model-value="(on: boolean) => apply({ [control.id]: on ? 1 : 0 })"
                />
                <Picker
                    v-else
                    :id="`${uid}-${control.id}`"
                    variant="ghost"
                    class="shrink-0"
                    :aria-label="control.label"
                    :options="menuOptions(control)"
                    :model-value="String(control.value)"
                    @update:model-value="(value) => value !== undefined && apply({ [control.id]: Number(value) })"
                />
                <button
                    v-if="control.autoCapable"
                    type="button"
                    :class="ui.chip({ on: control.auto, size: `sm` }, `shrink-0`)"
                    :aria-pressed="control.auto"
                    :aria-label="t(`sandbox.deviceCamera.autoOf`, { name: control.label })"
                    @click="toggleAuto(control)"
                >
                    {{ t(`sandbox.deviceCamera.auto`) }}
                </button>
            </div>
            <input
                v-if="control.type === `range`"
                :id="`${uid}-${control.id}`"
                type="range"
                class="ui-range w-full"
                :style="{ '--ui-range-fill': rangeFill(control, shownValue(control)) }"
                :min="control.min"
                :max="control.max"
                :step="control.step"
                :value="shownValue(control)"
                @input="draft(control, $event)"
                @change="commit(control, $event)"
            />
        </div>
    </div>
</template>
