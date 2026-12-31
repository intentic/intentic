import { callsFor } from "@intentic/sandbox-contract/models/board/places";
import { computed, type Ref, watch } from "vue";
import { useTier } from "../../client/sandbox/useTier";
import { findingsStanding } from "../../models/fleet/board/asksStanding";
import type { BoardFilter } from "../../models/fleet/board/boardFilter";
import { boardReader } from "../../models/fleet/boardReader";
import { useFindings } from "../../models/fleet/batches/useFindings";
import { finishedNeedsAction, fleet } from "../../models/fleet/useAgents-fleet";
import { canWait, type InboxRow, inboxRowsOf, inboxSources } from "./inboxSources";
import { findingMatches, owedFindings } from "./owedFindings";

/** Gathered from the sources' own module state, the night's list and the fleet, so the Agents tile counts it with the board closed. */
export const useOwedFindings = (): Readonly<Ref<readonly InboxRow[]>> => {
    // The Inbox is behind a guest's fence, and so is what it holds.
    const { isGuest } = useTier();
    const { findings: night } = useFindings();
    const rows = computed(() => (isGuest.value ? [] : inboxRowsOf(inboxSources())));
    const tonight = computed(() => new Set(night.value?.waiting.map(({ id }) => id)));
    // As one string, which stays equal to itself: the fleet is made anew at every step of every turn, and the rows are not.
    const asking = computed(() =>
        [...callsFor(fleet.value, boardReader.value).map(({ id }) => id), ...fleet.value.filter(finishedNeedsAction).map(({ id }) => id)].join(`\n`),
    );
    return computed(() => owedFindings(rows.value, { tonight: tonight.value, asking: new Set(asking.value.split(`\n`)) }));
};

/** What the board draws of them: every one, or a query's matches; none over the archive. */
export const useBoardFindings = ({ archive, filter }: BoardFilter): Readonly<Ref<readonly InboxRow[]>> => {
    const owed = useOwedFindings();
    return computed(() => {
        if (archive()) {
            return [];
        }
        return filter.active.value ? owed.value.filter((row) => findingMatches(row, filter.needle.value, filter.matchCase.value)) : owed.value;
    });
};

/** Called once from the shell, so the Agents tile counts their card with the board closed: what can wait is not on it. */
export const trackFindings = (): void => {
    const owed = useOwedFindings();
    watch(
        () => owed.value.filter((row) => !canWait(row)).length,
        (count) => (findingsStanding.value = count),
        { immediate: true },
    );
};
