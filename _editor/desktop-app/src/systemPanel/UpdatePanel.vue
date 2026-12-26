<script setup lang="ts">
import type { IntenticOsStatus } from "@intentic/sandbox-contract/schemas/intentic-os";
import { Button, Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, ref } from "vue";
import { osStatus } from "../desktopOs";
import { endSaidOf, restartOf, waitingVersionOf } from "../device/intenticOs/systemCard";
import PanelHead from "./PanelHead.vue";
import { forgetRestart, restartEnd, restartFailure, restartInto, restarting } from "./restart";

// A STAGED UPDATE, under its sign: which version waits, what a restart does to the sandboxes, and the restart itself, or later.
// The panel is the question, so the press is the yes: no dialog over it. While it runs it says so until this computer goes
// down; if it does not finish, why, with its log, the channel and going back one press away in System settings.

const t = useT();
const emit = defineEmits<{ close: [] }>();

/** What Intentic OS says of itself (`ic os status`, a `sudo bootc status`: a second or two): the version that waits. */
const system = ref<IntenticOsStatus | undefined>(undefined);
onMounted(async () => {
    try {
        system.value = (await osStatus()) ?? undefined;
    } catch (error) {
        console.error(`[os panel] this system's status could not be read:`, error);
    }
});

const version = computed(() => (system.value === undefined ? undefined : waitingVersionOf(system.value)));
// The bar's sign is for a staged update; a queued rollback outranks it once ic has said so (systemCard.ts `waitingOf`).
const restart = computed(() => (system.value === undefined ? `applyUpdate` : (restartOf(system.value) ?? `applyUpdate`)));
const rollback = computed(() => restart.value === `reboot`);
const waiting = computed(() => {
    if (rollback.value) {
        return version.value === undefined ? t(`desktop.os.waiting.rollback`) : t(`desktop.os.waiting.rollbackTo`, { version: version.value });
    }
    return version.value === undefined ? t(`desktop.os.waiting.update`) : t(`desktop.os.waiting.updateTo`, { version: version.value });
});

const said = computed(() => endSaidOf(restartEnd.value));
const why = computed(() => restartEnd.value?.reason ?? restartFailure.value);
const endWords = computed(() => {
    switch (said.value) {
        case `restarting`:
            return t(`desktop.os.restarting`);
        case `failed`:
            return t(`desktop.os.didntFinish.${restartEnd.value?.verb ?? `update`}`);
        case `timedOut`:
            return t(`desktop.os.timedOut`);
        case `notOs`:
            return t(`desktop.os.notOs`);
        case `busy`:
            return t(`desktop.os.busy`);
        default:
            return restartFailure.value === undefined ? undefined : t(`desktop.os.didntStart`);
    }
});
const goingDown = computed(() => restarting.value || said.value === `restarting`);
</script>

<template>
    <div class="flex flex-col gap-3 pb-1" :aria-busy="restarting">
        <PanelHead :title="t(`desktop.os.panel.updateTitle`)" :note="waiting" />

        <!-- Going down: the restart is on its way, and nothing here can stop it. -->
        <p v-if="goingDown" class="flex items-center gap-2 text-xs text-content">
            <Icon name="spinner" spin class="shrink-0 text-link" aria-hidden="true" />
            {{ restarting ? t(rollback ? `desktop.os.running.reboot` : `desktop.os.running.updateApply`) : endWords }}
        </p>

        <template v-else>
            <p class="text-2xs text-subtle">{{ t(`desktop.os.restartNote`) }}</p>
            <Notice v-if="endWords" tone="warning" class="text-2xs" :dismiss-label="t(`ui.action.dismiss`)" @dismiss="forgetRestart">
                <span class="block font-medium">{{ endWords }}</span>
                <span v-if="why" class="mt-0.5 block font-mono break-words">{{ why }}</span>
            </Notice>
            <div class="flex items-center justify-end gap-2">
                <Button size="small" tier="quiet" :label="t(`desktop.os.panel.later`)" @click="emit(`close`)" />
                <Button
                    size="small"
                    tier="accent"
                    :label="rollback ? t(`desktop.os.restartIntoPrevious`) : t(`desktop.os.restartToUpdate`)"
                    @click="restartInto(rollback)"
                >
                    <template #icon><Icon name="refresh" /></template>
                </Button>
            </div>
        </template>
    </div>
</template>
