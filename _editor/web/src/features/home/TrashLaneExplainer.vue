<script setup lang="ts">
import { Icon, InfoHint, SandboxLogo } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { ARROW, BOX_FADED, BOX_GOOD } from "../../components/explainerAtoms";

// The (i) over each lane of Recently deleted: what a restore brings back, which the lane decides (sandbox-trash.ts
// restoreSandbox). A box in the trash on the left, the box it comes back as on the right, the press between. In the cloud
// lane it comes back with its machine and its disk, reattached as they were; on your own machines a restore mints the box
// anew, its name kept and its address new, so the computer it ran on is connected again, drawn as a third step. One
// component for both lanes so the two read as a pair; each draws only what differs.

const t = useT();
const { label, lane } = defineProps<{ label: string; lane: string }>();
const cloud = computed(() => lane === `cloud`);

const sampleName = computed(() => t(`sandbox.recentlyDeleted.explainer.sampleName`));
// A box as the switcher draws it: its logo and name.
const CARD = `flex min-w-0 flex-col gap-1 rounded-md border px-1.5 py-1.5`;
// An address under a name; a path that no language translates, with sample ids.
const ADDRESS = `truncate font-mono text-[0.625rem] leading-none`;
</script>

<template>
    <InfoHint :label wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">
                {{ cloud ? t(`sandbox.recentlyDeleted.explainer.cloudTitle`) : t(`sandbox.recentlyDeleted.explainer.ownTitle`) }}
            </p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <div
                    class="grid items-center gap-x-1.5 gap-y-1"
                    :class="
                        cloud ? `grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]` : `grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,0.75fr)]`
                    "
                >
                    <!-- In the trash: the box, faded, its machine stopped or its address about to be let go. -->
                    <span :class="CARD" class="border-dashed border-line text-subtle">
                        <span class="flex min-w-0 items-center gap-1.5 text-2xs">
                            <SandboxLogo :size="16" :name="sampleName" class="opacity-60" /><span class="truncate">{{ sampleName }}</span>
                        </span>
                        <!-- The bin on the line under the name, so the name keeps the card's width on a phone. -->
                        <span class="flex min-w-0 items-center gap-1 text-[0.625rem]">
                            <Icon name="trash" class="shrink-0" />
                            <span v-if="!cloud" :class="ADDRESS" class="line-through">/s/7f3a</span>
                            <template v-else><Icon name="server" /><Icon name="folder" /></template>
                        </span>
                    </span>
                    <!-- The press between: the row's own Restore. -->
                    <span class="flex flex-col items-center gap-0.5 text-[0.625rem] leading-none text-subtle">
                        <Icon name="undo" />
                        <span>{{ t(`ui.action.restore`) }}</span>
                        <Icon name="arrow-right" :class="ARROW" />
                    </span>

                    <!-- Back: the same box. Cloud: its machine and files as they were. Own machine: a new address. -->
                    <span :class="CARD" class="border-line bg-card shadow-sm">
                        <span class="flex min-w-0 items-center gap-1.5 text-2xs text-content">
                            <SandboxLogo :size="16" :name="sampleName" /><span class="truncate">{{ sampleName }}</span>
                        </span>
                        <span v-if="cloud" class="flex flex-wrap gap-1">
                            <span :class="BOX_GOOD"><Icon name="server" />{{ t(`sandbox.recentlyDeleted.explainer.machine`) }}</span>
                            <span :class="BOX_GOOD"><Icon name="folder" />{{ t(`sandbox.recentlyDeleted.explainer.files`) }}</span>
                        </span>
                        <span v-else :class="ADDRESS" class="self-start rounded-sm bg-primary-tint px-1 py-0.5 text-content">/s/k29d</span>
                    </span>

                    <!-- Own machine only: the computer it ran on, connected again to the new address. -->
                    <template v-if="!cloud">
                        <Icon name="arrow-right" :class="ARROW" />
                        <span :class="BOX_FADED" class="min-w-0 flex-col whitespace-normal py-1 text-center">
                            <Icon name="desktop" class="text-sm" />
                            <span class="flex flex-wrap items-center justify-center gap-0.5"
                                ><Icon name="plug" />{{ t(`sandbox.recentlyDeleted.explainer.connectAgain`) }}</span
                            >
                        </span>
                    </template>
                </div>
                <figcaption class="text-2xs text-subtle">
                    {{ cloud ? t(`sandbox.recentlyDeleted.explainer.sample`) : t(`sandbox.recentlyDeleted.explainer.sampleAddresses`) }}
                </figcaption>
            </figure>
        </div>
    </InfoHint>
</template>
