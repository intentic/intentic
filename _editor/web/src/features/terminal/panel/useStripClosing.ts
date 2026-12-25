import { useNow } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { computed, type ComputedRef, ref } from "vue";
import { KINDS, terminalMeta } from "../../../models/terminal/terminalMeta";
import { UNDO_MS } from "../../../models/terminal/terminalsQuery";
import { useTerminalPanel } from "../../../models/terminal/useTerminalPanel";
import { useNotifications } from "../../../workbench/notifications/notifications";
import { inactiveTerminals } from "../terminalSweep";
import type { TerminalTab, TerminalTabs } from "../useTerminal";
import { closedTitle, hasWork, sessionsIn } from "./closePlan";
import { clearedLabel, type stripIndex } from "./stripSegments";
import { type StopView, stopView, terminalStops } from "./terminalStops";

// Every close either strip makes goes through `close`, so each route to it (×, middle-click, menu, chord, close all, the
// sweep) closes at once and says the same receipt, with Undo in place of a question beforehand. Beside it, what a close
// is offered on: the inactive ones, and the slow stop after a Ctrl+C.

export interface StripClosingHost {
    readonly tabs: Pick<TerminalTabs, `order` | `activeName` | `closeTabs` | `reopenTabs` | `forceQuit`>;
    readonly positions: ComputedRef<ReturnType<typeof stripIndex>>;
    // Runs as terminals close, for a strip that keeps a selection of them.
    readonly closed?: () => void;
}

export const useStripClosing = ({ tabs, positions, closed }: StripClosingHost) => {
    const { order, activeName, closeTabs, reopenTabs, forceQuit } = tabs;
    const { report, warn } = useNotifications();
    const { openFocused } = useTerminalPanel();
    const tabByName = computed(() => new Map(order.value.map((tab) => [tab.name, tab])));

    const killable = computed(() => order.value.filter((tab) => !KINDS[tab.kind].logs).map((tab) => tab.name));
    // The sweep's clock, stamped when a menu opens or a sweep fires, so the row's count and the kill agree without a ticker.
    const sweepNow = ref(Date.now());
    const inactive = computed(() => inactiveTerminals(order.value, { now: sweepNow.value, focused: activeName.value }));

    // What the receipt calls a terminal that ran nothing: its own name, else "Terminal 2".
    const calledOf = (tab: TerminalTab): string => terminalMeta(tab.name).label ?? clearedLabel(tab, positions.value.get(tab.name));
    // Brings back what a receipt names, focused (and the panel reopened, when closing its last tab put it away); what had
    // already ended is said rather than left to look like a press that did nothing.
    const undo = async (names: string[]): Promise<void> => {
        const back = (await reopenTabs?.(names)) ?? [];
        const lost = names.length - back.length;
        if (lost > 0) {
            warn(t(`terminal.closePlan.tooLate`, { count: lost }, lost));
        }
        if (back[0] !== undefined) {
            openFocused(back[0]);
        }
    };
    const close = (names: string[]): void => {
        if (closeTabs === undefined || names.length === 0) {
            return;
        }
        // Named before they go, as their pills said it; a close of nothing but log views says nothing.
        const sessions = sessionsIn(order.value, names);
        const title = sessions.length === 0 ? undefined : closedTitle(sessions, calledOf);
        const back = closeTabs(names);
        closed?.();
        if (title === undefined) {
            return;
        }
        report(back.length === 0 ? { title } : { title, lasts: UNDO_MS, actions: [{ label: t(`ui.action.undo`), run: () => undo(back) }] });
    };
    const stampSweep = (): void => {
        sweepNow.value = Date.now();
    };
    const sweepInactive = (): void => {
        stampSweep();
        close(inactive.value.map((tab) => tab.name));
    };

    // After a Ctrl+C: each pill's stop, on a clock that runs only while one stands.
    const stops = computed(() => terminalStops());
    const now = useNow(() => Object.keys(stops.value).length > 0, 250);
    const stopOf = (name: string): StopView | undefined => stopView(stops.value[name], now.value);
    // Force quit acts only on a tab that runs something: at its prompt there is nothing in front to kill.
    const forceQuitBusy =
        forceQuit === undefined
            ? undefined
            : (name: string): void => {
                  if (hasWork(tabByName.value.get(name))) {
                      forceQuit(name);
                  }
              };

    return { killable, inactive, close, stampSweep, sweepInactive, stopOf, forceQuitBusy };
};
