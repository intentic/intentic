import type { ButtonTier, IconName } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, type ComputedRef } from "vue";
import type { RunActions } from "../runActions";
import type { RunBlock } from "../runLanes";
import type { RunItemView } from "../useRunItem";

// WHAT AN APP TAKES ON ONE PLACE, the press it is there for now first: Run while it is down, once it runs there its
// preview or its screen, and Restart while work has landed since its build. The rest after it, each by name.

export interface SpotPress {
    readonly id: `run` | `preview` | `share` | `stop` | `screen` | `terminal`;
    readonly label: string;
    // What it does, to whom: the button says only the verb.
    readonly says: string;
    // What happens on a press of it, where the verb leaves that open.
    readonly tip?: string | undefined;
    readonly icon: IconName;
    readonly tier: ButtonTier;
    readonly disabled?: boolean;
    readonly loading?: boolean;
    readonly run: (from: HTMLElement | undefined) => void;
}

export function useSpotPresses(of: RunItemView, block: () => RunBlock | undefined, actions: RunActions): ComputedRef<readonly SpotPress[]> {
    const t = useT();
    const { item, place, device, job, inSandbox, row, name, built, up, again, sandboxBusy, pending, stopping, stoppable, canRun, hasTerminal } = of;
    const { sandboxStoppable, runOnComputer, stopOnComputer, openTerminal, address, ports, share } = of;

    const inTheSandbox = computed((): SpotPress[] => {
        const app = row.value;
        if (app === undefined) {
            return [];
        }
        if (item.value.state === `idle`) {
            const starting = sandboxBusy.value || app.sandbox === undefined;
            return [
                {
                    id: `run`,
                    label: t(`run.view.run`),
                    says: t(`run.view.runInSandbox`, { target: name.value }),
                    tip: t(`run.view.runTipSandbox`),
                    icon: `play`,
                    tier: `boring`,
                    disabled: starting,
                    loading: starting,
                    run: () => void actions.runInSandbox(item.value),
                },
            ];
        }
        const stop: SpotPress[] = sandboxStoppable.value
            ? [{ id: `stop`, label: t(`ui.action.stop`), says: `${t(`ui.action.stop`)}: ${name.value}`, icon: `stop`, tier: `quiet`, disabled: sandboxBusy.value, run: () => actions.stopInSandbox(app) }]
            : [];
        const shares: SpotPress[] =
            address.value === undefined && ports.value.length === 0
                ? []
                : [{ id: `share`, label: t(`run.view.share`), says: `${t(`run.view.share`)}: ${name.value}`, icon: `share`, tier: `quiet`, run: (from) => void share(from) }];
        return [
            { id: `preview`, label: t(`run.view.preview`), says: `${t(`run.view.preview`)}: ${name.value}`, icon: `eye`, tier: `boring`, run: () => actions.show(app) },
            ...stop,
            ...shares,
        ];
    });

    const onComputer = computed((): SpotPress[] => {
        // A job works from here, and takes nothing of its computer.
        if (block() !== undefined && !job.value) {
            return [];
        }
        const on = { target: name.value, device: device.value };
        const behind = up.value && built.value?.warns !== undefined;
        const tip = again.value ? t(`run.view.restartTip`, { device: place.value }) : t(`run.view.runTip`, { device: place.value });
        const start: SpotPress[] = canRun.value
            ? [
                  {
                      id: `run`,
                      label: again.value ? t(`run.view.restart`) : t(`run.view.run`),
                      says: again.value ? t(`run.view.restartOn`, on) : t(`run.view.runOn`, on),
                      tip: job.value ? undefined : tip,
                      icon: again.value ? `refresh` : `play`,
                      // A run built before work landed is the one asking for a press: its Restart is the fix, so it lights.
                      tier: behind ? `accent` : again.value ? `quiet` : `boring`,
                      disabled: stopping.value || pending.value,
                      loading: pending.value,
                      run: runOnComputer,
                  },
              ]
            : [];
        const see: SpotPress[] = up.value
            ? [{ id: `screen`, label: t(`run.view.screen`), says: t(`run.view.screenTip`, on), icon: `screen`, tier: `boring`, run: () => actions.showScreen(place.value) }]
            : [];
        const terminal: SpotPress[] = hasTerminal.value
            ? [
                  {
                      id: `terminal`,
                      label: t(`run.view.terminal`),
                      says: job.value ? `${t(`run.view.terminal`)}: ${name.value}` : t(`run.view.terminalTip`, on),
                      icon: `terminal`,
                      tier: up.value ? `quiet` : `boring`,
                      run: openTerminal,
                  },
              ]
            : [];
        const stop: SpotPress[] = stoppable.value
            ? [
                  {
                      id: `stop`,
                      label: t(`ui.action.stop`),
                      says: t(`run.view.stopOn`, on),
                      tip: job.value ? undefined : t(`run.view.stopTip`, { device: place.value }),
                      icon: `stop`,
                      tier: `quiet`,
                      disabled: stopping.value,
                      loading: stopping.value,
                      run: stopOnComputer,
                  },
              ]
            : [];
        return behind || !again.value ? [...start, ...see, ...terminal, ...stop] : [...see, ...terminal, ...start, ...stop];
    });

    return computed(() => (inSandbox.value ? inTheSandbox.value : onComputer.value));
}
