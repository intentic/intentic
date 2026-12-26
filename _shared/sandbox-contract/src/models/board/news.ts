import type { NewsKind } from "../../schemas/agent-news.js";
import type { AgentStanding } from "../agent-standing.js";
import { answersTo, type OpenedFacts } from "./endings.js";
import { cardIn, type PlacedAgent, placesOf } from "./places.js";

// WHAT A FLEET HAS TO TELL, AS IT STANDS THIS MOMENT: which conversations wait on somebody, and whose last turn is an
// ending somebody waits for. Not yet news. The daemon holds each until it has stood (conversations/news/news-desk.ts), and
// whose it is depends on the reader (agent-people.ts heardBy).

export type NewsAgent = PlacedAgent & OpenedFacts;

export interface CardTells {
    readonly kind: NewsKind;
    /** The card it is drawn on, whose people an ask is judged by. */
    readonly card: string;
    /** Its land is under way: landed it is the ending, refused it is an ask. */
    readonly undecided?: true;
}

// A Stop the reader pressed files its card in Attention, which is no news to them.
const endedByHand = (agent: AgentStanding): boolean => agent.status === "stopping" || agent.status === "stopped";

/** What each of these conversations has to tell, by its id; one with nothing to tell is absent. */
export const tellsIn = (agents: readonly NewsAgent[]): ReadonlyMap<string, CardTells> => {
    const places = placesOf(agents);
    const hears = (id: string): boolean => places.has(id);
    const tellsOf = (agent: NewsAgent): Omit<CardTells, "card"> | undefined => {
        const place = places.get(agent.id);
        if ((place?.rides?.asks ?? place?.lane) === "attention") {
            return endedByHand(agent) ? undefined : { kind: "asks" };
        }
        // Finished by its own standing: under way, waved away or carried on by itself, it is no ending yet.
        if (place?.lane !== "finished" || agent.status === "dismissing" || answersTo(agent, hears) !== "reader") {
            return undefined;
        }
        return agent.status === "landing" ? { kind: "finished", undecided: true } : { kind: "finished" };
    };
    return new Map(
        agents.flatMap((agent) => {
            const tells = tellsOf(agent);
            return tells === undefined ? [] : [[agent.id, { ...tells, card: cardIn(places, agent.id) }] as const];
        }),
    );
};
