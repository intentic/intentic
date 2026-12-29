import { ref, toValue, watch } from "vue";
import type { QueryCacheNotifyEvent } from "@tanstack/vue-query";
import { useChat } from "../../models/conversations/run/useChat";
import { attended } from "../../workbench/window/attended";
import { onScreen } from "../../workbench/window/onScreen";
import { queryClient } from "../../lib/queryPersistence";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { browserPace, runBackgroundLoader, type ChangeFeed, type LoaderGates } from "./backgroundLoader";
import { agentsWarmSource } from "./sources/agentsWarm";
import { changesWarmSource } from "./sources/changesWarm";
import { extensionsWarmSource } from "./sources/extensionsWarm";
import { railWarmSource } from "./sources/railWarm";
import { terminalsWarmSource } from "./sources/terminalsWarm";
import { registerWarmSource, warmPlan } from "./warmPlan";

// Wires the loop (backgroundLoader.ts) to the real app: what `paused`, `busy` and `the plan` mean here.
// The loop itself knows none of this, which keeps it testable. A runner of the signed-in session
// (editorRunners.ts): a user on /setup or an invite link still benefits from a warm board on arrival.

const { reachable } = useSandbox();
const { conversations } = useChat();

// Registration order is warmPlan's tie-break within a band: nearest need first.
const SOURCES = [terminalsWarmSource, changesWarmSource, agentsWarmSource, railWarmSource, extensionsWarmSource];

// Whether something on screen is still waiting for its first answer, as against one being refreshed under it.
const firstAnswerOut = (): boolean =>
    queryClient
        .getQueryCache()
        .getAll()
        .some((query) => query.state.fetchStatus === `fetching` && query.state.data === undefined && query.getObserversCount() > 0);

const gates: LoaderGates = {
    // Paused when this window is out of sight or the daemon unreachable, and when nobody has used the app for half an hour
    // (attended.ts): reading ahead is for somebody about to press, and a board left up overnight read every transcript
    // again as its agents worked.
    paused: () => !onScreen.value || !attended.value || !toValue(reachable),
    // Busy when any query is fetching (something on screen is waiting) or a conversation is streaming. A section's read
    // stands aside only for an answer somebody is waiting on: a board in use polls three times a second and always has a
    // chat streaming, so by the wider rule it was never the rail's turn, and what it reads is a short answer.
    busy: (task) =>
        task.band === `rail`
            ? firstAnswerOut()
            : queryClient.isFetching() > 0 || conversations.value.some((conversation) => conversation.turn.streaming.value),
};

// A cache event that can change what the plan wants: an entry arriving, landing, failing, going stale or collected.
// Fetches starting and observers coming and going cannot, and a busy screen makes many of them.
const DATA_MOVES = new Set([`success`, `error`, `invalidate`]);
const movesData = (event: QueryCacheNotifyEvent): boolean =>
    event.type === `added` || event.type === `removed` || (event.type === `updated` && DATA_MOVES.has(event.action.type));

// Moved at each start and stop: a loop waiting on a change wakes to find itself stopped, and a loop of an earlier
// session never takes a later start for its own.
const session = ref(0);

// What can hand the loop something to do: this window shown or used again, the daemon reachable again, the cache's data moving,
// or the plan naming a wish it did not (a card a push added, which no cache entry announces).
const changes: ChangeFeed = (wake) => {
    const stopWatching = watch(
        [
            () => session.value,
            () => onScreen.value,
            () => attended.value,
            () => toValue(reachable),
            () =>
                warmPlan()
                    .map((task) => task.key)
                    .join(`\n`),
        ],
        wake,
    );
    const stopListening = queryClient.getQueryCache().subscribe((event) => {
        if (movesData(event)) {
            wake();
        }
    });
    return () => {
        stopWatching();
        stopListening();
    };
};

const pace = browserPace(changes);

let running = false;
let disposers: (() => void)[] = [];

export const startBackgroundLoader = (): void => {
    if (running) {
        return;
    }
    running = true;
    session.value += 1;
    const mine = session.value;
    disposers = SOURCES.map((source) => registerWarmSource(source));
    void runBackgroundLoader(warmPlan, gates, pace, () => session.value !== mine);
};

export const stopBackgroundLoader = (): void => {
    running = false;
    session.value += 1;
    for (const dispose of disposers) {
        dispose();
    }
    disposers = [];
};
