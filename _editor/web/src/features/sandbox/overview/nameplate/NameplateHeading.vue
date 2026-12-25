<!-- THE OVERVIEW HEADING'S NAME AND WHAT IT RUNS, in the column beside the logo (SandboxOverview.vue keeps the logo, whose
     menu and dialogs are its own). The name is the rename; one chip at the line's far end holds the version, and the image
     it came in on the chip's hover card. -->
<script setup lang="ts">
import { InlineRename, StatusBadge, toneWash, type Tip } from "@intentic/ui";
import { useCopied } from "@intentic/ui/clipboard";
import { useT } from "@intentic/ui/i18n";
import { SANDBOX_NAME_MAX } from "@intentic/constants";
import { computed } from "vue";
import { useSandboxVersion } from "../../../../models/sandbox/useSandboxVersion";
import type { SandboxAvailabilityVisual } from "../availability";
import { FACT_CHIP, FACT_CHIP_QUIET, versionLabel } from "../overviewLook";

defineProps<{
    name: string | undefined;
    // The owner and Full access rename it here; anyone else reads the name.
    editable: boolean;
    write: (name: string) => Promise<void>;
    // The sandbox's standing beside its name, only when it is not the plain "up" that reaching this page already says.
    badge: SandboxAvailabilityVisual | undefined;
    // One line under the name: the logo's own report or the sandbox's standing, empty for none.
    subline: { text: string; tone: string };
}>();

const t = useT();
const { info, installed, latest, updateAvailable } = useSandboxVersion();

// THE IMAGE IS THE CHIP'S HOVER CARD (2026-12-25). Spelled out beside the version, a reference of sixty characters was the
// longest line of the card and the one nobody comes to read; what they do with it is copy it, which the press does.
const { copied: copiedImage, copy: writeClipboard } = useCopied();
const copyImage = async (): Promise<void> => {
    if (info.value?.image) {
        await writeClipboard(info.value.image);
    }
};
const chipTip = computed<Tip>(() => ({
    title: copiedImage.value ? t(`ui.action.copied`) : updateAvailable.value ? t(`sandbox.sandboxOverview.available`) : t(`sandbox.sandboxOverview.version`),
    quote: info.value?.image,
    note: info.value?.image && !copiedImage.value ? t(`sandbox.sandboxOverview.imageCopy`) : undefined,
}));
</script>

<template>
    <!-- The chip drops under the name, on the name's own edge, once the two no longer share a line. -->
    <div data-overview="heading" class="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <!-- Pulled back by the name's own inset, so its first letter and the chip under it share one edge. -->
        <div class="-ml-1 min-w-0 max-w-full">
            <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                <!-- The card's heading IS the rename: text at rest, a field in the same box, nothing added beside it.
                     It stays an <h2> around that, so renaming the sandbox doesn't cost the card its heading. -->
                <h2 class="flex min-w-0 max-w-full text-lg font-semibold">
                    <InlineRename
                        :value="name"
                        :write="write"
                        :label="t(`sandbox.sandboxOverview.sandboxName`)"
                        :action="t(`sandbox.sandboxOverview.renameSandbox`)"
                        fallback="Sandbox"
                        :editable="editable"
                        :maxlength="SANDBOX_NAME_MAX"
                        failure="Couldn't save the sandbox's name."
                    />
                </h2>
                <StatusBadge v-if="badge" class="shrink-0" :variant="badge.variant" :label="badge.label" />
            </div>
            <!-- `w-0 min-w-full`: as wide as the name, never wider, so a long standing never widens the
                 name's share of the line. -->
            <p v-if="subline.text" class="h-4 w-0 min-w-full truncate px-1 text-xs leading-4" :class="subline.tone">{{ subline.text }}</p>
        </div>
        <!-- The version installed, turned to the update's tone when a newer one has shipped. -->
        <component
            :is="info?.image ? `button` : `span`"
            v-if="info?.image || installed"
            data-overview="image"
            :type="info?.image ? `button` : undefined"
            :class="[FACT_CHIP, updateAvailable ? [`border-transparent`, toneWash(`warning`)] : FACT_CHIP_QUIET, info?.image ? `transition-colors hover:border-line` : ``]"
            class="max-w-full"
            v-tooltip.bottom="chipTip"
            @click="copyImage"
        >
            <Icon :name="copiedImage ? `check` : `box`" class="shrink-0 text-2xs" :class="copiedImage ? `text-success` : ``" aria-hidden="true" />
            <span v-if="installed" :class="updateAvailable ? `` : `text-content`" class="min-w-0 truncate">{{ versionLabel(installed) }}</span>
            <template v-if="updateAvailable && latest">
                <Icon name="arrow-right" class="shrink-0 text-2xs" aria-hidden="true" />
                <span class="min-w-0 truncate">{{ versionLabel(latest) }}</span>
            </template>
            <span v-if="info?.image" class="sr-only">{{ info.image }}</span>
        </component>
    </div>
</template>
