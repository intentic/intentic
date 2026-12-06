<script setup lang="ts">
import type { IntenticOsBarStatus, IntenticOsStatus } from "@intentic/sandbox-contract/schemas/intentic-os";
import { Button, Notice, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, ref } from "vue";
import { osReboot, osStatus, osUpdate, type OsRunEnd } from "../desktopOs";
import { endSaidOf, restartOf, waitingVersionOf } from "../device/intenticOs/systemCard";
import { osPanelClose, osPanelSettings } from "./osPanel";

// A STAGED UPDATE, in the system bar's panel under its sign: which version waits, what a restart does to the sandboxes,
// and the restart itself, or later. The panel is the question, so the press is the yes: no dialog over it, which would
// take the focus and put the panel away. While it runs it says so until this computer goes down; if it does not finish,
// why, with This system (its log, the channel, going back) one press away.

const t = useT();
const { status } = defineProps<{ status: IntenticOsBarStatus | undefined }>();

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

const running = ref(false);
const end = ref<OsRunEnd | undefined>(undefined);
const failure = ref<string | undefined>(undefined);
const said = computed(() => endSaidOf(end.value));

const go = async (): Promise<void> => {
    if (running.value) {
        return;
    }
    running.value = true;
    end.value = undefined;
    failure.value = undefined;
    try {
        end.value = rollback.value ? await osReboot() : await osUpdate(true);
    } catch (error) {
        failure.value = String(error);
    } finally {
        running.value = false;
    }
};

const endWords = computed(() => {
    switch (said.value) {
        case `restarting`:
            return t(`desktop.os.restarting`);
        case `failed`:
            return t(`desktop.os.didntFinish.${end.value?.verb ?? `update`}`);
        case `timedOut`:
            return t(`desktop.os.timedOut`);
        case `notOs`:
            return t(`desktop.os.notOs`);
        case `busy`:
            return t(`desktop.os.busy`);
        default:
            return failure.value === undefined ? undefined : t(`desktop.os.didntStart`);
    }
});
const dismiss = (): void => {
    end.value = undefined;
    failure.value = undefined;
};
const goingDown = computed(() => running.value || said.value === `restarting`);
</script>

<template>
    <section class="flex flex-col gap-3" :aria-busy="running">
        <header class="flex items-start gap-2.5 text-sm">
            <Icon v-if="goingDown" name="spinner" spin class="shrink-0 text-link" />
            <Icon v-else name="arrow-circle-up" class="shrink-0 text-link" />
            <div class="min-w-0 flex-1">
                <h2 class="text-sm leading-tight font-semibold">{{ t(`desktop.os.panel.updateTitle`) }}</h2>
                <p class="mt-1 text-xs text-muted">{{ waiting }}</p>
            </div>
        </header>

        <!-- Going down: the restart is on its way, and nothing here can stop it. -->
        <p v-if="goingDown" class="text-xs text-content">
            {{ running ? t(rollback ? `desktop.os.running.reboot` : `desktop.os.running.updateApply`) : endWords }}
        </p>

        <template v-else>
            <p class="text-2xs text-subtle">{{ t(`desktop.os.restartNote`) }}</p>
            <Notice v-if="endWords" tone="warning" class="text-2xs" :dismiss-label="t(`ui.action.dismiss`)" @dismiss="dismiss">
                <span class="block font-medium">{{ endWords }}</span>
                <span v-if="end?.reason ?? failure" class="mt-0.5 block font-mono break-words">{{ end?.reason ?? failure }}</span>
            </Notice>
            <div class="flex items-center justify-end gap-2">
                <Button size="small" tier="quiet" :label="t(`desktop.os.panel.later`)" @click="osPanelClose" />
                <Button
                    size="small"
                    tier="accent"
                    :label="rollback ? t(`desktop.os.restartIntoPrevious`) : t(`desktop.os.restartToUpdate`)"
                    @click="go"
                >
                    <template #icon><Icon name="refresh" /></template>
                </Button>
            </div>
        </template>

        <!-- The rest of what This system holds (the log of a change that did not finish, the channel, the version before)
             is one press away, not repeated here. -->
        <div v-if="!goingDown" class="border-t border-line pt-1">
            <button type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` }, `-mb-1.5`)" @click="osPanelSettings(`system`)">
                <span>{{ t(`desktop.os.panel.systemSettings`) }}</span>
                <Icon name="chevron-right" class="shrink-0" />
            </button>
        </div>
    </section>
</template>
