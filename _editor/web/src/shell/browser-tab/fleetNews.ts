import type { AutomationApproval } from "@intentic/sandbox-contract/schemas/automations";
import type { NewsKind } from "@intentic/sandbox-contract/schemas/agent-news";
import type { Reader } from "@intentic/sandbox-contract/schemas/agent-people";
import type { FleetAgent } from "../../models/fleet/useAgents-fleet";
import type { NewsReading } from "./newsBeforeDesk";

// WHAT THE FLEET HAS TO TELL THIS READER, as one list: the news on its cards (sandbox-contract schemas/agent-news.ts) and
// the automations waiting for a yes, which lead Attention with no card of their own. A sound, a mark and a notification are
// each made from an item here, and an item stays only while the thing it names does, so none of them can be for nothing.

/** Whose news: an agent of the sandbox's fleet, or an automation's held wake. */
export type NewsSource = `agent` | `wake`;

export interface NewsItem {
    /** Names it among all news of every sandbox, for as long as it stands. */
    readonly id: string;
    readonly kind: NewsKind;
    readonly source: NewsSource;
    readonly sandbox: string;
    /** The agent, or the wake. */
    readonly about: string;
    /** Since when it has stood, on the sandbox's clock. */
    readonly at: number;
}

const item = (sandbox: string, source: NewsSource, about: string, news: { readonly id: string; readonly kind: NewsKind; readonly at: number }): NewsItem => ({
    id: `${sandbox}/${source}/${about}/${news.id}`,
    kind: news.kind,
    source,
    sandbox,
    about,
    at: news.at,
});

/** What this fleet's agents tell, in its order; `before` answers for a sandbox that puts no news on its cards. */
export const agentNews = (sandbox: string, agents: readonly FleetAgent[], before: NewsReading[`news`]): readonly NewsItem[] =>
    agents.flatMap((agent) => {
        const news = agent.hears === undefined ? before.get(agent.id) : agent.news;
        // An ending opened in this window is read, whatever the sandbox has yet to hear of it.
        return news === undefined || (news.kind === `finished` && !agent.unread) ? [] : [item(sandbox, `agent`, agent.id, news)];
    });

/** The held wakes, which wait on whoever runs the sandbox, as the Agents tile counts them (board/places.ts needsReader). */
export const wakeNews = (sandbox: string, held: readonly AutomationApproval[], reader: Reader): readonly NewsItem[] =>
    reader.email === undefined || reader.operates ? held.map((wake) => item(sandbox, `wake`, wake.id, { id: `held`, kind: `asks`, at: wake.createdAt })) : [];

// How far a window's reading of the sandbox's clock may be off (models/agent-status/sandboxClock.ts).
const CLOCK_SLACK_MS = 2_000;

/**
 * What to tell a reader who left at `awaySince` (on the sandbox's clock) of `items`, none told before: each once, and only
 * what came about after they left, since the board showed them the rest. So a page opened, or a connection back, while
 * they are away tells nothing old either.
 */
export const freshNews = (items: readonly NewsItem[], known: ReadonlySet<string>, awaySince: number): readonly NewsItem[] =>
    items.filter((one) => !known.has(one.id) && one.at >= awaySince - CLOCK_SLACK_MS);
