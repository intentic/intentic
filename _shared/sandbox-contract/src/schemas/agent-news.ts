import { z } from "zod";

// NEWS ON A CARD, SAID BY THE SANDBOX (2026-12-26). A sound, a tab's mark, a desktop notification and a phone's push each
// used to work out for themselves that something had happened: a window by comparing two readings of the fleet, the phone
// by its own rule at the turn's end. They disagreed, rang for passing states, and rang for cards that showed nothing. The
// daemon says it once now, on the card it is about and to each reader by themselves (conversations/news/news-desk.ts), and
// whoever tells somebody only sounds or draws what the card carries. So nothing rings without a card to look at.

export const NEWS_KINDS = ["asks", "finished"] as const;
export type NewsKind = (typeof NEWS_KINDS)[number];

export interface CardNews {
    readonly id: string;
    readonly kind: NewsKind;
    readonly at: number;
}
const CardNewsMembers = z.object({
    id: z.string().describe("Which piece of news this is, among this conversation's own. The same one keeps its id for as long as it stands, through a restart too, so tell somebody of an id once."),
    kind: z.enum(NEWS_KINDS).describe("`asks`: it waits on you. `finished`: a turn you wait for ended, and you have not opened it since."),
    at: z.number().describe("Since when it has stood, in milliseconds on the sandbox's clock: a few seconds before you were told, since it is told once it has held."),
});
// Named, never inferred, as the card's place is (agent-board.ts): the types of every route that carries a card stay short.
export const CardNewsSchema: z.ZodType<CardNews> = CardNewsMembers;

/** Which of a conversation's news reach the reader a card was sent to, worked out from everybody's answers. */
export interface CardHears {
    readonly asks: boolean;
    readonly finished: boolean;
}
const CardHearsMembers = z.object({
    asks: z.boolean().describe("What it asks waits on you: you take part in it and have not turned it off, or nobody does and you run the sandbox."),
    finished: z.boolean().describe("You are told when a turn of it ends."),
});
export const CardHearsSchema: z.ZodType<CardHears> = CardHearsMembers;
