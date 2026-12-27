<!-- What the call hears, sees and speaks with here, and whether it goes round by the relay. -->
<script setup lang="ts">
import { Picker, type PickerOption, ResponsiveOverlay, ToggleSwitch } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, shallowRef, watch } from "vue";
import { addressHidden, chooseCamera, chooseSpeaker, chosenCamera, chosenSpeaker, hideAddress } from "../../models/calls/camChoice";
import { type CurrentCall, relayAt } from "../../models/calls/useCalls";
import { chooseMic, chosenMic, onMicsChanged } from "../../models/voice/micChoice";

const { call, anchor } = defineProps<{ anchor: HTMLElement | undefined; call: CurrentCall }>();
const open = defineModel<boolean>({ required: true });
const t = useT();

const devices = shallowRef<readonly MediaDeviceInfo[]>([]);
// a page that may not see them lists none, and the browser's own choice stands.
const read = async (): Promise<void> => void (devices.value = await navigator.mediaDevices.enumerateDevices().catch(() => []));
watch(open, (now) => now && void read(), { immediate: true });
onBeforeUnmount(onMicsChanged(() => void read()));

// Chromium lists the system's own choices a second time under these.
const ALIASES: ReadonlySet<string> = new Set([`default`, `communications`, ``]);
const BROWSER = `default`;
// Some browsers play everything where the system does and offer no other.
const picksSpeaker = `setSinkId` in HTMLMediaElement.prototype;
interface Pick {
    readonly key: `microphone` | `camera` | `speaker`;
    readonly kind: MediaDeviceKind;
    readonly chosen: () => string | undefined;
    readonly choose: (id: string | undefined) => void;
}
const PICKS: readonly Pick[] = [
    { key: `microphone`, kind: `audioinput`, chosen: () => chosenMic.value, choose: chooseMic },
    { key: `camera`, kind: `videoinput`, chosen: () => chosenCamera.value, choose: chooseCamera },
    { key: `speaker`, kind: `audiooutput`, chosen: () => chosenSpeaker.value, choose: chooseSpeaker },
];
const rows = computed(() =>
    PICKS.filter((pick) => pick.key !== `speaker` || picksSpeaker).map((pick) => {
        const found = devices.value.filter((device) => device.kind === pick.kind && !ALIASES.has(device.deviceId));
        const options: PickerOption[] = [
            { value: BROWSER, label: t(`calls.byDefault`) },
            ...found.map((device, index) => ({ value: device.deviceId, label: device.label === `` ? t(`calls.unnamed`, { n: index + 1 }) : device.label })),
        ];
        const chosen = pick.chosen();
        return { ...pick, options, value: options.some((option) => option.value === chosen) ? chosen : BROWSER };
    }),
);
const relayed = computed(() => relayAt(call.sandbox));
</script>

<template>
    <ResponsiveOverlay v-model="open" :anchor="anchor" :header="t(`calls.devices`)" side="top" cross="center" panel-class="w-80" padded>
        <div class="flex flex-col gap-3">
            <label v-for="row in rows" :key="row.key" class="flex items-center justify-between gap-4 text-sm">
                <span class="shrink-0 text-muted">{{ t(`calls.${row.key}`) }}</span>
                <Picker
                    variant="ghost"
                    class="-me-2 min-w-0 max-w-52 font-medium"
                    :model-value="row.value"
                    :options="row.options"
                    :aria-label="t(`calls.${row.key}`)"
                    @update:model-value="(id) => row.choose(id === BROWSER ? undefined : id)"
                />
            </label>
            <label v-if="relayed" class="flex cursor-pointer items-center justify-between gap-4 text-sm">
                <span class="text-muted">{{ t(`calls.hideAddress`) }}</span>
                <ToggleSwitch :model-value="addressHidden !== undefined" @update:model-value="hideAddress" />
            </label>
        </div>
    </ResponsiveOverlay>
</template>
