import { useNow } from "@intentic/ui/async";
import { computed, type ComputedRef } from "vue";
import { conversationView } from "../../conversations/panel/useChat-view";
import type { Conversation } from "../../conversations/session/conversation";
import { useSubagentRoster } from "../../fleet/subagentRoster";
import { registry } from "../../fleet/useAgents-registry";
import { workLedger } from "../homeFacts";
import { type HomeLane, laneOpen, sessionLane, workerLane } from "./homeLanes";
import { type HomeRequest, homeRequests, requestsShown } from "./homeRequests";

/** One request as the room draws it: what was asked, and every piece of work on it. */
export interface RequestView {
    readonly request: HomeRequest;
    readonly lanes: readonly HomeLane[];
    /** The assistant is on it now. */
    readonly live: boolean;
    /** Something is still to come of it. */
    readonly open: boolean;
}

export interface HomeRequests {
    readonly shown: ComputedRef<readonly RequestView[]>;
    /** Older ones are left out, in the conversation itself. */
    readonly more: ComputedRef<boolean>;
    readonly lanes: ComputedRef<readonly HomeLane[]>;
}

/** What a home conversation was asked for, with the work of each as the sandboxes doing it last said. */
export const useHomeRequests = (conversation: () => Conversation): HomeRequests => {
    const view = conversationView(computed(conversation));
    const { sessions } = useSubagentRoster();
    const homeId = computed(() => conversation().conversationId);
    const own = computed(() => sessions.value.filter((session) => session.conversationId === homeId.value && session.kind !== `subagent`));

    // A review or a test that ended under half a minute ago still reads as under way (homeFacts.ts workStage), which is all
    // the time is read for.
    const checking = computed(() => registry.value.some((agent) => agent.fresh?.by === homeId.value));
    const now = useNow(() => checking.value, 5_000);
    const lanes = computed((): readonly HomeLane[] => {
        const rostered = new Map(own.value.map((session) => [session.id, session]));
        const workers = workLedger(registry.value, homeId.value, now.value).map(({ worker, stage }) => {
            const card = registry.value.find((agent) => agent.id === worker.id)!;
            const session = rostered.get(worker.id);
            return workerLane(card, stage, session, session?.startedAt ?? card.startedAt ?? card.updatedAt);
        });
        const carded = new Set(workers.map((lane) => lane.id));
        return [...own.value.filter((session) => !carded.has(session.id)).map(sessionLane), ...workers].toSorted((left, right) => left.startedAt - right.startedAt);
    });

    const views = computed((): readonly RequestView[] => {
        const byId = new Map(lanes.value.map((lane) => [lane.id, lane]));
        const requests = homeRequests(
            view.messages.value,
            lanes.value.map(({ id, startedAt, title }) => ({ id, startedAt, words: title })),
        );
        return requests.map((request) => {
            const work = request.work.flatMap((id) => byId.get(id) ?? []);
            const live = request.newest && (view.streaming.value || view.awaitingDecision.value);
            return { request, lanes: work, live, open: live || work.some(laneOpen) };
        });
    });
    const split = computed(() => {
        const viewOf = new Map(views.value.map((entry) => [entry.request, entry]));
        const { shown, more } = requestsShown(
            views.value.map((entry) => entry.request),
            (request) => viewOf.get(request)?.open === true,
        );
        return { shown: shown.map((request) => viewOf.get(request)!), more };
    });
    return { shown: computed(() => split.value.shown), more: computed(() => split.value.more), lanes };
};
