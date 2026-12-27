import { procedure } from "../protocol/route-meta.js";
import { AlertAnswerSchema, AlertDoneSchema, AlertRaiseSchema, AlertSchema, AlertsListSchema, AlertWaitSchema } from "../schemas/alerts.js";

// Alerts: the agent's `alerts` CLI raises one, waits on it and says what came of it, on the
// agent token; a person answers it on the card that floats over whatever they are doing. An answer sends words in the
// owner's name, so reading and answering are the operating tier's.

const agentDoor = procedure.meta({ agent: true, control: "never" });
const personDoor = procedure.meta({ floor: "maintainer", control: "never" });

export const alertsContract = {
    raise: agentDoor
        .route({
            method: "POST",
            path: "/alerts/raise",
            summary: "Interrupt a person about something with a clock on it",
            description:
                "Raises an alert: a card over whatever the owner is doing, with a sound, and a push to their devices when they are away. For what is worth their hand only in the next few minutes; anything that can wait is an ask or a finding. Refused while too many already stand.",
        })
        .input(AlertRaiseSchema)
        .output(AlertSchema),
    wait: agentDoor
        .route({
            method: "GET",
            path: "/alerts/{id}/wait",
            summary: "Wait for an alert to be answered",
            description: "Waits for the decision and, for direct delivery, its outcome. Returns the current state after at most `seconds`.",
        })
        // Held open while the person decides, by design.
        .meta({ stream: true })
        .input(AlertWaitSchema)
        .output(AlertSchema),
    done: agentDoor
        .route({
            method: "POST",
            path: "/alerts/{id}/done",
            summary: "Say what came of an alert",
            description: "The outcome, shown to the person who answered it. On one still open it withdraws it: what it was about is over.",
        })
        .input(AlertDoneSchema)
        .output(AlertSchema),
    list: personDoor
        .route({
            method: "GET",
            path: "/alerts",
            summary: "What needs a hand right now",
            description: "The open alerts, those that ended in the last few minutes with what came of them, and those whose time ran out while you were away.",
        })
        .output(AlertsListSchema),
    answer: personDoor
        .route({
            method: "POST",
            path: "/alerts/{id}/answer",
            summary: "Answer an alert",
            description: "Sends one of its choices, edited or not, or skips it. `hold` answers nothing yet: it gives somebody still writing at least two minutes more, once. `seen` says you were shown that its time ran out. The others are refused once it lapsed or somebody else answered.",
        })
        // A card's answer is a person's: never an extension's, whatever its manifest declares.
        .meta({ extension: false })
        .input(AlertAnswerSchema)
        .output(AlertSchema),
};
