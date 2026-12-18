<!-- In place of a lazy view or hub section whose chunk was never kept for an outage. Where the desktop app can open this
     computer's sandboxes (every view bundled), that is the way on; the view also loads by itself once Intentic answers
     (viewChunk.ts beside it). -->
<script setup lang="ts">
import { Button, Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { openThisComputersSandboxes, thisComputerOffered } from "../../app/environments/thisComputer";

const { retry } = defineProps<{
    readonly retry?: (() => void) | undefined;
}>();

const t = useT();
const thisComputer = thisComputerOffered();
</script>

<template>
    <Notice
        :of="{ tone: `warning`, title: t(`setup.platformUnavailable.intenticIsntReachable`), detail: t(`common.viewChunk.loadsWhenBack`) }"
        icon="cloud"
    >
        <template #actions>
            <Button
                v-if="thisComputer"
                size="small"
                tier="boring"
                :label="t(`setup.platformUnavailable.useThisComputer`)"
                @click="openThisComputersSandboxes()"
            />
            <Button v-if="retry !== undefined" size="small" tier="quiet" :label="t(`ui.action.tryAgain`)" @click="retry()" />
        </template>
    </Notice>
</template>
