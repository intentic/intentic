import { effectScope } from "vue";
import { useNow } from "@intentic/ui/async";
import { elapsedWords } from "../../components/progress/progress";
import { t } from "@intentic/ui/i18n";
import { operationsGoing, type RunGoing } from "../operations/operations";

// WORK IN FLIGHT BEHIND A HUB ROW. A hub mounts one section at a time, so the rebuild started on Environment leaves
// nothing on screen the moment Devices is opened, and these are the runs that take minutes. The operations ledger holds
// them: a run started inside a hub's section carries that section's address (hubSection.ts), so the row keeps its mark
// until the work ends, not until the reader clicks away. The mark says only that something is moving, and for how long,
// never what it will do: the section itself is where a run is read.

const marking = (key: string, sandboxId?: string): readonly RunGoing[] => operationsGoing(sandboxId).filter((run) => run.hub === key);

// HOW LONG IT HAS BEEN GOING, in the row's sentence once it outlasts a glance (the same blip a wait line waits out,
// components/progress/progress.ts): "Cloning acme" read the same after ten seconds as after ten minutes, and the second is the one worth
// opening the section for. The window's seconds clock (useNow) is followed while a run marks a row and not
// otherwise, so an idle hub is never woken by it; it stands still while the window is out of sight.
// allow(module-state): the rows' own view of the clock, outliving any section, armed only while a run marks one
const clock = effectScope(true).run(() => useNow(() => operationsGoing().some((run) => run.hub !== undefined)))!;
const sayRun = (run: RunGoing): string => {
    const elapsed = elapsedWords({ elapsedMs: clock.value - run.startedAt });
    return elapsed === undefined ? run.what : `${run.what} · ${elapsed}`;
};

/**
 * A row's `ViewBadge.running`: one run speaks for itself, several are counted rather than listed. A row about one
 * sandbox names it, and counts only the work begun on that sandbox.
 */
export const hubWorkRunning = (key: string, sandboxId?: string): string | undefined => {
    const here = marking(key, sandboxId);
    const first = here[0];
    if (first === undefined) {
        return undefined;
    }
    return here.length === 1 ? sayRun(first) : t(`shell.hubWork.running`, { count: here.length });
};
