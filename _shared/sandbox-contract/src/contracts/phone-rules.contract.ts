import { z } from "zod";
import { procedure } from "../protocol/route-meta.js";
import {
    PhoneAskAnswerSchema,
    PhoneCloseInputSchema,
    PhoneRecoveryCodeSchema,
    PhoneRulesListSchema,
    PhoneRulesSaveSchema,
    PhoneRulesStateSchema,
    PhoneSignalsListSchema,
    PhoneSignalsQuerySchema,
    PhoneTimeAnswerSchema,
    PhoneTimeInputSchema,
} from "../schemas/phone-rules.js";

// Phone rules (docs/architecture/phone-rules.md). Reading a phone and asking for time on it are open to a guest because
// the phone's own user usually is one (members.ts `agents: "home"`): the handler answers a reader only about a phone they
// manage or carry, and says 404 for any other. Changing a rule, giving time past the agent's bounds and letting a phone go
// are the operating tier's, and never a machine credential's: no control token, panel or extension stands in for the
// person who answers for the phone.
const reading = procedure.meta({ guest: true, floor: "guest", control: "never", panel: false, extension: false });
const managing = procedure.meta({ floor: "maintainer", control: "never", panel: false, extension: false });
const PhoneIdSchema = z.object({ id: z.string() });

export const phoneRulesContract = {
    list: reading
        .route({
            method: "GET",
            path: "/phone-rules",
            summary: "The phones you manage or carry, with their rules",
            description: "Everything a phone is held to and what it reports, the same for whoever manages it and whoever carries it.",
        })
        .output(PhoneRulesListSchema),
    get: reading
        .route({ method: "GET", path: "/phone-rules/{id}", summary: "One phone's rules", description: "As in the list. 404 for a phone you neither manage nor carry." })
        .input(PhoneIdSchema)
        .output(PhoneRulesStateSchema),
    save: managing
        .route({
            method: "PUT",
            path: "/phone-rules/{id}",
            summary: "Change what a phone is held to",
            description:
                "Replaces its user, its rules, what it reports and how far an agent may change them. Sent to the phone at once when it is connected, else when it next dials in. Switching management on asks for a yes on the phone itself first; switching it off lets the phone go.",
        })
        .input(PhoneRulesSaveSchema)
        .output(PhoneRulesStateSchema),
    signals: reading
        .route({ method: "GET", path: "/phone-rules/{id}/signals", summary: "What a phone reported", description: "Newest first, a page at a time." })
        .input(PhoneSignalsQuerySchema)
        .output(PhoneSignalsListSchema),
    time: reading
        .route({
            method: "POST",
            path: "/phone-rules/{id}/time",
            summary: "Ask for more time, or give it",
            description:
                "Lifts one rule, or apps closed for a while, for some minutes. Given at once when the caller manages the phone, or when it fits what the manager lets an agent give in a day; otherwise it waits for the manager.",
        })
        .input(PhoneTimeInputSchema)
        .output(PhoneTimeAnswerSchema),
    answer: managing
        .route({
            method: "POST",
            path: "/phone-rules/{id}/asks/{ask}",
            summary: "Answer a request for more time",
            description: "Gives it, for the minutes asked or others, or refuses it. The first answer counts.",
        })
        .input(PhoneAskAnswerSchema)
        .output(PhoneRulesStateSchema),
    endTime: managing
        .route({
            method: "DELETE",
            path: "/phone-rules/{id}/time/{exception}",
            summary: "Take back time that was given",
            description: "The rule holds again as soon as the phone hears of it.",
        })
        .input(PhoneIdSchema.extend({ exception: z.string() }))
        .output(PhoneRulesStateSchema),
    close: managing
        .route({
            method: "POST",
            path: "/phone-rules/{id}/closures",
            summary: "Close apps for a while",
            description:
                "Once, from now or in some minutes, until they open again by themselves. The phone tells its user when it hears of it, with the reason and what to do instead, and holds it with no connection.",
        })
        .input(PhoneCloseInputSchema)
        .output(PhoneRulesStateSchema),
    open: managing
        .route({
            method: "DELETE",
            path: "/phone-rules/{id}/closures/{closure}",
            summary: "Open apps closed for a while",
            description: "Ends it early, as soon as the phone hears of it.",
        })
        .input(PhoneIdSchema.extend({ closure: z.string() }))
        .output(PhoneRulesStateSchema),
    recovery: managing
        .route({
            method: "POST",
            path: "/phone-rules/{id}/recovery",
            summary: "Read a managed phone's recovery code",
            description: "The digits that release the phone from its own screen, with no sandbox to ask. Reading it is kept in the audit trail.",
        })
        .input(PhoneIdSchema)
        .output(PhoneRecoveryCodeSchema),
};
