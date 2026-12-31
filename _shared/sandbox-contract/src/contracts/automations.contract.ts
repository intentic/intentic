import { procedure } from "../protocol/route-meta.js";
import {
    AutomationApprovalIdParamSchema,
    AutomationApprovalsListSchema,
    AutomationCatalogSchema,
    AutomationEnabledInputSchema,
    AutomationIdParamSchema,
    AutomationsListSchema,
    SendersProviderParamSchema,
    SendersRosterSchema,
    WatchCheckInputSchema,
    WatchCheckResultSchema,
} from "../schemas/automations.js";
import { AutomationConflictSchema, AutomationWriteSchema } from "../schemas/automation-revisions.js";
import { SavedSchema } from "../schemas/revisions.js";
import { DoorTokenSchema, OkSchema } from "../schemas/shared.js";

// Answered once a rule may fire (protocol/boot-areas.ts).
const automationRoute = procedure.meta({ area: "automations" });

// Automations manifest (scheduled agent wake-ups); `pending*` is the owner's approval queue for wakes a
// `requireApproval` automation holds instead of firing directly.
export const automationsContract = {
    // The `automations` CLI reads it on the agent token; a door's credential is attached for an operator only, which no
    // read of an agent's is.
    list: automationRoute
        .meta({ agent: true })
        .route({
            method: "GET",
            path: "/automations",
            summary: "Things that wake an agent on their own",
            description: "Every automation with its recent runs, what its check saw last, and when it fires next.",
        })
        .output(AutomationsListSchema),
    // A source only, never a guard command: a command run here would carry whichever role's credentials the caller
    // named, and the agent can run its own command in its own shell.
    check: automationRoute
        .meta({ agent: true })
        .route({
            method: "POST",
            path: "/automations/check",
            summary: "Try a watch's check once",
            description:
                "Runs a ready-made source's check now and answers what it sees, without saving or remembering anything: what to look at before proposing a watch, and what the composer shows beside the source it is editing.",
        })
        .input(WatchCheckInputSchema)
        .output(WatchCheckResultSchema),
    // The `automations sources` CLI reads it on the agent token, so an agent can name a listener it may propose; it
    // holds labels and event names only, never a credential.
    catalog: automationRoute
        .meta({ agent: true })
        .route({
            method: "GET",
            path: "/automations/catalog",
            summary: "What can trigger an automation here",
            description:
                "Every trigger this sandbox understands and every template worth starting from, the daemon's own merged with each installed extension's. Writing an automation is checked against this same list, so a screen and the daemon can never disagree about what is allowed.",
        })
        .output(AutomationCatalogSchema),
    // CONFLICT when the automation moved past the `revision` named.
    upsert: automationRoute
        .route({
            method: "POST",
            path: "/automations",
            summary: "Create or edit an automation",
            description:
                "Writes an automation by id. Nothing needs provisioning: the scheduler picks it up on its next sweep. Name the revision you read it at, and one changed since (another window's edit, the sandbox switching it off) is refused with how it now stands instead of being written over.",
        })
        .input(AutomationWriteSchema)
        .output(SavedSchema)
        .errors({ CONFLICT: { status: 409, message: "this automation changed since it was read", data: AutomationConflictSchema } }),
    setEnabled: automationRoute
        .meta({ agent: "lasting" })
        .route({
            method: "POST",
            path: "/automations/{id}/enabled",
            summary: "Turn an automation on or off",
            description: "Flips only the switch, so a row in a list can be toggled without rebuilding the whole record.",
        })
        .input(AutomationEnabledInputSchema)
        .output(OkSchema),
    remove: automationRoute
        .meta({ agent: "card" })
        .route({
            method: "DELETE",
            path: "/automations/{id}",
            summary: "Delete an automation",
            description: "Removes it, so nothing fires from it again.",
        })
        .input(AutomationIdParamSchema)
        .output(OkSchema),
    rotateToken: automationRoute
        .route({
            method: "POST",
            path: "/automations/{id}/rotate-token",
            summary: "Rotate an automation's webhook token or intake key",
            description:
                "Mints a new credential for the door this automation opens and retires the old one at once. Every caller has to be handed the new URL; that is the point. Refused for an automation with no door.",
        })
        // Answers the door's new credential: never a panel process's.
        .meta({ agent: "card", panel: false })
        .input(AutomationIdParamSchema)
        .output(DoorTokenSchema),
    // Skips only the approval gate, since pressing this button is the owner's approval.
    run: automationRoute
        .meta({ agent: "lasting" })
        .route({
            method: "POST",
            path: "/automations/{id}/run",
            summary: "Fire an automation by hand",
            description:
                "The answer to writing something that runs at three in the morning and having no way to try it. It takes exactly the path the real trigger takes, including the check that decides whether there was anything to do, since skipped by the guard is the most useful thing this can tell you. A switched-off automation fires too, because trying it before switching it on is the main reason to press this. Not available for the trigger that listens for incoming messages, where a hand-fire would produce an agent asked to handle events and handed none; send the bot a message instead. Answers straight away and runs detached.",
        })
        .input(AutomationIdParamSchema)
        .output(OkSchema),
    senders: automationRoute
        .route({
            method: "GET",
            path: "/automations/senders/{provider}",
            summary: "Who has written to a listener source",
            description:
                "Everyone whose message reached one of this source's automations, newest first, admitted or not. What the sender rules picker offers by name while storing the id the service vouches for.",
        })
        .input(SendersProviderParamSchema)
        .output(SendersRosterSchema),
    pendingList: automationRoute
        .route({
            method: "GET",
            path: "/automations/pending",
            summary: "Automations waiting for a yes",
            description: "The queue an automation set to ask first lands in each time it would have fired.",
        })
        .output(AutomationApprovalsListSchema),
    approve: automationRoute
        .route({
            method: "POST",
            path: "/automations/pending/{id}/approve",
            summary: "Let a held automation run",
            description: "Releases one waiting automation and runs the wake it was holding. Answers straight away and runs detached.",
        })
        // A person's yes to what waited for them: never an extension's to give.
        .meta({ extension: false })
        .input(AutomationApprovalIdParamSchema)
        .output(OkSchema),
    reject: automationRoute
        .route({
            method: "POST",
            path: "/automations/pending/{id}/reject",
            summary: "Drop a held automation",
            description: "Throws one waiting fire away. The automation stays on, and the next trigger queues as usual.",
        })
        .input(AutomationApprovalIdParamSchema)
        .output(OkSchema),
};
