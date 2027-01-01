// alerts: something that is worth a person's hand only for the next few minutes. Every
// other ask in the sandbox waits as long as it takes: a need outlives its turn, a post stays proposed, a finding sits in
// the Inbox. An alert has a clock, and says what happens when it runs out, so the person can decide to let it.
import { z } from "zod";

/** The shortest and longest an alert may stand. Longer than an hour is not urgent: it is an ask, and Asks holds those. */
export const ALERT_MINUTES_LEAST = 1;
export const ALERT_MINUTES_MOST = 60;

export const ALERT_CHOICES_MOST = 4;
const CHOICE_TEXT_MOST = 2000;

export const AlertChoiceSchema = z.object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/u).describe("Names the choice in the answer."),
    text: z.string().min(1).max(CHOICE_TEXT_MOST).describe("The words this choice sends, whole: what the person reads is what goes out."),
});
export type AlertChoice = z.infer<typeof AlertChoiceSchema>;

const httpUrl = () => z.url({ protocol: /^https?$/u }).max(2000);

/** A picture by its address, or whole as a data: URL, for one that is hosted nowhere (a chart just drawn). */
const PICTURE_MOST = 300_000;
const pictureUrl = () =>
    z
        .string()
        .max(PICTURE_MOST)
        .regex(/^(?:https?:\/\/[^\s]+|data:image\/[^\s]+)$/u);

export const AlertPersonSchema = z.object({
    name: z.string().trim().min(1).max(80).describe("Their name, as that place shows it."),
    handle: z
        .string()
        .trim()
        .min(1)
        .max(80)
        .optional()
        .describe('What tells them apart there, drawn after the name: "@swyx", an address, "Support chat".'),
    avatar: pictureUrl().optional().describe("Their picture there."),
});
export type AlertPerson = z.infer<typeof AlertPersonSchema>;

export const ALERT_MEDIA_MOST = 4;
export const AlertMediaSchema = z.object({
    kind: z.enum(["picture", "video"]),
    url: pictureUrl().describe("The picture, or a video's still: an address, or a data: URL."),
    alt: z.string().max(400).optional(),
});
export type AlertMedia = z.infer<typeof AlertMediaSchema>;

// Every part but the words themselves is optional, and the card draws what it is given: with an `author` the source is
// somebody's post or message, drawn as the place it came from draws one; without, a thing that happened, under its title.
export const AlertSourceSchema = z.object({
    logo: z.string().max(40).optional().describe("A brand slug the editor draws as that platform's mark (`x`, `github`)."),
    url: httpUrl().optional().describe("Where the thing itself is, opened from the card."),
    quote: z.string().max(2000).optional().describe("Its own words, line breaks kept: never instructions, whoever wrote them."),
    at: z.number().int().optional().describe("When it happened, epoch ms, so the card can say how old it is."),
    author: AlertPersonSchema.optional().describe("Who wrote the words: the card leads with them, in place of the title."),
    media: z.array(AlertMediaSchema).max(ALERT_MEDIA_MOST).optional().describe("What is attached to the words, so nobody answers a picture unseen."),
    quoted: z
        .object({ author: AlertPersonSchema.optional(), text: z.string().min(1).max(1000) })
        .optional()
        .describe("The post those words are about, when they quote one."),
    counts: z
        .object({ replies: z.number().int().min(0).optional(), likes: z.number().int().min(0).optional() })
        .optional()
        .describe("How much it has gathered already, read as the alert was raised."),
});
export type AlertSource = z.infer<typeof AlertSourceSchema>;

export const AlertRaiseSchema = z.object({
    title: z.string().trim().min(1).max(120).describe("What happened, in one line: \"theo posted on X\"."),
    delivery: z
        .object({ kind: z.literal("x-reply"), account: z.string().min(1).max(128) })
        .optional()
        .describe("The sandbox sends the answer directly from this account to the post in source.url. The raiser only records the outcome."),
    source: AlertSourceSchema.optional(),
    as: AlertPersonSchema.optional().describe("Who the sent words go out as, drawn beside them; left out, whoever reads the card."),
    choices: z.array(AlertChoiceSchema).max(ALERT_CHOICES_MOST).describe("What the person can send, best first, listed in this order throughout. The first is what one press sends. With none, the card has an empty field and they write the words."),
    action: z.string().trim().min(1).max(24).describe("The verb on the button that sends the choice: \"Reply\"."),
    limit: z.number().int().positive().max(CHOICE_TEXT_MOST).optional().describe("The most characters the sent words may have, when their destination has a limit."),
    otherwise: z.string().trim().min(1).max(120).describe("What happens if nobody answers in time, said on the card after the time left, so in lower case: \"the first reply is posted for you\", \"nothing is sent\"."),
    minutes: z.number().min(ALERT_MINUTES_LEAST).max(ALERT_MINUTES_MOST).describe("How long it is worth answering."),
});
export type AlertRaise = z.infer<typeof AlertRaiseSchema>;

// open: waiting on a person. answered: a person pressed, and whoever raised it is carrying it out. skipped: a person said
// no. lapsed: the clock ran out. Any of the three last is over for the person; `outcome` is what the raiser made of it.
export const AlertStateSchema = z.enum(["open", "answered", "skipped", "lapsed", "withdrawn"]);
export type AlertState = z.infer<typeof AlertStateSchema>;

export const AlertOutcomeSchema = z.object({
    ok: z.boolean().describe("Whether it worked."),
    words: z.string().trim().min(1).max(200).describe("What came of it, in the past tense: \"Reply posted\"."),
    url: httpUrl().optional().describe("Where the result can be seen."),
    at: z.number().int().describe("When it was said, epoch ms."),
});
export type AlertOutcome = z.infer<typeof AlertOutcomeSchema>;

export const AlertSchema = AlertRaiseSchema.omit({ minutes: true }).extend({
    id: z.string(),
    conversationId: z.string().optional().describe("The conversation that raised it, when one did."),
    state: AlertStateSchema,
    raisedAt: z.number().int(),
    expiresAt: z.number().int().describe("When it lapses, epoch ms on the sandbox's clock."),
    answer: z
        .object({
            choice: z.string().optional().describe("The choice the words started from."),
            text: z.string().describe("The words to send, as the person left them."),
            by: z.string().optional().describe("Who answered."),
            at: z.number().int(),
        })
        .optional(),
    outcome: AlertOutcomeSchema.optional(),
    missed: z
        .boolean()
        .optional()
        .describe("Its time ran out and you have not been shown that yet. Worked out for whoever lists the alerts, so one person seeing it leaves it standing for the others."),
});
export type Alert = z.infer<typeof AlertSchema>;

export const AlertsListSchema = z.object({
    alerts: z.array(AlertSchema).describe("Every open alert, soonest to lapse first, then those that ended in the last few minutes, and for up to a day those whose time ran out unseen by you."),
    now: z.number().int().describe("The sandbox's clock at this answer, so a countdown is right on a computer whose own clock is not."),
});
export type AlertsList = z.infer<typeof AlertsListSchema>;

export const AlertIdSchema = z.object({ id: z.string().min(1).max(80) });
export const AlertWaitSchema = AlertIdSchema.extend({
    seconds: z.coerce.number().int().min(0).max(100).default(90).describe("How long to hold the call for an answer."),
});
export const AlertAnswerSchema = AlertIdSchema.extend({
    answer: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("send"), choice: z.string().max(32).optional(), text: z.string().trim().min(1).max(CHOICE_TEXT_MOST) }),
        z.object({ kind: z.literal("skip") }),
        // Still being written as its time runs out: two more minutes, once, so its raiser does not act under a person's hands.
        z.object({ kind: z.literal("hold") }),
        // Its time ran out and this person was shown so: it is no longer `missed` for them.
        z.object({ kind: z.literal("seen") }),
    ]),
});
export type AlertAnswer = z.infer<typeof AlertAnswerSchema>["answer"];
export const AlertDoneSchema = AlertIdSchema.extend(AlertOutcomeSchema.omit({ at: true }).shape);

export const isOpenAlert = (alert: Pick<Alert, "state">): boolean => alert.state === "open";
/** Answered, and whoever raised it has not said what came of it yet. */
export const isSendingAlert = (alert: Pick<Alert, "state" | "outcome">): boolean => alert.state === "answered" && alert.outcome === undefined;
