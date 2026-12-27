import { z } from "zod";
import type { ContributionPoint } from "../contribution-point.js";

// (2026-11-26) Who reaches a source that anyone on the internet can, without the owner wiring each sender in: `visitor`,
// someone talking with an assistant, `report`, a stranger's report setting work going. Its wakes answer to the owner's
// guardrail for work a stranger starts (`outside.strangers`: run under Comfort, held for approval under Secure). Read by
// the daemon in place of a table of provider names. (2026-11-27) `contact`, a sandbox that is not a contact yet asking to
// become one: only its `contact.request` reaches the source unasked, everything else comes from a contact a person accepted.
export const LISTENER_STRANGERS = ["visitor", "report", "contact"] as const;
export type ListenerStrangers = (typeof LISTENER_STRANGERS)[number];

// One narrowing field the generic automation editor draws for a source (a channel, a branch).
const TriggerFieldContributionSchema = z.object({
    label: z.string().min(1),
    placeholder: z.string().min(1),
    hint: z.string().min(1).optional().describe("The sentence under the input, for a filter whose empty case is easy to get wrong."),
});

// A realtime listener source the extension supplies: the daemon derives its accepted event types from `events` and
// folds `automation` into the trigger catalogue; the automation editor derives its source picker, filters and starter
// from the same data. The daemon serves a provider-scoped control surface (GET/POST /listeners/<provider>/...) and
// holds no provider connection itself. What dispatches it is open: a gateway process is the usual answer, but an
// extension backend may dispatch through the same route via `permissions.daemon`. Declaring this with neither is legal
// and inert.
export const ListenerContributionSchema = z.object({
    provider: z
        .string()
        .regex(/^[a-z0-9][a-z0-9-]*$/)
        .describe("The slug this source's automation triggers fire on."),
    events: z
        .array(
            z.object({
                type: z.string().regex(/^[a-z0-9][a-z0-9_]*$/),
                label: z.string().min(1),
                catchesUp: z
                    .literal(true)
                    .optional()
                    .describe(
                        "Set when none of these is lost while nothing listens: the service keeps them, and your gateway, when it starts again, dispatches every one since the last it told (new mail read from a saved cursor). An automation on it may then let the sandbox sleep and wake now and then to look. Absent: the sandbox stays awake to hear them.",
                    ),
            }),
        )
        .min(1)
        .refine((events) => new Set(events.map((event) => event.type)).size === events.length, {
            message: "listener event types must be unique",
        })
        .describe("The event types this source can fire, with the wording the automation editor offers them under. The daemon accepts no others."),
    strangers: z
        .enum(LISTENER_STRANGERS)
        .meta({ power: { key: "listener-strangers:${provider}", sentence: 'anyone on the internet can wake an agent through its "${provider}" listener' } })
        .optional()
        .describe(
            "Set when anyone on the internet can reach this source without the owner adding them (a chat on a public page, a crash reporter), which holds its wakes to the owner's guardrail for work a stranger starts (run under Comfort, held for approval under Secure): `visitor`, someone talking with an assistant; `report`, a stranger's report setting work going; `contact`, a sandbox that is not a contact yet asking to become one. Absent: its senders are people the owner connected, held to the floor for a team chat message.",
        ),
    automation: z
        .object({
            label: z.string().min(1),
            // Only for a source whose message events distinguish being addressed; absent ⇒ no mention-only filter
            // offered.
            mentionLabel: z
                .string()
                .min(1)
                .optional()
                .describe(
                    "Only for a source whose message events distinguish being addressed. Absent ⇒ the editor offers no mention-only filter, rather than inventing semantics you did not promise.",
                ),
            channel: TriggerFieldContributionSchema.describe("The primary narrowing filter, a channel, a room, a repo."),
            // A second narrowing axis, for a source whose events carry one (e.g. a pipeline's git ref); absent ⇒ only
            // the channel filter is offered.
            branchField: TriggerFieldContributionSchema.optional().describe(
                'A second narrowing axis, for a source whose events carry one: a pipeline\'s git ref, so a trigger can say "the branch that ships" rather than "every agent\'s every failure".',
            ),
            // Declaring `sender` is the promise that `author.id` is an identity the service vouches for, which is what
            // lets an owner say who the automation answers and as whom; absent ⇒ no sender rules offered or accepted.
            sender: TriggerFieldContributionSchema.optional().describe(
                "How this source names a sender, and where a person finds that id. Declaring it promises that `author.id` is an identity the service vouches for, not a name the sender typed; absent ⇒ the editor offers no sender rules on this source.",
            ),
            senderGroup: TriggerFieldContributionSchema.optional().describe(
                "How this source names a sender's group, for a source whose messages carry `author.groups` (a Discord role). Absent ⇒ rules match ids only.",
            ),
            // The provider owns the payload vocabulary, so it also owns the first prompt that explains that payload.
            starterPrompt: z
                .string()
                .min(1)
                .describe(
                    "The first prompt a new automation on this source is prefilled with. You own the payload vocabulary, so you own the prompt that explains it.",
                ),
        })
        .describe("How the generic automation editor presents this source: its name, its filters, and the prompt it starts people on."),
})
    .meta({ power: { key: "listener:${provider}", sentence: 'a realtime listener provider "${provider}"' } });
export type ListenerContribution = z.infer<typeof ListenerContributionSchema>;

export const listenerPoint = {
    name: "listener",
    description:
        "A realtime event source this extension supplies, so automations can trigger on it. One declaration feeds both halves: the daemon accepts these event types and serves this provider's control surface, and the automation editor derives its source picker, filters and starter prompt from it, so a newly installed listener is configurable without a matching app release.",
    schema: ListenerContributionSchema,
} as const satisfies ContributionPoint;
