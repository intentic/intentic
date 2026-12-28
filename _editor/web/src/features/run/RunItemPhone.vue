<!-- One app on an Apps lane on a phone: its name, what is true of it, and the one press it is there for: Run, or once it runs
     its Preview or its screen, and Restart while work has landed since its build. A tap on the row opens the rest in a
     sheet: its details over every press, each by name. -->
<script setup lang="ts">
import { type ActionItem, ActionSheet, Button, type ButtonTier, Icon, Row, toneDot, toneInk, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, ref } from "vue";
import { placeName } from "./apps/appWords";
import { RUN_ACTIONS } from "./runActions";
import RunItemDetails from "./RunItemDetails.vue";
import type { RunBlock } from "./runLanes";
import type { RunItemView } from "./useRunItem";

const t = useT();

const { of, block, showRepo, showPlace } = defineProps<{
    of: RunItemView;
    /** Why the lane's computer cannot take a press now. */
    block: RunBlock | undefined;
    /** Under "All repositories" a name alone does not say whose it is. */
    showRepo: boolean;
    /** Outside its lane, whose head says it, the row says where it runs. */
    showPlace?: boolean;
}>();

const actions = inject(RUN_ACTIONS)!;
const { item, place, device, job, inSandbox, row, name, state, built, line, up, again, sandboxBusy, pending, stopping, stoppable, canRun, hasTerminal } = of;
const { sandboxStoppable, runOnComputer, stopOnComputer, openTerminal, open, opens, address, ports, share } = of;

interface Press extends ActionItem {
    /** What it does, to whom: the row's press says only the verb. */
    readonly says: string;
    readonly tier: ButtonTier;
    readonly loading?: boolean;
}

const sandboxPresses = computed((): Press[] => {
    const app = row.value;
    if (app === undefined) {
        return [];
    }
    if (item.value.state === `idle`) {
        const starting = sandboxBusy.value || app.sandbox === undefined;
        const says = t(`run.view.runInSandbox`, { target: name.value });
        return [{ id: `run`, label: t(`run.view.run`), says, icon: `play`, tier: `quiet`, disabled: starting, loading: starting, run: () => void actions.runInSandbox(item.value) }];
    }
    return [
        { id: `preview`, label: t(`run.view.preview`), says: `${t(`run.view.preview`)}: ${name.value}`, icon: `eye`, tier: `boring`, run: () => actions.show(app) },
        ...(address.value === undefined && ports.value.length === 0
            ? []
            : [{ id: `share`, label: t(`run.view.share`), says: t(`run.view.share`), icon: `share`, tier: `quiet`, run: (from) => void share(from) } satisfies Press]),
        ...(sandboxStoppable.value
            ? [{ id: `stop`, label: t(`ui.action.stop`), says: t(`ui.action.stop`), icon: `stop`, tier: `quiet`, danger: true, disabled: sandboxBusy.value, run: () => actions.stopInSandbox(app) } satisfies Press]
            : []),
    ];
});

// On a computer the first is what the row is there for now: Run while it is down, Restart while it is behind, else its screen.
const computerPresses = computed((): Press[] => {
    if (block !== undefined && !job.value) {
        return [];
    }
    const on = { target: name.value, device: device.value };
    const behind = up.value && built.value?.warns !== undefined;
    const start: Press[] = canRun.value
        ? [
              {
                  id: `run`,
                  label: again.value ? t(`run.view.restart`) : t(`run.view.run`),
                  says: again.value ? t(`run.view.restartOn`, on) : t(`run.view.runOn`, on),
                  icon: again.value ? `refresh` : `play`,
                  tier: behind ? `accent` : `quiet`,
                  disabled: stopping.value || pending.value,
                  loading: pending.value,
                  run: runOnComputer,
              },
          ]
        : [];
    const see: Press[] = up.value
        ? [{ id: `screen`, label: t(`run.view.screen`), says: t(`run.view.screenTip`, on), icon: `screen`, tier: `boring`, run: () => actions.showScreen(place.value) }]
        : [];
    const terminal: Press[] = hasTerminal.value
        ? [{ id: `terminal`, label: t(`run.view.terminal`), says: job.value ? `${t(`run.view.terminal`)}: ${name.value}` : t(`run.view.terminalTip`, on), icon: `terminal`, tier: `quiet`, run: openTerminal }]
        : [];
    const stop: Press[] = stoppable.value
        ? [{ id: `stop`, label: t(`ui.action.stop`), says: t(`run.view.stopOn`, on), icon: `stop`, tier: `quiet`, danger: true, disabled: stopping.value, run: stopOnComputer }]
        : [];
    return behind || !again.value ? [...start, ...see, ...terminal, ...stop] : [...see, ...terminal, ...start, ...stop];
});

const presses = computed(() => (inSandbox.value ? sandboxPresses.value : computerPresses.value));
const main = computed(() => presses.value[0]);
const more = computed(() => opens.value || presses.value.length > 1);
const from = ref<HTMLElement>();
</script>

<template>
    <Row :header-button="more" :interactive="more" one-line :data-run-row="name" @header-click="open = true">
        <template #title>
            <span class="flex min-w-0 items-baseline gap-2">
                <span class="min-w-0 truncate font-mono">{{ name }}</span>
                <span v-if="showRepo && item.repo !== undefined" class="shrink-0 text-2xs font-normal text-subtle">{{ item.repo }}</span>
                <Icon v-if="!inSandbox && row?.isolated" name="shield" class="shrink-0 text-2xs text-subtle" role="img" :aria-label="t(`run.view.isolated`)" />
            </span>
        </template>
        <template v-if="state !== undefined || line !== undefined" #description>
            <span class="flex min-w-0 items-center gap-1.5">
                <template v-if="state !== undefined">
                    <span :class="toneDot(state.tone, `size-1.5 shrink-0 rounded-full`)" aria-hidden="true" />
                    <span class="min-w-0 shrink-0 max-w-full truncate" :class="toneInk(state.tone)">{{ state.words }}</span>
                </template>
                <span v-if="showPlace" class="max-w-32 shrink-0 truncate" data-run-place>{{ placeName(place) }}</span>
                <span v-if="built?.warns !== undefined" class="min-w-0 truncate" :class="toneInk(`warning`)">{{ built.warns }}</span>
                <span v-else-if="line !== undefined" class="min-w-0 truncate">{{ line }}</span>
            </span>
        </template>
        <template #control>
            <Button
                v-if="main"
                :tier="main.tier"
                size="small"
                :label="main.label"
                :aria-label="main.says"
                :disabled="main.disabled"
                :loading="main.loading"
                @click="main.run($event.currentTarget)"
            />
            <button
                v-if="more"
                ref="from"
                type="button"
                :class="ui.iconButton({ size: `md` })"
                :aria-label="t(`ui.action.moreActions`)"
                aria-haspopup="menu"
                :aria-expanded="open"
                @click="open = true"
            >
                <Icon name="ellipsis" />
            </button>
            <!-- A row with nothing more to it keeps the ⋯'s room, so every Run stands in one column. -->
            <span v-else class="size-7 shrink-0" aria-hidden="true" />
        </template>
    </Row>
    <ActionSheet v-if="more" v-model="open" :actions="presses" :header="name" :from="from">
        <RunItemDetails :of="of" class="px-3 pb-2" />
    </ActionSheet>
</template>
