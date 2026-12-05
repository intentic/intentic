<!-- THE OVERVIEW HEADING'S NAME AND WHAT IT RUNS, in the column beside the logo (SandboxOverview.vue keeps the logo, whose
     menu and dialogs are its own). The name is the rename; the facts are the image and the version, which stand at the
     line's far end while there is room and under the name when there is not (nameplateFit.ts). -->
<script setup lang="ts">
import { InlineRename, StatusBadge, toneWash, type Tip } from "@intentic/ui";
import { useCopied } from "@intentic/ui/clipboard";
import { useT } from "@intentic/ui/i18n";
import { SANDBOX_NAME_MAX } from "@intentic/constants";
import { computed, ref } from "vue";
import { useSandboxVersion } from "../../../../models/sandbox/useSandboxVersion";
import type { SandboxAvailabilityVisual } from "../availability";
import { FACT_CHIP, FACT_CHIP_QUIET, splitImageRef, versionLabel } from "../overviewLook";
import { useNameplateFit } from "./nameplateFit";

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

// The heading's two fact chips: the image in its parts, and the version as the number alone.
const imageParts = computed(() => (info.value?.image ? splitImageRef(info.value.image) : undefined));
const { copied: copiedImage, copy: writeClipboard } = useCopied();
const copyImage = async (): Promise<void> => {
    if (info.value?.image) {
        await writeClipboard(info.value.image);
    }
};

// Where the facts sit and whether the image spells itself out, read off the heading's width (nameplateFit.ts): the image
// folds to its icon before the facts leave the name's line, and the version never folds.
const plateArea = ref<HTMLElement>();
const plateName = ref<HTMLElement>();
const versionChip = ref<HTMLElement>();
const imageChip = ref<HTMLElement>();
const imageText = ref<HTMLElement>();
const plateFit = useNameplateFit({
    area: plateArea,
    name: plateName,
    version: versionChip,
    image: imageChip,
    imageText,
    said: () => `${info.value?.image ?? ``} ${installed.value ?? ``} ${updateAvailable.value ? (latest.value ?? ``) : ``}`,
});
// Folded, the reference is the hover card's substance, quoted whole; at rest it is on the chip already.
const imageTip = computed<Tip>(() => ({
    title: copiedImage.value ? t(`ui.action.copied`) : t(`sandbox.sandboxOverview.image`),
    quote: plateFit.value.imageWhole ? undefined : info.value?.image,
    note: copiedImage.value ? undefined : t(`sandbox.sandboxOverview.imageCopy`),
}));
</script>

<template>
    <div
        ref="plateArea"
        data-overview="heading"
        class="flex min-w-0 gap-x-4 gap-y-2"
        :class="plateFit.stacked ? `flex-col items-start` : `items-center`"
        :data-stacked="plateFit.stacked || undefined"
    >
        <!-- Pulled back by the name's own inset, so its first letter and the facts under it share one edge.
             As wide as it wants on a shared line (the fit made the room); cut only when it alone is wider
             than the column. -->
        <div ref="plateName" class="-ml-1 min-w-0 max-w-full" :class="plateFit.stacked ? `` : `shrink-0`">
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
                <StatusBadge
                    v-if="badge"
                    class="shrink-0"
                    :variant="badge.variant"
                    :label="badge.label"
                    dot
                />
            </div>
            <!-- `w-0 min-w-full`: as wide as the name, never wider, so a long standing never widens the
                 name's share of the line. -->
            <p v-if="subline.text" class="h-4 w-0 min-w-full truncate px-1 text-xs leading-4" :class="subline.tone">{{ subline.text }}</p>
        </div>
        <!-- Which image it runs and the version installed in it. The image is drawn in parts (where it comes
             from dimmed, its name, its tag in the accent) and copies itself on a press; short of room it folds
             to its icon, the reference then the hover card's, and still a screen reader's. The version is the
             number alone, never folded, and turns to the update's tone when a newer one has shipped. -->
        <div
            v-if="imageParts || installed"
            data-overview="image"
            class="flex min-w-0 max-w-full items-center gap-1.5"
            :class="plateFit.stacked ? `` : `ml-auto`"
        >
            <button
                v-if="imageParts"
                ref="imageChip"
                type="button"
                :class="[FACT_CHIP, FACT_CHIP_QUIET]"
                class="shrink-0 text-left transition-colors hover:border-line hover:bg-content/8"
                :data-folded="!plateFit.imageWhole || undefined"
                v-tooltip.bottom="imageTip"
                :aria-label="t(`sandbox.sandboxOverview.image`)"
                @click="copyImage"
            >
                <Icon :name="copiedImage ? `check` : `box`" class="shrink-0 text-2xs" :class="copiedImage ? `text-success` : `text-subtle`" aria-hidden="true" />
                <span ref="imageText" :class="plateFit.imageWhole ? `whitespace-nowrap` : `sr-only`"
                    ><span v-if="imageParts.source" class="text-subtle">{{ imageParts.source }}</span
                    ><span class="text-content">{{ imageParts.name }}</span
                    ><template v-if="imageParts.ref"
                        ><span class="text-subtle">{{ imageParts.separator }}</span
                        ><span class="text-accent">{{ imageParts.ref }}</span></template
                    ></span
                >
            </button>
            <span
                v-if="installed"
                ref="versionChip"
                :class="[FACT_CHIP, updateAvailable ? [`border-transparent`, toneWash(`warning`)] : FACT_CHIP_QUIET]"
                class="max-w-full shrink-0"
                v-tooltip.bottom="updateAvailable ? t(`sandbox.sandboxOverview.available`) : t(`sandbox.sandboxOverview.version`)"
            >
                <!-- Never cut: as wide as it reads on one line, and wrapped inside its chip only where it alone is
                     wider than the whole column. -->
                <span :class="updateAvailable ? `` : `text-content`" class="min-w-0 [overflow-wrap:anywhere]">{{ versionLabel(installed) }}</span>
                <template v-if="updateAvailable && latest">
                    <Icon name="arrow-right" class="shrink-0 text-2xs" aria-hidden="true" />
                    <span class="min-w-0 [overflow-wrap:anywhere]">{{ versionLabel(latest) }}</span>
                </template>
            </span>
        </div>
    </div>
</template>
