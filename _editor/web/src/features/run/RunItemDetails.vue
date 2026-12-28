<!-- What a row on an Apps lane opens to: the whole description, in the sandbox its address, ports and Share, what it runs, and
     on a computer the log of its run there, followed while open. -->
<script setup lang="ts">
import { Button, Icon, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject } from "vue";
import FixWithAgent from "../../parts/fleet/FixWithAgent.vue";
import { RUN_ACTIONS } from "./runActions";
import type { RunItemView } from "./useRunItem";

const t = useT();

const { of } = defineProps<{ of: RunItemView }>();

const actions = inject(RUN_ACTIONS)!;
// A phone shows these over the row's presses, Share among them.
const { mobile } = useDevice();
const { job, inSandbox, built, about, fullAbout, command, logged, address, ports, share, lines, failedFix } = of;
// Under a phone's sheet the row's own line is out of sight, and was cut to one.
const words = computed(() => (mobile.value ? about.value : fullAbout.value));
</script>

<template>
    <div class="flex flex-col gap-2.5">
        <p v-if="words !== undefined" class="text-xs text-muted">{{ words }}</p>
        <p v-if="built !== undefined" class="text-2xs text-subtle"><span v-tooltip="built.tip">{{ built.words }}</span></p>
        <div v-if="address !== undefined" class="flex flex-col gap-1">
            <span class="text-2xs text-subtle">{{ t(`run.view.address`) }}</span>
            <div class="flex min-w-0 items-center gap-2">
                <code class="min-w-0 flex-1 truncate font-mono text-2xs text-content">{{ address }}</code>
                <Button v-if="!mobile" :label="t(`run.view.share`)" tier="quiet" size="small" @click="share($event.currentTarget)">
                    <template #icon><Icon name="share" class="mr-1.5 text-2xs" /></template>
                </Button>
            </div>
        </div>
        <div v-if="ports.length > 0" class="flex flex-col gap-1">
            <span class="text-2xs text-subtle">{{ t(`run.view.ports`, {}, ports.length) }}</span>
            <span class="font-mono text-2xs tabular-nums text-content">{{ ports.map((port) => `:${port}`).join(` `) }}</span>
        </div>
        <div v-if="command !== undefined" class="flex flex-col gap-1">
            <span class="text-2xs text-subtle">{{ inSandbox || job ? t(`run.view.runsCommand`) : t(`run.view.buildsCommand`) }}</span>
            <code class="whitespace-pre-wrap break-all font-mono text-2xs text-content">{{ command }}</code>
        </div>
        <div v-if="logged" class="flex flex-col gap-1">
            <span class="text-2xs text-subtle">{{ t(`run.view.log`) }}</span>
            <pre
                class="max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-canvas px-3 py-2 font-mono text-2xs text-content"
                aria-live="polite"
                >{{ lines.length === 0 ? t(`run.view.logEmpty`) : lines.join(`\n`) }}</pre
            >
            <p v-if="actions.log.failure.value !== undefined" class="text-2xs text-danger">{{ actions.log.failure.value }}</p>
            <div v-if="failedFix" class="flex justify-end"><FixWithAgent :fix="failedFix" /></div>
        </div>
    </div>
</template>
