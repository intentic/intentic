import type { BacklogSummary } from "@intentic/sandbox-contract/schemas/backlogs";
import type { Findings } from "@intentic/sandbox-contract/schemas/findings";
import { useNow } from "@intentic/ui/async";
import { computed, type Ref } from "vue";
import type { FleetLane } from "../../../../models/agent-status/agentStatus-lanes";
import { sandboxNow } from "../../../../models/agent-status/sandboxClock";
import { onBoard, standingOf, underWay } from "../../../../models/fleet/batches/backlogStanding";
import { useBacklogs } from "../../../../models/fleet/batches/useBacklogs";
import { useFindings } from "../../../../models/fleet/batches/useFindings";
import type { BesideCards } from "./laneGroups";

// THE WORK THE SANDBOX DOES IN BATCHES, as the board's lanes draw it (2026-12-30): a list with a batch under way leads Active,
// one waiting for its hour stands up next with tonight's findings, and what a list's agent asks is one card in Attention. An
// owner with a long list used to meet it as one agent card a question, or not at all.

export interface BoardBatches {
    readonly asking: Readonly<Ref<readonly BacklogSummary[]>>;
    readonly running: Readonly<Ref<readonly BacklogSummary[]>>;
    readonly waiting: Readonly<Ref<readonly BacklogSummary[]>>;
    readonly findings: Readonly<Ref<Findings | undefined>>;
    /** The rows Up next holds beside its cards. */
    readonly next: Readonly<Ref<BesideCards>>;
    readonly rowsIn: (lane: FleetLane) => number;
    /** The chats a running list's card stands for, which take no card of their own in Active. */
    readonly chats: Readonly<Ref<ReadonlySet<string>>>;
    readonly now: Readonly<Ref<number>>;
}

/** `quiet`: the board shows a query's matches or the archive, neither of which is any of this. */
export const useBoardBatches = (quiet: Readonly<Ref<boolean>>): BoardBatches => {
    const { backlogs } = useBacklogs();
    const { findings: found } = useFindings();
    // At the grain the times are written in.
    const now = useNow(() => backlogs.value.length > 0 || (found.value?.waiting.length ?? 0) > 0, 30_000);
    const drawn = computed(() => (quiet.value ? [] : backlogs.value.filter(onBoard)));
    const isUnderWay = (backlog: BacklogSummary): boolean => underWay(standingOf(backlog, sandboxNow(now.value)));
    const running = computed(() => drawn.value.filter(isUnderWay));
    const waiting = computed(() => drawn.value.filter((backlog) => !isUnderWay(backlog)));
    const asking = computed(() => (quiet.value ? [] : backlogs.value.filter(({ counts }) => counts.ask > 0)));
    const findings = computed(() => (quiet.value || (found.value?.waiting.length ?? 0) === 0 ? undefined : found.value));
    const next = computed((): BesideCards => {
        const moments = [...waiting.value.map(({ nextAt }) => nextAt), findings.value?.nextAt].filter((at) => at !== undefined);
        return { count: waiting.value.length + (findings.value === undefined ? 0 : 1), goesAt: Math.min(Number.POSITIVE_INFINITY, ...moments) };
    });
    const rowsIn = (lane: FleetLane): number => (lane === `attention` ? asking.value.length : lane === `active` ? running.value.length + next.value.count : 0);
    const chats = computed(() => new Set(running.value.flatMap(({ conversationId }) => conversationId ?? [])));
    return { asking, running, waiting, findings, next, rowsIn, chats, now };
};
