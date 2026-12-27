<!-- THE STEP THAT PUTS AN APPROVED CHANGE INTO A SANDBOX A DEVICE RUNS, drawn alike on the Environment card and on an
     environment need's card in the chat, so pressing it in either place is the same press. Where the change only adds
     steps and the machine can (liveApply.ts), applying it to the running sandbox is THE step: one bright button, with the
     rebuild a quiet alternative in the same row, never a second block under it that reads as an equal choice. Applying
     restarts nothing, so it asks no confirmation. A refused apply says why and lights the rebuild as
     the way on. Where the change cannot go in live, the rebuild is the step alone (HostRecreate), its confirmation saying
     what it costs. With a newer release waiting as well, the step is the update that brings both (useOneSwap.ts), alone:
     neither an apply nor a rebuild beside it to choose between, and nothing to press while it downloads. Every state reads
     back off /environment, so a page reopened mid-apply draws the same thing.

     ONE LINE, THEN ONE PICTURE OF IT GOING (2026-12-27): what the step does (`#lead`, the card's words) with its button at the
     line's end, and once pressed the whole line gives way to how far it is. Nothing here spins beside something else that
     does, and nothing offers a step that is already being taken. -->
<script setup lang="ts">
import { Button, formatElapsed, Notice } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, useId, type VNode } from "vue";
import { downloadPercent, downloadStep } from "../../../../models/sandbox/preparingUpdate";
import { useOneSwap } from "../../../../models/sandbox/environment/useOneSwap";
import StepRow from "../../../../parts/sandbox/StepRow.vue";
import StepWait from "../../../../parts/sandbox/StepWait.vue";
import UpdateDownloadProgress from "../../../../parts/sandbox/UpdateDownloadProgress.vue";
import HostRecreate from "./HostRecreate.vue";
import { useLiveApply } from "./useLiveApply";

const props = defineProps<{
    slug: string;
    // The approved overlay waiting to go in.
    hash: string;
    // What it adds, by name, for the words that say what a press brings; empty with nothing to name.
    names?: string;
    // A tier down, while a decision waits above it (a proposal to approve first, which changes what this puts in).
    deferred?: boolean;
}>();
const slots = defineSlots<{
    /** What the step does, at the start of its line (StepLead.vue); a caller that said it already leaves it out. */
    lead?: () => VNode[];
}>();

const t = useT();
const { offered, wait, asking, swapping, rebuilding, apply, dismiss } = useLiveApply(() => props.slug);
const askFailure = asking.failure;
const applying = computed(() => wait.value?.phase === `rebuilding` || asking.busy.value);
const failed = computed(() => (wait.value?.phase === `failed` ? wait.value : undefined));
// Apply is the step while it can be taken: offered, not under way already, not refused, and no rebuild already
// replacing the container.
const live = computed(() => offered.value && !applying.value && failed.value === undefined && !rebuilding.value);

// The one restart that brings a newer release with it.
const { swap, hash: swapHash, version, staged, downloading, preparing } = useOneSwap();
// The release is on its way to the device by itself: the step keeps its words and has no press until it is in.
const arriving = computed(() => downloading.value && !applying.value && !rebuilding.value);
// Going in now, by either way: how far it is stands in the step's place.
const underway = computed(() => applying.value || swapping.value);

// How long the device has been at it: a model download runs for minutes, and a bar without an end cannot tell a long build
// from a stuck one.
const now = useNow(applying, 1000);
const elapsed = computed(() => formatElapsed(Math.max(0, Math.round((now.value - (wait.value?.requestedAt ?? now.value)) / 1000))));
const press = (): Promise<void> => apply(props.hash, t(`sandbox.environmentCard.applyingNow`), t(`sandbox.environmentCard.applyDidntGoThrough`));

// Where the rebuild draws its log and how it ended: under the row, at the column's width, never squeezed beside Apply.
const seat = `apply-step-${useId()}`;
</script>

<template>
    <div class="flex flex-col gap-3" data-executor="device-step">
        <Notice v-if="failed" :of="{ tone: `warning`, title: t(`sandbox.environmentCard.applyFailed`), detail: failed.message }" />
        <!-- Hidden rather than gone while it runs: the button in it is what draws the run in the seat below. -->
        <StepRow v-if="slots.lead || !arriving" :class="underway && `hidden`">
            <template v-if="slots.lead" #lead><slot name="lead" /></template>
            <template v-if="!arriving" #default>
                <Button v-if="live" :tier="deferred ? `quiet` : `accent`" size="small" :label="t(`sandbox.environmentCard.applyNow`)" data-step="apply" @click="press">
                    <template v-if="!deferred" #icon><Icon name="plus-circle" /></template>
                </Button>
                <HostRecreate
                    v-else-if="swap"
                    :slug="slug"
                    :hash="swapHash"
                    action="Update"
                    :version="version"
                    :ready="staged"
                    :brings="names ?? ``"
                    bare
                    :text="deferred"
                    :output-to="`#${seat}`"
                />
                <HostRecreate
                    v-if="!applying && !swap"
                    :slug="slug"
                    :hash="hash"
                    action="Rebuild"
                    bare
                    :text="deferred || live"
                    :label="live ? t(`sandbox.environmentCard.rebuildInstead`) : undefined"
                    :output-to="`#${seat}`"
                />
                <Button v-if="failed" :label="t(`ui.action.dismiss`)" size="small" tier="quiet" @click="dismiss" />
            </template>
        </StepRow>
        <!-- What tells the two apart, said once, while both are on offer; a card's own words say it already. -->
        <p v-if="live && !slots.lead" class="text-2xs text-subtle">{{ t(`sandbox.environmentCard.applyCost`) }}</p>
        <StepWait
            v-if="applying"
            :headline="names ? t(`sandbox.environmentCard.applyingNames`, { names }) : t(`sandbox.environmentCard.applyingNow`)"
            :figure="elapsed"
            :note="t(`sandbox.environmentCard.applyCost`)"
            data-step="applying"
        />
        <UpdateDownloadProgress v-else-if="arriving" :step="downloadStep(preparing)" :percent="downloadPercent(preparing)" :version="version" data-step="downloading" />
        <Notice v-if="askFailure" :of="askFailure" />
        <!-- `contents`: nothing here adds no gap to the column. -->
        <div :id="seat" class="contents" />
    </div>
</template>
