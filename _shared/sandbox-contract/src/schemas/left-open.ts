import { z } from "zod";

// WHAT A TURN SAID IT LEFT UNDONE, read by the sandbox off the turn's own closing words (the daemon's
// conversations/left-open/), never asked of the agent: a closing's "Still open" or "Not done" part is the one account of
// that work, and a reader skimming a long reply files the card as finished with it. Unlike UnfinishedWorkSchema, which
// counts a checklist, these are the agent's own sentences, so each carries what kind of thing it is where a model on
// the `left-open` job sorted it; a check it only did not run, and work that is done and only has to land or ship, are
// dropped there and never listed. Re-exported by agents.ts, whose summary carries it.
// `rollout` is no longer written (2026-12-22): every piece of work here lands and deploys, so an item saying so told its
// reader nothing. It stays in the enum for records and daemons that hold one, and leftOpenAsks takes it out.
export const LeftOpenKindSchema = z.enum(["work", "owner", "rollout"]);
export type LeftOpenKind = z.infer<typeof LeftOpenKindSchema>;
// How an item put to a person is answered, for a control that takes the answer where the item is read. Its own field
// rather than more kinds, so a build that knows only the kinds still files the item as one for a person.
export const LeftOpenAsksSchema = z.enum(["yes-no", "open"]);
// (2026-12-28) An item that is only the act of answering a card standing elsewhere: "answer fawn-8r92's approval card". Drawn
// as that card or the way to it, never as a row with answers of its own, whose "Done" told an agent nothing.
export const LeftOpenCardSchema = z.object({
    conversationId: z.string().min(1).describe("The conversation the card waits in."),
    need: z.string().min(1).optional().describe("The card by its need's id, where it is one; absent for a card only that conversation's own turn holds."),
});
export type LeftOpenCard = z.infer<typeof LeftOpenCardSchema>;
export const LeftOpenItemSchema = z.object({
    id: z.string().describe("Names the item within its conversation, for setting it aside: stable for the same words."),
    text: z.string().describe("The item, one line, in the closing's own words or the sorting model's summary of them."),
    kind: LeftOpenKindSchema.optional().describe(
        "work: something it did not do, or a bug it found and left; owner: a decision or action only a person can take; rollout: finished work waiting on a deploy, no longer listed. Absent where no model sorted it.",
    ),
    asks: LeftOpenAsksSchema.optional().describe(
        "Set on an `owner` item that is a question: `yes-no` when yes or no answers it, `open` when it takes the person's own choice or words. Absent on something only a person can do, on any other kind, and from a sandbox older than it.",
    ),
    // (2026-12-28) Its own field for the same reason `asks` is one: an older build files the item by its kind all the same.
    secret: z
        .literal(true)
        .optional()
        .describe(
            "It takes a password, a key, a token or a code: on an `owner` item that is what it asks for, on `work` what the agent would need to do it. The value is given through needs.keepSecret and only its reference is written into the answer.",
        ),
    // (2026-12-30) Of the "Done" messages of the week before, four of seven said nothing else, and each opened a turn that only
    // looked whether the reader had really pressed what they said they had. The daemon's sort says where nothing follows.
    ends: z
        .literal(true)
        .optional()
        .describe(
            "Nothing follows from it for the agent: `done` on a step, or `no` to a question, leaves it nothing to do. That answer alone takes the item off through agents.setAsideLeftOpen, with no message and no turn, and the conversation's next turn is told of it. Absent where the agent goes on from the answer, where nobody knows, and from a sandbox older than it.",
        ),
    card: LeftOpenCardSchema.optional().describe("The card this item only asks to have answered, waiting in another conversation. Off the list once that card is answered."),
});
export type LeftOpenItem = z.infer<typeof LeftOpenItemSchema>;

// A decision worded as an errand ("Decide on the tab lock suggestion", "Clarify what the screenshot shows") still takes
// words. Answering a card is different: it is something the reader does, so Done and You do it answer it, not a text field.
const CHOICE_LEAD = String.raw`(?:(?:please|you|to|your|a|the) )*`;
const CHOICE = new RegExp(
    String.raw`^${CHOICE_LEAD}(?:decide|decision|choose|choice|clarify|pick (?:one|a|an|between|which|what|how)|(?:confirm|say|tell (?:me|us|it|the agent)|answer) (?:if|whether|which|what|how))\b|\?\s*$`,
    "iu",
);
const ANSWER = new RegExp(String.raw`^${CHOICE_LEAD}answer\b`, "iu");

/** Whether an item filed as something for a person to do asks them to decide or say something. */
export const leftOpenAsksChoice = (text: string): boolean => CHOICE.test(text.trim());

/** Whether an item that an older read called an open question is really the act of answering a card. */
export const leftOpenAnswerIsErrand = (text: string): boolean => ANSWER.test(text.trim()) && !leftOpenAsksChoice(text);

export const LeftOpenSchema = z.object({
    at: z.number().describe("When the turn that said it ended, in milliseconds."),
    run: z.string().describe("The run whose closing said it."),
    items: z.array(LeftOpenItemSchema).min(1).describe("What is still open, in the order the closing gave it."),
});
export type LeftOpen = z.infer<typeof LeftOpenSchema>;
// The answers one press gives where an item is read: `decide` and `doIt` hand a question or an errand back to the agent,
// `do` is for work it offers, and `skip`, not needed, is said of anything.
export const LeftOpenPickSchema = z.enum(["yes", "no", "decide", "done", "doIt", "do", "skip"]);
export type LeftOpenPick = z.infer<typeof LeftOpenPickSchema>;
export const LeftOpenAnswerSchema = z.object({
    pick: LeftOpenPickSchema.optional().describe("The answer that was pressed; absent where only words were given."),
    words: z.string().optional().describe("What the person wrote beside it, or instead of it."),
});
export type LeftOpenAnswer = z.infer<typeof LeftOpenAnswerSchema>;
/** Whether an answer leaves the agent nothing to do: it takes the item off by itself, and no turn is opened to say so. Words beside it are for the agent. */
export const leftOpenSettles = ({ ends }: Pick<LeftOpenItem, "ends">, { pick, words = "" }: LeftOpenAnswer): boolean =>
    pick === "skip" || (ends === true && (pick === "done" || pick === "no") && words.trim() === "");
// What the message a card's answers go out in says under an item left without one (`chat.chatLeftOpen.noAnswerYet`), in each
// language the editor speaks: the sandbox reads that message back, and these words are the card's, not the person's.
export const LEFT_OPEN_NO_ANSWER: readonly string[] = ["No answer yet.", "Noch keine Antwort.", "Aún sin respuesta.", "Pas encore de réponse.", "Jeszcze bez odpowiedzi."];
// The heading over the exact offer rows the composer sends (chat.chatLeftOpen.doWith).
export const LEFT_OPEN_DO_WITH: readonly string[] = ["Do this too:", "Erledige auch das:", "Haz también esto:", "Fais aussi ceci :", "Zrób też to:"];

// A draft can be edited and a scheduled message withdrawn. Only a turn that ran takes up the offers. Match whole
// rows (leftAnswers.ts), longest first since an offer can itself contain an arrow. A mention is not a selection.
export const leftOpenInMessage = (said: string, items: readonly LeftOpenItem[]): ReadonlyMap<string, LeftOpenAnswer> => {
    const sent = new Map<string, LeftOpenAnswer>();
    if (items.length === 0) {
        return sent;
    }
    const offers = items.filter(({ kind }) => kind !== "owner" && kind !== "rollout").sort((a, b) => b.text.length - a.text.length);
    let listing = false;
    let previous = "";
    for (const line of said.split(/\r?\n/u)) {
        if (listing && line.startsWith("- ")) {
            const row = line.slice(2);
            const offer = offers.find(({ text }) => row === text || row.startsWith(`${text} → `));
            if (offer !== undefined) {
                const words = row.slice(offer.text.length + " → ".length).trim();
                sent.set(offer.id, words === "" ? { pick: "do" } : { pick: "do", words });
            }
        } else {
            // A note on a selected task can wrap onto more lines. A blank line ends the list.
            listing = LEFT_OPEN_DO_WITH.includes(line) || (listing && line.trim() !== "");
            if (line.startsWith("→ ")) {
                const words = line.slice(2).trim();
                const ask = items.find(({ kind, text, card }) => kind === "owner" && card === undefined && text === previous);
                if (ask !== undefined && words !== "" && !LEFT_OPEN_NO_ANSWER.includes(words)) {
                    sent.set(ask.id, { words });
                }
            }
        }
        previous = line;
    }
    return sent;
};

// A person's answer to what a turn left open, "not needed" among them.
export const AgentSetAsideLeftOpenSchema = z.object({
    id: z.string().min(1).describe("Which conversation."),
    items: z
        .array(z.string().min(1))
        .optional()
        .describe("The items to set aside, by id; every item when absent."),
    answers: z
        .record(z.string(), LeftOpenAnswerSchema)
        .optional()
        .describe("How the person answered each, by item id. Kept, so that a later turn whose closing only mentions one again does not ask it again. Absent from an editor older than it."),
});
export type AgentSetAsideLeftOpen = z.infer<typeof AgentSetAsideLeftOpenSchema>;
const only = (leftOpen: LeftOpen | undefined, shown: (item: LeftOpenItem) => boolean): LeftOpen | undefined => {
    const [first, ...rest] = leftOpen?.items.filter(shown) ?? [];
    return leftOpen === undefined || first === undefined ? undefined : { ...leftOpen, items: [first, ...rest] };
};
// What a turn left open that a person is shown: anything but a rollout, undefined once nothing else is on it.
export const leftOpenAsks = (leftOpen: LeftOpen | undefined): LeftOpen | undefined => only(leftOpen, (item) => item.kind !== "rollout");
/** The same while what the agent started is still at work: only what waits on a person. What it offers is said at its end. */
export const leftOpenMeanwhile = (leftOpen: LeftOpen | undefined): LeftOpen | undefined => only(leftOpen, (item) => item.kind === "owner");
/** What waits on a person: the questions its closing asked and what only they can do. The one part that asks for them. */
export const leftOpenForYou = (leftOpen: LeftOpen | undefined): LeftOpenItem[] => leftOpen?.items.filter((item) => item.kind === "owner") ?? [];
/** What it could still do if told to: work it left or offered, and what no model sorted. Nobody has to answer it. */
export const leftOpenCouldDo = (leftOpen: LeftOpen | undefined): LeftOpenItem[] =>
    leftOpen?.items.filter((item) => item.kind !== "owner" && item.kind !== "rollout") ?? [];
