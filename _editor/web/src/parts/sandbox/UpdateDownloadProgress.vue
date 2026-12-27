<!-- The next update, downloading in the background: drawn where a card's button stands until it is in, since there is
     nothing to press meanwhile. The step the machine is on, how far the pull has got when it measured that, and that the
     sandbox keeps working throughout. Each card decides when (updateDownload.ts, DeviceApplyStep.vue). -->
<script setup lang="ts">
import type { IconName } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { DownloadStep } from "../../models/sandbox/preparingUpdate";
import StepWait from "./StepWait.vue";

const t = useT();

const { step, percent, version } = defineProps<{
    step: DownloadStep;
    /** 0–100 while pulling, when the machine measured one; absent draws a bar without an end. */
    percent?: number | undefined;
    /** The release on its way, as the card offers it. */
    version: string | undefined;
}>();

const ICON = { starting: `download`, download: `download`, build: `hammer`, check: `shield` } as const satisfies Record<DownloadStep, IconName>;

const headline = computed(() => {
    const said = { version: version ?? `` };
    switch (step) {
        case `starting`:
            return t(`sandbox.sandboxUpdateCard.downloadStarting`, said);
        case `build`:
            return t(`sandbox.sandboxUpdateCard.downloadBuilding`, said);
        case `check`:
            return t(`sandbox.sandboxUpdateCard.downloadChecking`, said);
        default:
            return t(`sandbox.sandboxUpdateCard.downloadPulling`, said);
    }
});
</script>

<template>
    <StepWait :headline="headline" :icon="ICON[step]" :percent="percent" :note="t(`sandbox.sandboxUpdateCard.downloadNote`)" />
</template>
