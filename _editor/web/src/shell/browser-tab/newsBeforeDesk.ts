import { tellsIn } from "@intentic/sandbox-contract/models/board/news";
import { asksReader } from "@intentic/sandbox-contract/models/board/places";
import type { CardNews } from "@intentic/sandbox-contract/schemas/agent-news";
import type { Reader } from "@intentic/sandbox-contract/schemas/agent-people";
import { answeredAt } from "../../models/agent-status/answeredAt";
import { endingNews } from "../../models/fleet/endingNews";
import type { FleetAgent } from "../../models/fleet/useAgents-fleet";

// compat(daemon<1.476.0): THE NEWS A SANDBOX SAYS NOTHING OF, worked out in this window as its news desk would have
// (the daemon's conversations/news/news-desk.ts): the same rules over the cards it does send, each thing held until it has
// stood. It goes with the last sandbox older than the desk, and nothing else here knows one is.

/** How long each kind stands before it is told, as the desk holds them. */
export const STANDS_MS = { asks: 3_000, finished: 10_000 } as const;

export interface NewsReading {
    /** What each of these agents has to tell, by its id. */
    readonly news: ReadonlyMap<string, CardNews>;
    /** When the next of it will have stood; undefined while nothing waits on the clock alone. */
    readonly next: number | undefined;
}

/** One sandbox's, told apart from one reading of its fleet to the next. What the first one finds stood before it. */
export const newsBeforeDesk = (): ((agents: readonly FleetAgent[], reader: Reader, now: number) => NewsReading) => {
    const standing = new Map<string, { readonly key: string; readonly since: number }>();
    let first = true;
    return (agents, reader, now) => {
        const ids = new Set(agents.map((agent) => agent.id));
        const tells = tellsIn(agents);
        const asked = asksReader(agents, reader);
        const news = new Map<string, CardNews>();
        let next: number | undefined;
        for (const agent of agents) {
            const told = tells.get(agent.id);
            if (told === undefined || !(told.kind === `asks` ? asked(agent.id) : endingNews(agent, reader, (id) => ids.has(id)))) {
                standing.delete(agent.id);
                continue;
            }
            const key = told.kind === `asks` ? `asks` : `finished-${answeredAt(agent)}`;
            const held = standing.get(agent.id);
            const since = first ? 0 : held?.key === key && told.undecided !== true ? held.since : now;
            standing.set(agent.id, { key, since });
            const due = since + STANDS_MS[told.kind];
            if (told.undecided !== true && due <= now) {
                news.set(agent.id, { id: told.kind === `asks` ? `asks-${since}` : key, kind: told.kind, at: since });
            } else if (told.undecided !== true) {
                next = Math.min(next ?? due, due);
            }
        }
        first = false;
        return { news, next };
    };
};
