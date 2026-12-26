import { onScopeDispose, readonly, shallowRef, watch, type Ref } from "vue";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { sandboxNow } from "../../models/agent-status/sandboxClock";
import { boardReader } from "../../models/fleet/boardReader";
import { fleet } from "../../models/fleet/useAgents-fleet";
import { heldHeard, heldWakes, rosterHeard } from "../../models/fleet/useAgents-registry";
import { agentNews, type NewsItem, wakeNews } from "./fleetNews";
import { newsBeforeDesk, type NewsReading } from "./newsBeforeDesk";

/**
 * The news of the sandbox in front of the reader (fleetNews.ts), for as long as the caller's scope lives. Other sandboxes'
 * is Home's to show. Nothing is read of a sandbox not heard from yet, whose cards are what this browser remembered.
 */
export const useFleetNews = (): Readonly<Ref<readonly NewsItem[]>> => {
    const news = shallowRef<readonly NewsItem[]>([]);
    // compat(daemon<1.476.0): one sandbox's news, worked out here where its cards carry none
    let before = newsBeforeDesk();
    let due: ReturnType<typeof setTimeout> | undefined;
    const read = (): void => {
        clearTimeout(due);
        const sandbox = activeSandboxId.value;
        if (sandbox === undefined) {
            news.value = [];
            return;
        }
        const agents = rosterHeard.value ? fleet.value : [];
        const older = agents.length > 0 && agents.every((agent) => agent.hears === undefined);
        const reading: NewsReading = older ? before(agents, boardReader.value, sandboxNow()) : { news: new Map(), next: undefined };
        news.value = [...agentNews(sandbox, agents, reading.news), ...wakeNews(sandbox, heldHeard.value ? heldWakes.value : [], boardReader.value)];
        // allow(product-polling): one timer for the soonest news still settling on an older sandbox, which no event marks
        due = reading.next === undefined ? undefined : setTimeout(read, Math.max(0, reading.next - sandboxNow()));
    };
    watch(activeSandboxId, () => {
        before = newsBeforeDesk();
    });
    watch([activeSandboxId, rosterHeard, heldHeard, fleet, heldWakes, boardReader], read, { immediate: true });
    onScopeDispose(() => clearTimeout(due));
    return readonly(news) as Readonly<Ref<readonly NewsItem[]>>;
};
