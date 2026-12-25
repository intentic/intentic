<!-- THE STEP THAT PUTS AN APPROVED CHANGE INTO A SANDBOX A DEVICE RUNS, drawn alike on the Environment card and on an
     environment need's card in the chat, so pressing it in either place is the same press. Where the change only adds
     steps and the machine can (liveApply.ts), applying it to the running sandbox is THE step: one bright button, with the
     rebuild a quiet alternative in the same row, never a second block under it that reads as an equal choice. Applying
     restarts nothing, so it asks no confirmation; its one spinner is its own button's, which counts the minutes the
     device's build takes, and nothing else may be pressed meanwhile. A refused apply says why and lights the rebuild as
     the way on. Where the change cannot go in live, the rebuild is the step alone (HostRecreate), its confirmation saying
     what it costs. With a newer release waiting as well, the step is the update that brings both (useOneSwap.ts), alone:
     neither an apply nor a rebuild beside it to choose between, and nothing to press while it downloads. Every state reads back off /environment, so a page reopened mid-apply draws the same thing. -->
<script setup lang="ts">
import { Button, formatElapsed, Notice } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, useId } from "vue";
import { useOneSwap } from "../../../../models/sandbox/environment/useOneSwap";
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

const t = useT();
const { offered, wait, asking, rebuilding, apply, dismiss } = useLiveApply(() => props.slug);
const askFailure = asking.failure;
const applying = computed(() => wait.value?.phase === `rebuilding` || asking.busy.value);
const failed = computed(() => (wait.value?.phase === `failed` ? wait.value : undefined));
// Apply is the step while it can be taken: offered, not under way already, not refused, and no rebuild already
// replacing the container.
const live = computed(() => offered.value && !applying.value && failed.value === undefined && !rebuilding.value);

// The one restart that brings a newer release with it.
const { swap, hash: swapHash, staged, downloading } = useOneSwap();

// How long the device has been at it, on the button that started it: a model download runs for minutes, and a spinner
// alone cannot tell a long build from a stuck one.
const now = useNow(applying, 1000);
const elapsed = computed(() => formatElapsed(Math.max(0, Math.round((now.value - (wait.value?.requestedAt ?? now.value)) / 1000))));
const press = (): Promise<void> => apply(props.hash, t(`sandbox.environmentCard.applyingNow`), t(`sandbox.environmentCard.applyDidntGoThrough`));

// Where the rebuild draws its log and how it ended: under the row, at the column's width, never squeezed beside Apply.
const seat = `apply-step-${useId()}`;
</script>

<template>
    <div class="flex flex-col gap-2" data-executor="device-step">
        <Notice v-if="failed" :of="{ tone: `warning`, title: t(`sandbox.environmentCard.applyFailed`), detail: failed.message }" />
        <div class="flex flex-wrap items-center gap-2">
            <Button
                v-if="live || applying"
                :tier="deferred ? `quiet` : `accent`"
                size="small"
                :label="applying ? t(`sandbox.environmentCard.applyingFor`, { elapsed }) : t(`sandbox.environmentCard.applyNow`)"
                :loading="applying"
                :disabled="applying"
                data-step="apply"
                @click="press"
            >
                <template v-if="!deferred" #icon><Icon name="plus-circle" /></template>
            </Button>
            <!-- One thing at a time: while the apply runs, the swap that would replace its container is not offered. -->
            <Button
                v-else-if="downloading && !rebuilding"
                :tier="deferred ? `quiet` : `accent`"
                size="small"
                :label="t(`sandbox.sandboxUpdateCard.updateDownloading`)"
                loading
                disabled
                data-step="downloading"
            />
            <HostRecreate
                v-else-if="swap"
                :slug="slug"
                :hash="swapHash"
                action="Update"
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
        </div>
        <!-- What tells the two apart, said once, while both are on offer. -->
        <p v-if="live" class="text-2xs text-subtle">{{ t(`sandbox.environmentCard.applyCost`) }}</p>
        <Notice v-if="askFailure" :of="askFailure" />
        <!-- `contents`: nothing here adds no gap to the column. -->
        <div :id="seat" class="contents" />
    </div>
</template>
