<script setup lang="ts">
import { Button, Checkbox, Icon, LeaveAsk, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import type { StickOptions } from "./installStick";

// The key file an Intentic OS stick carries, before it is saved: what else the installer is told by it.

defineProps<{
    /** Offers one key for many PCs; an organisation's always is one. */
    severalOffered?: boolean;
    /** The PC comes with a sandbox for whoever signs in first, which can be left out; an organisation's has the organisation's. */
    ownOffered?: boolean;
    saving: boolean;
    /** One line: what the file does, and once it is saved, where it goes. */
    note: string;
}>();
const emit = defineEmits<{ save: [options: StickOptions] }>();

const t = useT();
const several = ref(false);
const unattended = ref(false);
const without = ref(false);
const ssid = ref(``);
const password = ref(``);
// The network that went into the file: the form stands on after it, holding nothing left to lose. One typed since is asked
// about before it is left, its password being no word to keep on this device.
const taken = ref({ ssid: ``, password: `` });
const unsaved = computed(() => ssid.value !== taken.value.ssid || password.value !== taken.value.password);
const settle = (): void => {
    taken.value = { ssid: ssid.value, password: password.value };
};

const save = (): void => {
    settle();
    emit(`save`, {
        several: several.value,
        extras: {
            ...(unattended.value ? { unattended: true } : {}),
            ...(without.value ? { ownSandbox: false } : {}),
            // A network's name may begin or end with a space, so it is taken as typed.
            ...(ssid.value.trim() === `` ? {} : { wifi: { ssid: ssid.value, password: password.value } }),
        },
    });
};
</script>

<template>
    <form class="flex flex-col items-start gap-3 text-xs" @submit.prevent="save">
        <LeaveAsk :when="unsaved" @leave="settle" />
        <label v-if="severalOffered" class="flex items-center gap-2">
            <Checkbox v-model="several" binary size="small" />
            {{ t(`capabilities.installStick.several`) }}
        </label>
        <label class="flex items-center gap-2">
            <Checkbox v-model="unattended" binary size="small" />
            {{ t(`capabilities.installStick.unattended`) }}
        </label>
        <label v-if="ownOffered" class="flex items-center gap-2">
            <Checkbox v-model="without" binary size="small" />
            {{ t(`capabilities.installStick.without`) }}
        </label>
        <div class="flex w-full flex-wrap items-center gap-2">
            <input
                v-model="ssid"
                autocomplete="off"
                :placeholder="t(`capabilities.installStick.wifiName`)"
                :aria-label="t(`capabilities.installStick.wifiName`)"
                :class="ui.input({ size: `sm` }, `min-w-40 flex-1`)"
            />
            <input
                v-if="ssid.trim() !== ``"
                v-model="password"
                type="password"
                autocomplete="new-password"
                :placeholder="t(`capabilities.installStick.wifiPassword`)"
                :aria-label="t(`capabilities.installStick.wifiPassword`)"
                :class="ui.input({ size: `sm` }, `min-w-40 flex-1`)"
            />
        </div>
        <div class="flex flex-wrap items-center gap-2">
            <Button type="submit" tier="boring" size="small" :label="t(`capabilities.installStick.save`)" :loading="saving">
                <template #icon><Icon name="download" /></template>
            </Button>
            <span class="text-2xs text-subtle">{{ note }}</span>
        </div>
    </form>
</template>
