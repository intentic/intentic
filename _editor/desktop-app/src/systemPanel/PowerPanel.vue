<script setup lang="ts">
import type { IntenticOsBarStatus } from "@intentic/sandbox-contract/schemas/intentic-os";
import { Button, Notice, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, onBeforeUnmount, useTemplateRef, watch } from "vue";
import { askToSleep, loadPower, power, restError, restScreen } from "../device/intenticOs/power";
import { dismissOsRun, loadOs, osQuestion, osRun, osRunEnd, osRunError, osState, restartOs, shutDownOs } from "../device/intenticOs/system";
import SettingFailure from "../systemSettings/SettingFailure.vue";
import PanelHead from "./PanelHead.vue";
import { POWER_ICONS, type PowerStanding, type PowerWay, powerStandingOf, powerWaysOf, restartIntoOf } from "./powerWays";
import { restarting } from "./restart";

// THE WAYS THIS COMPUTER STOPS, behind Power at the foot of the system's panel, on every machine (2026-12-30, the owner at a
// PC: "I don't know how to restart it except power button"; until then they were only at the foot of System settings, and then
// for a day a sign of their own on the bar): the screen off, asleep, restarted, off, lightest first. All but the screen off ask first, and the panel is then that question,
// so its yes is the press that does it. While this computer goes down it says so, and if it did not, why.

const t = useT();
const { status } = defineProps<{ status: IntenticOsBarStatus | undefined }>();
const emit = defineEmits<{ close: [] }>();

void loadPower();
void loadOs();

const ways = computed(() => powerWaysOf(power.value));
const into = computed(() => restartIntoOf(osState.value, status?.updateStaged === true));
const nameOf = (way: PowerWay): string => {
    switch (way) {
        case `rest`:
            return t(`desktop.os.power.darkNow`);
        case `sleep`:
            return t(`desktop.os.power.sleep`);
        case `shutdown`:
            return t(`desktop.os.settings.shutDown`);
        default:
            return into.value === `update`
                ? t(`desktop.os.restartToUpdate`)
                : into.value === `rollback`
                  ? t(`desktop.os.restartIntoPrevious`)
                  : t(`ui.action.restart`);
    }
};
// A restart the update's panel began is on its way as much as one of these.
const standing = computed<PowerStanding | undefined>(() =>
    restarting.value ? { kind: `going`, key: `desktop.os.restarting` } : powerStandingOf(osRun.value, osRunEnd.value, osRunError.value),
);

const root = useTemplateRef<HTMLElement>(`root`);
let pressed: PowerWay | undefined;
const press = async (way: PowerWay): Promise<void> => {
    pressed = way;
    if (way === `rest`) {
        await restScreen();
    } else if (way === `sleep`) {
        if (!(await askToSleep())) {
            return;
        }
    } else {
        // What a restart comes to (an update, the version before) is ic's to say, so it is asked first where it has not yet.
        if (osState.value === undefined) {
            await loadOs();
        }
        await (way === `restart` ? restartOs() : shutDownOs());
        return;
    }
    if (restError.value === undefined) {
        emit(`close`);
    }
};

// The keys go to the yes as the question comes, and back to the way that asked it once it is answered no.
watch(osQuestion, async (question) => {
    await nextTick();
    const at = question === undefined ? `[data-way="${pressed}"]` : `[data-yes]`;
    root.value?.querySelector<HTMLElement>(at)?.focus({ preventScroll: true });
});
// The keys are handed the first way as the panel opens (SystemPanel.vue), which is Restart until ic has said its power: they
// stay on the first as the screen off and sleep come in above it.
watch(ways, async (now, before) => {
    await nextTick();
    const active = document.activeElement;
    if (active instanceof HTMLElement && root.value?.contains(active) === true && active.dataset[`way`] === before[0] && now[0] !== before[0]) {
        root.value.querySelector<HTMLElement>(`[data-panel-focus]`)?.focus({ preventScroll: true, focusVisible: false });
    }
});
// Put away while it asks, the panel has said no.
onBeforeUnmount(() => osQuestion.value?.answer(false));
</script>

<template>
    <div ref="root" class="flex flex-col pb-1" :aria-busy="standing?.kind === `going`">
        <!-- Going down: nothing here can stop it. -->
        <p v-if="standing?.kind === `going`" class="flex items-center gap-2 px-1 py-1.5 text-xs text-content" role="status">
            <Icon name="spinner" spin class="shrink-0 text-link" aria-hidden="true" />
            {{ t(standing.key) }}
        </p>

        <div v-else-if="osQuestion" class="flex flex-col gap-3">
            <PanelHead :title="osQuestion.title" :note="osQuestion.body" />
            <div class="flex items-center justify-end gap-2">
                <Button size="small" tier="quiet" :label="t(`ui.action.cancel`)" @click="osQuestion.answer(false)" />
                <Button
                    size="small"
                    tier="accent"
                    :tone="osQuestion.destructive === true ? `danger` : undefined"
                    :label="osQuestion.ok"
                    data-yes
                    @click="osQuestion.answer(true)"
                />
            </div>
        </div>

        <template v-else>
            <Notice
                v-if="standing?.kind === `failed`"
                tone="warning"
                class="mb-2 text-2xs"
                :dismiss-label="t(`ui.action.dismiss`)"
                @dismiss="dismissOsRun"
            >
                <span class="block font-medium">{{ t(standing.key) }}</span>
                <span v-if="standing.reason" class="mt-0.5 block font-mono break-words">{{ standing.reason }}</span>
            </Notice>
            <SettingFailure
                class="mb-2"
                :model-value="restError?.reason"
                :title="restError?.of === `sleep` ? t(`desktop.os.power.didntSleep`) : t(`desktop.os.power.didntRest`)"
                @update:model-value="restError = undefined"
            />
            <PanelHead back class="pb-1" :title="t(`desktop.os.panel.power`)" />
            <button
                v-for="(way, index) in ways"
                :key="way"
                type="button"
                :class="ui.menuRow({ size: `md` }, `-mx-2 w-auto`)"
                :data-way="way"
                :data-panel-focus="index === 0 ? `` : undefined"
                @click="press(way)"
            >
                <span class="flex w-4 shrink-0 justify-center text-sm text-muted"><Icon :name="POWER_ICONS[way]" aria-hidden="true" /></span>
                <span class="min-w-0 flex-1 truncate">{{ nameOf(way) }}</span>
            </button>
        </template>
    </div>
</template>
