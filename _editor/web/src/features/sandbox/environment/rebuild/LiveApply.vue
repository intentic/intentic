<!-- "Apply now (no restart)": the approved change put into the running sandbox by the machine that runs it
     (`ic sandbox apply`), offered first on the device lane where it can be (liveApply.ts), with "Rebuild now" kept a tier
     below for everything else. No confirmation: it restarts nothing and cuts nobody off, which the line under it says,
     with the one thing it does not reach (terminals already open keep their environment variables). Its progress and a
     refusal read back off /environment, so a page reopened mid-apply still shows it. -->
<script setup lang="ts">
import { Button, Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useLiveApply } from "./useLiveApply";

const props = defineProps<{
    slug: string;
    // The approved overlay waiting for a rebuild.
    hash: string;
    // A tier down, while a proposal waits to be decided first.
    text?: boolean;
}>();

const t = useT();
const { wait, asking, apply, dismiss } = useLiveApply(() => props.slug);
const askFailure = asking.failure;
const applying = computed(() => wait.value?.phase === `rebuilding` || asking.busy.value);
const press = (): Promise<void> => apply(props.hash, t(`sandbox.environmentCard.applyingNow`), t(`sandbox.environmentCard.applyDidntGoThrough`));
</script>

<template>
    <div class="flex flex-col gap-2" data-executor="live-apply">
        <div class="flex flex-wrap items-center gap-2">
            <Button :tier="text ? `quiet` : `accent`" size="small" :label="t(`sandbox.environmentCard.applyNow`)" :disabled="applying" :loading="applying" @click="press">
                <template v-if="!text" #icon><Icon name="plus-circle" /></template>
            </Button>
        </div>
        <p v-if="applying" class="flex items-center gap-1.5 text-2xs text-muted" role="status">
            <Icon name="spinner" spin class="shrink-0" aria-hidden="true" />{{ t(`sandbox.environmentCard.applying`) }}
        </p>
        <div v-else-if="wait?.phase === `failed`" class="flex flex-col gap-1">
            <Notice :of="{ tone: `warning`, title: t(`sandbox.environmentCard.applyFailed`), detail: wait.message }" />
            <Button :label="t(`ui.action.dismiss`)" size="small" tier="quiet" class="self-start" @click="dismiss" />
        </div>
        <Notice v-else-if="askFailure" :of="askFailure" />
        <p v-else class="text-2xs text-subtle">{{ t(`sandbox.environmentCard.applyCost`) }}</p>
    </div>
</template>
