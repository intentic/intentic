import type { AgentLaunchCard, ViewBadge } from "@intentic/extension-api";
import { sandboxPoll } from "@intentic/extension-api";
import type { AgentRunBooking, AgentRunChoice } from "@intentic/extension-ui";
import { runPickOf } from "@intentic/sandbox-contract/schemas/agent";
import type { FixResume } from "@intentic/sandbox-contract/state/fix-attempt-plan";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";
import { host } from "./host";
import { t } from "./i18n.js";
import { attentionOf, isWatched, stepLeft } from "./owed";
import { titleOf } from "./sections";
import { type Finding, type FindingAction, type FixRequest, type FixResponse, routes, type Snapshot } from "./wire";

/* THE VIEW'S DATA: the backend's snapshot (src/server, every source's last round joined with the agents on it), and the
   presses. The badge, the Inbox's rows and whether there is a view at all read the same snapshot on a poll of their own
   from activation, so they are live while the view is closed, and a press refreshes both. */

// The backend reads the checks every minute and PostHog every ten.
const POLL_MS = 60_000;

/** The job of the agent put on a finding: what runs is looked into and left as it is, the product is fixed. */
export const jobOf = (finding: Finding): string => (isWatched(finding) ? `operations-fix` : `product-health-fix`);

export const snapshotQuery = () => ({
    queryKey: host().sandbox.key(`problems`, `snapshot`),
    queryFn: (): Promise<Snapshot> => host().backend.json<Snapshot>(routes.snapshot),
});

/** A POST to the extension's own backend, as every press makes it. */
const post = <T>(path: string, body: FixRequest | { readonly origin: string } = {}): Promise<T> =>
    host().backend.json<T>(path, { method: `POST`, headers: { "content-type": `application/json` }, body: JSON.stringify(body) });

/** Every press on a finding but the one that starts an agent. */
type Press = Exclude<FindingAction, `fix` | `wire`>;
export const pressOn = (finding: Pick<Finding, "id">, verb: Press) => post<{ readonly ok: true }>(routes.finding(finding.id, verb));

const { state: polled, start: startPoll, refresh: refreshPoll } = sandboxPoll<Snapshot | undefined>({
    host,
    everyMs: POLL_MS,
    initial: () => undefined,
    // Read fresh each time, so a press's refresh shows the agent it started.
    read: async (api) => api.sandbox.fetch({ ...snapshotQuery(), staleTime: 0 }),
});
export { polled, refreshPoll, startPoll };

/** The badge: what the findings owe the reader (owed.ts), never cleared by looking. */
export const badge = (): ViewBadge | undefined => {
    const attention = attentionOf(polled.value?.findings ?? [], Date.now());
    if (attention.owed === 0) {
        return undefined;
    }
    const tooltip = [t(`badge.owed`, { count: attention.owed }, attention.owed), attention.handled === 0 ? undefined : t(`badge.handled`, { count: attention.handled })]
        .filter((part) => part !== undefined)
        .join(` · `);
    return { count: attention.owed, tooltip, tone: attention.tone };
};

/** Whether the reader may change a problem for everybody, and say yes to a step in production. */
export const maintainer = (): boolean => [`owner`, `maintainer`].includes(host().sandbox.tier());

// The card the agents board draws while an agent is started on `finding`, from its press until the agent's own card arrives.
const fixCardOf = (finding: Finding): AgentLaunchCard => ({ title: titleOf(finding), note: finding.lane === `decide` ? t(`row.deciding`) : t(`row.starting`) });

/** What a press of the run button asks: the caret's pick, its verb, its booking. */
export interface RunPress {
    readonly pick?: AgentRunChoice | undefined;
    readonly resume?: FixResume | undefined;
    readonly booking?: AgentRunBooking | undefined;
}

const fixRequestOf = (finding: Finding, { pick, resume, booking }: RunPress): FixRequest => {
    // A booked run is held to the model it was booked on.
    const standing = host().models.agentRun(jobOf(finding));
    const named = pick ?? (booking !== undefined && standing.model !== `` ? standing : undefined);
    return {
        pick: named === undefined ? undefined : runPickOf(named),
        mode: resume,
        sendAt: booking?.sendAt,
        sendAtReopen: booking?.sendAtReopen,
        step: maintainer() ? stepLeft(finding) : undefined,
    };
};

/** Puts an agent on a finding. The press opens the agents board at once (`chat.launchAgent`): a card stands in for the
 *  agent while the backend writes the brief and the sandbox starts the turn, and a refusal is said on that card. */
export const launchFix = async (finding: Finding, press: RunPress): Promise<void> => {
    try {
        await host().chat.launchAgent(fixCardOf(finding), () => post<FixResponse>(routes.finding(finding.id, `fix`), fixRequestOf(finding, press)));
    } finally {
        refreshPoll();
    }
};

export function useProblems() {
    const api = host();
    const queryClient = useQueryClient();
    const spec = snapshotQuery();
    // allow(product-polling): the snapshot joins the agents roster at read time and nothing tells this view the roster or the
    // backend's state moved (its state dir is outside the file watcher); paused while the tab is hidden, a press refreshes at once.
    const { data, error, isPending } = useQuery({ ...spec, enabled: computed(() => api.sandbox.reachable()), refetchInterval: POLL_MS });
    const onSettled = async (): Promise<void> => {
        await queryClient.invalidateQueries({ queryKey: spec.queryKey });
        refreshPoll();
    };
    return {
        snapshot: computed(() => data.value),
        error: computed(() => error.value?.message),
        isPending,
        refresh: useMutation({
            mutationFn: () => post<Snapshot>(routes.refresh),
            onSuccess: (snapshot) => queryClient.setQueryData(spec.queryKey, snapshot),
            onSettled,
        }),
        fix: useMutation({ mutationFn: ({ finding, press }: { readonly finding: Finding; readonly press: RunPress }) => launchFix(finding, press), onSettled }),
        press: useMutation({ mutationFn: ({ finding, verb }: { readonly finding: Finding; readonly verb: Press }) => pressOn(finding, verb), onSettled }),
        wire: useMutation({
            mutationFn: (connection: string) => post<{ readonly created: number }>(routes.wire(connection), { origin: api.sandbox.origin() ?? window.location.origin }),
            onSettled,
        }),
    };
}
