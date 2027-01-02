import type { BacklogSummary } from "@intentic/sandbox-contract/schemas/backlogs";
import type { Findings } from "@intentic/sandbox-contract/schemas/findings";
import { useNow } from "@intentic/ui/async";
import { computed, type Ref } from "vue";
import type { FleetLane } from "../../../../models/agent-status/agentStatus-lanes";
import { sandboxNow } from "../../../../models/agent-status/sandboxClock";
import { onBoard, standingOf, underWay } from "../../../../models/fleet/batches/backlogStanding";
import { useBacklogs } from "../../../../models/fleet/batches/useBacklogs";
import { useFindings } from "../../../../models/fleet/batches/useFindings";
import type { ScheduledRun } from "../../../../models/fleet/batches/upcoming";
import { useScheduledRuns } from "../../../../models/fleet/batches/useScheduledRuns";
import { type AnsweredRow, useAnsweredAsks } from "../../../asks/answeredAsks";
import type { BoardAsk } from "../../../asks/boardAsks";
import { canWait, type InboxRow } from "../../../inbox/inboxSources";
import type { BesideCards } from "./laneGroups";

// THE WORK THE SANDBOX DOES IN BATCHES, as the board's lanes draw it (2026-12-30): a list with a batch under way stands in Active
// below the turns working (2027-01-02), one waiting for its hour up next with tonight's findings, and what a list's agent asks is one card in Attention. An
// owner with a long list used to meet it as one agent card a question, or not at all. The runs automations have booked stand
// up next too (2026-12-31): the board is where all work is seen, begun or not. So is whatever waits on a person and is no chat's
// (features/asks/boardAsks.ts), which had a page of its own until then, and every finding nobody will start on unasked
// (features/inbox/owedFindings.ts), counted until then on the Inbox alone: one card of those that need the reader, and
// under it, folded and counted by nobody, those that can wait. And since 2027-01-01 what came of a person's yes
// (features/asks/answeredAsks.ts), which had been the last thing the Posts & actions page was for: what is still to happen
// stands up next, what was done at Finished's foot.

export interface BoardBatches {
    readonly asks: Readonly<Ref<readonly BoardAsk[]>>;
    /** The findings that need the reader, for the one card of them; under a search every one it matched. */
    readonly owed: Readonly<Ref<readonly InboxRow[]>>;
    /** Those that can wait, for the panel under that card. */
    readonly wait: Readonly<Ref<readonly InboxRow[]>>;
    readonly asking: Readonly<Ref<readonly BacklogSummary[]>>;
    readonly running: Readonly<Ref<readonly BacklogSummary[]>>;
    readonly waiting: Readonly<Ref<readonly BacklogSummary[]>>;
    readonly findings: Readonly<Ref<Findings | undefined>>;
    readonly scheduled: Readonly<Ref<readonly ScheduledRun[]>>;
    /** What a person said yes to and is still to happen, for a row of Up next. */
    readonly ahead: Readonly<Ref<readonly AnsweredRow[]>>;
    /** What was done on a person's yes, for the panel at Finished's foot. */
    readonly settled: Readonly<Ref<readonly AnsweredRow[]>>;
    /** The cards Attention holds under its agents': the findings' one, the asks, and one a list that asks. */
    readonly asked: Readonly<Ref<number>>;
    /** The rows Up next holds beside its cards. */
    readonly next: Readonly<Ref<BesideCards>>;
    /** What a lane draws of all this, what can wait and what was done as the one panel each is. */
    readonly rowsIn: (lane: FleetLane) => number;
    /** The chats a running list's card stands for, which take no card of their own in Active. */
    readonly chats: Readonly<Ref<ReadonlySet<string>>>;
    readonly now: Readonly<Ref<number>>;
}

/** `quiet`: the board shows a query's matches or the archive, neither of which is any of this. `asks` and `found` come narrowed to either. */
export const useBoardBatches = (quiet: Readonly<Ref<boolean>>, asks: Readonly<Ref<readonly BoardAsk[]>>, found: Readonly<Ref<readonly InboxRow[]>>): BoardBatches => {
    const { backlogs } = useBacklogs();
    const { findings: night } = useFindings();
    const { scheduled: booked } = useScheduledRuns();
    const answered = useAnsweredAsks();
    // At the grain the times are written in.
    const now = useNow(() => found.value.length > 0 || backlogs.value.length > 0 || (night.value?.waiting.length ?? 0) > 0 || booked.value.length + answered.ahead.value.length + answered.settled.value.length > 0, 30_000);
    // A query's matches are one list, as the lanes' own are: what it found is on screen, not under a fold.
    const owed = computed(() => (quiet.value ? found.value : found.value.filter((row) => !canWait(row))));
    const wait = computed(() => (quiet.value ? [] : found.value.filter(canWait)));
    const drawn = computed(() => (quiet.value ? [] : backlogs.value.filter(onBoard)));
    const isUnderWay = (backlog: BacklogSummary): boolean => underWay(standingOf(backlog, sandboxNow(now.value)));
    const running = computed(() => drawn.value.filter(isUnderWay));
    const waiting = computed(() => drawn.value.filter((backlog) => !isUnderWay(backlog)));
    const asking = computed(() => (quiet.value ? [] : backlogs.value.filter(({ counts }) => counts.ask > 0)));
    const asked = computed(() => (owed.value.length === 0 ? 0 : 1) + asks.value.length + asking.value.length);
    const findings = computed(() => (quiet.value || (night.value?.waiting.length ?? 0) === 0 ? undefined : night.value));
    const scheduled = computed(() => (quiet.value ? [] : booked.value));
    const ahead = computed(() => (quiet.value ? [] : answered.ahead.value));
    const settled = computed(() => (quiet.value ? [] : answered.settled.value));
    const next = computed((): BesideCards => {
        const moments = [...waiting.value.map(({ nextAt }) => nextAt), findings.value?.nextAt, scheduled.value[0]?.at, ...ahead.value.map(({ ask }) => ask.at)].filter((at) => at !== undefined);
        const cards = [findings.value === undefined, scheduled.value.length === 0, ahead.value.length === 0].filter((empty) => !empty);
        return { count: waiting.value.length + cards.length, goesAt: Math.min(Number.POSITIVE_INFINITY, ...moments) };
    });
    const rowsIn = (lane: FleetLane): number => {
        switch (lane) {
            case `attention`:
                return asked.value + (wait.value.length === 0 ? 0 : 1);
            case `active`:
                return running.value.length + next.value.count;
            case `finished`:
                return settled.value.length === 0 ? 0 : 1;
        }
    };
    const chats = computed(() => new Set(running.value.flatMap(({ conversationId }) => conversationId ?? [])));
    return { asks, owed, wait, asking, running, waiting, findings, scheduled, ahead, settled, asked, next, rowsIn, chats, now };
};
