<!-- One app on an Apps lane: running, starting, fallen over, or ready to start there. One line in three columns, so a
     lane is read down any of them: its name, what is true of it (its state and how it runs, or what it is), its presses.
     Where the pane is too narrow for them the second goes under the first. Among other places' apps, the second starts with
     the place it runs on. Open, its details (RunItemDetails.vue). A phone
     draws the same app its own way (RunItemPhone.vue). -->
<script setup lang="ts">
import { Button, DisclosureRow, Icon, toneDot, toneInk, ui, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject } from "vue";
import { placeGlyph, placeName } from "./apps/appWords";
import { APPS_STATE } from "./apps/useNativeApps";
import { RUN_ACTIONS } from "./runActions";
import RunItemDetails from "./RunItemDetails.vue";
import RunItemPhone from "./RunItemPhone.vue";
import type { RunBlock, RunItem } from "./runLanes";
import { useRunItem } from "./useRunItem";

const t = useT();

const { place, block, item, showRepo, showPlace } = defineProps<{
    /** The lane's place: SANDBOX or the computer's id. */
    place: string;
    /** Why the lane's computer cannot take a run now; its rows keep their Stop. */
    block: RunBlock | undefined;
    item: RunItem;
    /** Under "All repositories" a name alone does not say whose it is. */
    showRepo: boolean;
    /** Outside its lane, whose head says it, the row says where it runs. */
    showPlace?: boolean;
}>();

const actions = inject(RUN_ACTIONS)!;
const { mobile } = useDevice();
const apps = inject(APPS_STATE, undefined);
const it = useRunItem({ place: () => place, item: () => item }, actions);
const { device, row, job, inSandbox, name, state, built, line, up, again, sandboxBusy, pending, stopping, stoppable, canRun, hasTerminal } = it;
const { sandboxStoppable, runOnComputer, stopOnComputer, openTerminal, open, opens } = it;

// What the lane's computer cannot take now; a job takes nothing of it.
const blocked = computed(() => block !== undefined && !job.value);

// The state's point, drawn before its words and out of the line, so the words keep the name's baseline.
const POINT = `absolute top-1/2 left-0 size-1.5 -translate-y-1/2 rounded-full`;
</script>

<template>
    <RunItemPhone v-if="mobile" :of="it" :block="block" :show-repo="showRepo" :show-place="showPlace" />
    <DisclosureRow v-else v-model:open="open" :disabled="!opens">
        <template #title>
            <!-- It fills the row and asks for 11rem of it, a described row's own floor: measured by its text instead, a long
                 description would push the presses onto a line of their own on a phone. -->
            <span class="flex w-44 max-w-full min-w-full flex-col gap-x-5 gap-y-1 @3xl:flex-row @3xl:items-center">
                <span class="flex min-w-0 items-baseline gap-2 @3xl:shrink-0" :class="showRepo ? `@3xl:w-52` : `@3xl:w-44`">
                    <span v-tooltip.overflow="name" class="min-w-0 truncate font-mono">{{ name }}</span>
                    <span v-if="showRepo && item.repo !== undefined" class="shrink-0 text-2xs font-normal text-subtle">{{ item.repo }}</span>
                    <Icon
                        v-if="!inSandbox && row?.isolated"
                        v-tooltip="t(`run.view.isolated`)"
                        name="shield"
                        class="shrink-0 text-2xs text-subtle"
                        role="img"
                        :aria-label="t(`run.view.isolated`)"
                    />
                </span>
                <!-- Two lines of what it is fit the height one line of name takes, so a long description is read, not opened. -->
                <span class="flex min-w-0 flex-1 items-baseline gap-2.5 text-2xs leading-tight font-normal text-muted">
                    <span v-if="showPlace" class="relative max-w-40 shrink-0 truncate pl-5 @3xl:w-32" data-run-place>
                        <Icon :name="placeGlyph(place, apps)" class="absolute top-1/2 left-0 -translate-y-1/2 text-xs" />{{ placeName(place) }}
                    </span>
                    <span v-if="state !== undefined" class="relative shrink-0 pl-3" :class="toneInk(state.tone)">
                        <span :class="toneDot(state.tone, POINT)" aria-hidden="true" />{{ state.words }}
                    </span>
                    <span v-if="built?.warns !== undefined" v-tooltip="built.tip" class="shrink-0" :class="toneInk(`warning`)">{{ built.warns }}</span>
                    <span
                        v-if="line !== undefined"
                        v-tooltip.overflow="line"
                        class="min-w-0"
                        :class="open ? `` : [state === undefined ? `line-clamp-2` : `truncate`, showPlace && built?.warns !== undefined && `@max-3xl:hidden`]"
                        >{{ line }}</span
                    >
                </span>
            </span>
        </template>

        <template #control>
            <!-- In the sandbox: Run, or once it runs, Stop (while something can stop it) and its Preview. -->
            <template v-if="inSandbox && row !== undefined">
                <template v-if="item.state !== `idle`">
                    <Button
                        v-if="sandboxStoppable"
                        :label="t(`ui.action.stop`)"
                        tier="quiet"
                        size="small"
                        :disabled="sandboxBusy"
                        @click="actions.stopInSandbox(row)"
                    />
                    <Button :label="t(`run.view.preview`)" tier="boring" size="small" @click="actions.show(row)">
                        <template #icon><Icon name="eye" class="mr-1.5 text-2xs" /></template>
                    </Button>
                </template>
                <!-- Repeated down the list, so quiet: a column of boxes would outshout the names. -->
                <Button
                    v-else
                    :label="t(`run.view.run`)"
                    :aria-label="t(`run.view.runInSandbox`, { target: name })"
                    :title="t(`run.view.runTipSandbox`)"
                    tier="quiet"
                    size="small"
                    :disabled="row.sandbox === undefined || sandboxBusy"
                    :loading="sandboxBusy || row.sandbox === undefined"
                    @click="actions.runInSandbox(item)"
                >
                    <template #icon><Icon name="play" class="mr-1.5 text-2xs" /></template>
                </Button>
            </template>
            <!-- On a computer: Run, or once it runs there, its screen, Stop and Restart; the terminal it runs in, while there
                 is one. A job at work has its terminal and Stop. -->
            <template v-else-if="!inSandbox">
                <button
                    v-if="up"
                    v-tooltip="t(`run.view.screen`)"
                    type="button"
                    :class="ui.iconButton()"
                    :aria-label="t(`run.view.screenTip`, { target: name, device: place })"
                    :disabled="block !== undefined"
                    @click="actions.showScreen(place)"
                >
                    <Icon name="screen" class="text-xs" />
                </button>
                <button
                    v-if="hasTerminal"
                    v-tooltip="t(`run.view.terminal`)"
                    type="button"
                    :class="ui.iconButton()"
                    :aria-label="job ? `${t(`run.view.terminal`)}: ${name}` : t(`run.view.terminalTip`, { device: place })"
                    :disabled="blocked"
                    @click="openTerminal"
                >
                    <Icon name="terminal" class="text-xs" />
                </button>
                <Button
                    v-if="stoppable"
                    :label="t(`ui.action.stop`)"
                    :aria-label="t(`run.view.stopOn`, { target: name, device })"
                    :title="job ? undefined : t(`run.view.stopTip`, { device: place })"
                    tier="quiet"
                    size="small"
                    :disabled="blocked"
                    :loading="stopping"
                    @click="stopOnComputer"
                >
                    <template #icon><Icon name="stop" class="mr-1.5 text-2xs" /></template>
                </Button>
                <!-- A run built before work landed is the one row asking for a press: its Restart is the fix, so it lights. -->
                <Button
                    v-if="canRun"
                    :label="again ? t(`run.view.restart`) : t(`run.view.run`)"
                    :aria-label="again ? t(`run.view.restartOn`, { target: name, device }) : t(`run.view.runOn`, { target: name, device })"
                    :title="job ? undefined : again ? t(`run.view.restartTip`, { device: place }) : t(`run.view.runTip`, { device: place })"
                    :tier="up && built?.warns !== undefined ? `accent` : `quiet`"
                    size="small"
                    :disabled="blocked || stopping"
                    :loading="pending"
                    @click="runOnComputer"
                >
                    <template #icon><Icon :name="again ? `refresh` : `play`" class="mr-1.5 text-2xs" /></template>
                </Button>
            </template>
            <!-- A row with nothing to open keeps the chevron's room, so every Run stands in one column. -->
            <span v-if="!opens" class="w-[1em] shrink-0 text-2xs" aria-hidden="true" />
        </template>

        <!-- Open: the whole description, its address and ports in the sandbox, what it runs here, then on a computer the log of
             its run there, followed while open. -->
        <template #below>
            <RunItemDetails :of="it" class="pb-1" />
        </template>
    </DisclosureRow>
</template>
