<!-- A rebuild the sandbox holds until a quiet moment (useRebuildWhenIdle.ts), beside the button that rebuilds now instead:
     what it waits on and the way out, that it is starting, or why it did not go through. -->
<script setup lang="ts">
import type { EnvironmentRebuildWait } from "@intentic/sandbox-contract/schemas/environment";
import { Button, Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import HoldLines from "../../../../parts/sandbox/HoldLines.vue";
import { useWaitLines } from "../../../../models/sandbox/quiet/useWaitLines";

const t = useT();

const props = defineProps<{
    wait: EnvironmentRebuildWait | undefined;
    /** The step beside it is the update that brings the rebuild too, so the wait is said in the update's words. */
    update?: boolean;
    /** What to say once it is handed over; absent where the caller already says it. */
    starting?: string | undefined;
}>();
const emit = defineEmits<{ stop: [] }>();

const lines = useWaitLines(() => props.wait);
</script>

<template>
    <div v-if="wait?.phase === `waiting`" class="flex flex-col gap-1 text-2xs text-muted" role="status">
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Icon name="clock" class="shrink-0" aria-hidden="true" />
            <span v-if="lines.length === 0">{{ t(`capabilities.hostRecreate.startingOnceIdle`) }}</span>
            <span v-else>{{ update ? t(`sandbox.autoUpdate.quietMoment`) : t(`capabilities.hostRecreate.quietMoment`) }}</span>
            <Button :label="update ? t(`ui.action.cancel`) : t(`capabilities.hostRecreate.stopWaiting`)" size="small" tier="quiet" @click="emit(`stop`)" />
        </div>
        <HoldLines v-if="lines.length > 0" :lines="lines" class="pl-5" />
    </div>
    <p v-else-if="wait?.phase === `rebuilding` && starting" class="text-2xs text-muted" role="status">{{ starting }}</p>
    <div v-else-if="wait?.phase === `failed`" class="flex flex-col gap-1">
        <Notice :of="{ tone: `warning`, title: t(`capabilities.hostRecreate.idleRebuildFailed`), detail: wait.message }" />
        <Button :label="t(`ui.action.dismiss`)" size="small" tier="quiet" class="self-start" @click="emit(`stop`)" />
    </div>
</template>
