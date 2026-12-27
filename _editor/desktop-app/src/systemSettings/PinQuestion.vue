<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { onMounted, onUnmounted } from "vue";
import { clearForCardShadow } from "../cardShadow";
import { goWithoutPin, lockChanging, lockError } from "../device/intenticOs/screen/security";
import { dragWindow } from "../dragWindow";
import PinFields from "./PinFields.vue";
import SettingFailure from "./SettingFailure.vue";

// THE FIRST PERSON AT THIS SCREEN IS ASKED FOR ITS PIN, as part of signing in (windows/system_settings.rs `ask_for_a_pin`).
// Once: going without is an answer too, whichever way it is given, and System settings has the lock for whenever they
// change their mind.

const t = useT();
const ownShadow = clearForCardShadow();
const close = (): Promise<void> => getCurrentWindow().close();

const without = async (): Promise<void> => {
    if (!lockChanging.value && (await goWithoutPin())) {
        await close();
    }
};
const onKey = (event: KeyboardEvent): void => {
    if (event.key === `Escape` && !event.defaultPrevented) {
        void without();
    }
};
onMounted(() => window.addEventListener(`keydown`, onKey));
onUnmounted(() => window.removeEventListener(`keydown`, onKey));
</script>

<template>
    <div class="h-dvh text-content" :class="ownShadow ? `p-6` : `bg-canvas`">
        <div
            class="flex h-full flex-col gap-4 overflow-hidden bg-canvas p-6 contain-paint"
            :class="ownShadow && `rounded-lg border border-line shadow-lg`"
            role="dialog"
            :aria-label="t(`desktop.os.pin.title`)"
        >
            <header class="select-none" @mousedown="dragWindow">
                <Icon name="lock" class="text-xl text-muted" aria-hidden="true" />
                <h1 class="mt-3 text-lg font-semibold">{{ t(`desktop.os.pin.title`) }}</h1>
                <p class="mt-1 text-sm text-muted">{{ t(`desktop.os.pin.body`) }}</p>
            </header>
            <SettingFailure v-model="lockError" :title="t(`desktop.os.security.didntChange`)" />
            <PinFields class="mt-auto" :away="t(`desktop.os.pin.without`)" @set="close" @away="without" />
        </div>
    </div>
</template>
