<!-- H.264 VIDEO, which most sites but YouTube send, played by Cisco's decoder (the app's browser/engine/openh264.rs). Cisco pays
     its licence where the reader can turn it off, is told whose it is and can read the terms, all in the one place: here. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { AnchoredOverlay, Button, ToggleSwitch } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ref } from "vue";
import type { LocalBrowserH264, LocalBrowserHost } from "../../app/environments/localHost";

const { host, video, menu } = defineProps<{
    host: Pick<LocalBrowserHost, `h264` | `h264Licence` | `restart`>;
    video: LocalBrowserH264;
    // What the card opens from.
    menu: HTMLElement | undefined;
}>();

// Cisco's own sentence, which its terms want shown as it is.
const CISCOS = `OpenH264 Video Codec provided by Cisco Systems, Inc.`;

const t = useT();
const shown = ref(false);
const failed = ref<string>();
const terms = ref<string>();

const run = async (made: Promise<void>): Promise<void> => {
    failed.value = undefined;
    try {
        await made;
    } catch (error) {
        failed.value = errorMessage(error);
    }
};
const read = async (): Promise<void> => {
    terms.value = terms.value === undefined ? await host.h264Licence() : undefined;
};
const open = (): void => {
    failed.value = undefined;
    terms.value = undefined;
    shown.value = true;
};
defineExpose({ open });
</script>

<template>
    <AnchoredOverlay v-model="shown" :anchor="menu" side="bottom" cross="end">
        <div class="flex w-80 flex-col gap-3 p-3" role="dialog" :aria-label="t(`local.browser.h264.title`)">
            <label class="flex cursor-pointer items-center gap-3">
                <span class="min-w-0 flex-1">
                    <span class="block text-xs font-medium text-content">{{ t(`local.browser.h264.title`) }}</span>
                    <span class="block text-2xs text-muted">{{ video.comes ? t(`local.browser.h264.comes`) : t(`local.browser.h264.who`) }}</span>
                </span>
                <ToggleSwitch
                    :model-value="video.on"
                    :aria-label="t(`local.browser.h264.title`)"
                    @update:model-value="(on: boolean) => run(host.h264(on))"
                />
            </label>
            <Button v-if="video.restart" size="small" tier="accent" :label="t(`local.browser.restart.now`)" @click="run(host.restart(true))" />
            <p v-if="failed" class="text-2xs text-danger" role="alert">{{ failed }}</p>
            <div class="flex flex-col items-start gap-1.5 border-t border-line pt-3 text-2xs text-muted">
                <span>{{ CISCOS }}</span>
                <button type="button" class="cursor-pointer text-link hover:underline" :aria-expanded="terms !== undefined" @click="run(read())">
                    {{ t(`local.browser.h264.licence`) }}
                </button>
                <p v-if="terms" class="max-h-60 w-full overflow-y-auto whitespace-pre-wrap wrap-anywhere">{{ terms }}</p>
            </div>
        </div>
    </AnchoredOverlay>
</template>
